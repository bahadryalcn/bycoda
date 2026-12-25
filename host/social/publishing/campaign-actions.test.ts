import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  CalendarWindowResult,
  CampaignRescheduleResult,
} from "../../../src/features/social/model/publishingKit";
import type {
  SocialAccount,
  SocialCampaign,
  SocialJob,
} from "../../../src/features/social/model/social";
import {
  defaultProgram,
  type ProgramDetail,
  type SocialProgram,
} from "../../../src/features/social/model/socialProgram";
import type { SocialTextGenerator } from "../social-generation";
import { followingProgramSlot, nextProgramSlot } from "../social-program-schedule";
import { fixture, owner, runCleanups } from "../social-test-support";

afterEach(runCleanups);

type Fixture = Awaited<ReturnType<typeof fixture>>;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

async function scheduled(s: Fixture, accounts: SocialAccount[], at = s.clock.value + HOUR / 2) {
  const campaign = await s.call<SocialCampaign>("campaigns.create", {
    name: "Launch",
    projectIds: [s.a.id],
    variants: accounts.map((account) => ({
      accountId: account.id,
      text: "Public announcement.",
      scheduledAt: at,
    })),
  });
  await s.call("campaigns.approve", { id: campaign.id });
  const jobs = await s.call<SocialJob[]>("campaigns.schedule", { id: campaign.id });
  return { campaign, jobs };
}
const move = (s: Fixture, campaign: SocialCampaign, scheduledAt: number, extra = {}) =>
  s.call<CampaignRescheduleResult>("campaigns.reschedule", {
    campaignId: campaign.id,
    expectedRevision: campaign.revision,
    scheduledAt,
    ...extra,
  });

describe("campaigns.reschedule", () => {
  it("prepares files again at the new time and on a retry, but never moves a sent post", async () => {
    const s = await fixture();
    const { campaign, jobs } = await scheduled(s, [await s.account()]);
    await s.enable();
    const prepared = { containerId: "c1", mediaIds: ["m1"] };
    await s.social.writeJob({ ...jobs[0], attempts: 3, error: "Busy", preparation: prepared });
    const at = s.clock.value + 45 * 60_000;
    const [moved] = (await move(s, campaign, at)).jobs;
    expect(moved).toMatchObject({ attempts: 0, scheduledAt: at });
    expect(moved).not.toHaveProperty("preparation");

    await s.social.writeJob({ ...moved, status: "failed", preparation: prepared });
    const retried = await s.call<SocialJob>("jobs.retry", { id: moved.id });
    expect(retried).not.toHaveProperty("preparation");

    const sent = { blueskyPost: { actorId: "a", signature: "s", rkey: "3l" } };
    await s.social.writeJob({ ...retried, scheduledAt: at, preparation: sent });
    await expect(move(s, campaign, at + 60_000)).rejects.toThrow("still waiting in the queue");
    await expect(s.call("jobs.cancel", { id: moved.id })).rejects.toThrow("cannot be recalled");
  });

  it("moves a queued post with its approval and sends it at the new time only", async () => {
    const s = await fixture();
    const { campaign } = await scheduled(s, [await s.account()]);
    await s.enable();
    const at = s.clock.value + 45 * 60_000;
    const moved = await move(s, campaign, at);
    expect(moved.campaign).toMatchObject({
      revision: campaign.revision,
      variants: [{ scheduledAt: at }],
    });
    expect(moved.jobs).toMatchObject([{ status: "queued", scheduledAt: at }]);
    s.clock.value = at - 1;
    await s.social.tick();
    expect(s.send).not.toHaveBeenCalled();
    s.clock.value = at;
    await s.social.tick();
    expect(s.send).toHaveBeenCalledTimes(1);
  });

  it("does not approve a post whose approval was already gone", async () => {
    const s = await fixture();
    const { campaign, jobs } = await scheduled(s, [await s.account()]);
    await s.enable();
    await s.store.db.prepare("UPDATE social_approvals SET signature='old'").run();
    const at = s.clock.value + 40 * 60_000;
    await move(s, campaign, at);
    s.clock.value = at;
    await s.social.tick();
    expect(s.send).not.toHaveBeenCalled();
    const [job] = (await s.call<{ jobs: SocialJob[] }>("campaigns.status", { id: campaign.id }))
      .jobs;
    expect(job).toMatchObject({ id: jobs[0].id, status: "cancelled" });
  });

  it("moves nothing for a stale revision, a past time, or a sent or running target", async () => {
    const s = await fixture();
    const [first, second] = [await s.account(), await s.account("linkedin")];
    const { campaign, jobs } = await scheduled(s, [first, second]);
    const at = s.clock.value + 2 * HOUR;
    await expect(move(s, campaign, at, { expectedRevision: 9 })).rejects.toThrow("changed");
    await expect(move(s, campaign, s.clock.value)).rejects.toThrow("future");
    for (const status of ["running", "succeeded"] as const) {
      await s.social.writeJob({ ...jobs[0], status });
      await expect(move(s, campaign, at, { accountIds: [first.id, second.id] })).rejects.toThrow(
        "still waiting in the queue",
      );
    }
    const stored = async () =>
      (await s.call<{ campaign: SocialCampaign }>("campaigns.status", { id: campaign.id }))
        .campaign;
    expect(await stored()).toEqual(campaign);
    // Without a selection the targets that still wait are moved and the sent one keeps its time.
    expect((await move(s, campaign, at)).jobs.map((job) => job.accountId)).toEqual([second.id]);
    expect((await stored()).variants.map((variant) => variant.scheduledAt)).toEqual([
      campaign.variants[0].scheduledAt,
      at,
    ]);
  });

  it("lets a dispatch pass that read the old time leave the moved post alone", async () => {
    const s = await fixture();
    const { campaign } = await scheduled(s, [await s.account()], s.clock.value);
    await s.enable();
    const paused = vi.spyOn(s.social, "get");
    let moved = false;
    paused.mockImplementationOnce(async (kind, id) => {
      // The pass already holds this job as due when the owner moves it.
      if (!moved) {
        moved = true;
        await move(s, campaign, s.clock.value + HOUR / 2);
      }
      return (await s.store.db
        .prepare("SELECT value FROM social_records WHERE kind=? AND id=?")
        .get(kind, id)
        .then((row) => JSON.parse(String(row!.value)))) as never;
    });
    await s.social.tick();
    expect(moved).toBe(true);
    expect(s.send).not.toHaveBeenCalled();
  });

  it("refuses a Facebook time that breaks the native schedule, and program posts", async () => {
    const s = await fixture();
    const created = await s.account("facebook");
    const page = (await s.social.accounts(owner)).find((item) => item.id === created.id)!;
    await s.social.put("account", page.id, { ...page, platformId: "1234567890" });
    const nativeAt = s.clock.value + 3 * HOUR;
    const campaign = await s.call<SocialCampaign>("campaigns.create", {
      name: "Native",
      projectIds: [s.a.id],
      variants: [
        {
          accountId: page.id,
          text: "Scheduled by Facebook.",
          facebook: { target: "feed", scheduledPublishAt: nativeAt },
        },
      ],
    });
    await s.call("campaigns.approve", { id: campaign.id });
    const [job] = await s.call<SocialJob[]>("campaigns.schedule", { id: campaign.id });
    await expect(move(s, campaign, nativeAt - 60_000)).rejects.toThrow("fixed time");
    await s.social.writeJob({ ...job, programId: "program-1" });
    await expect(move(s, campaign, s.clock.value + HOUR)).rejects.toThrow("programs.reschedule");
  });
});

describe("calendar.window", () => {
  const program = async (s: Fixture, account: SocialAccount, projectId: string) => {
    const base = defaultProgram(projectId, s.clock.value);
    const created = await s.call<SocialProgram>("programs.configure", {
      config: {
        ...base,
        name: "Daily tips",
        accountIds: [account.id],
        textAgent: { provider: "codex", model: "test" },
        brief: {
          topic: "Tips",
          title: "Tips",
          description: "Practical tips",
          audience: "Developers",
          language: "en",
          voice: "Helpful",
          cta: "",
          factIds: [],
        },
        approval: { mode: "automatic", steps: [] },
        totalPosts: null,
        schedule: {
          ...base.schedule,
          mode: "times",
          timeZone: "UTC",
          startsAt: s.clock.value,
          days: [1, 2, 3, 4, 5, 6, 7],
          times: ["10:00"],
        },
      },
    });
    return await s.call<SocialProgram>("programs.activate", {
      id: created.id,
      expectedRevision: created.revision,
      confirm: true,
    });
  };

  it("lists saved posts without a job and planned program posts, scoped to the project", async () => {
    const s = await fixture();
    const [mine, other] = [await s.account(), await s.account("x", [s.b.id], "Other")];
    const { campaign: queued } = await scheduled(s, [mine]);
    const draft = async (account: SocialAccount, projectId: string, at: number) =>
      await s.call<SocialCampaign>("campaigns.create", {
        name: "Draft",
        projectIds: [projectId],
        variants: [{ accountId: account.id, text: "Draft text.", scheduledAt: at }],
      });
    const inside = await draft(mine, s.a.id, s.clock.value + DAY);
    await draft(mine, s.a.id, s.clock.value + 30 * DAY);
    const foreign = await draft(other, s.b.id, s.clock.value + DAY);
    const daily = await program(s, mine, s.a.id);
    await program(s, other, s.b.id);

    const window = { from: s.clock.value, to: s.clock.value + 5 * DAY };
    const all = await s.call<CalendarWindowResult>("calendar.window", window);
    expect(all.drafts.map((item) => item.id).sort()).toEqual([inside.id, foreign.id].sort());
    expect(all.drafts.map((item) => item.id)).not.toContain(queued.id);

    const { principal } = await s.session(s.a.id);
    const own = await s.call<CalendarWindowResult>("calendar.window", window, principal);
    expect(own.drafts.map((item) => item.id)).toEqual([inside.id]);
    const slots: number[] = [];
    for (
      let at = nextProgramSlot(daily.schedule, s.clock.value);
      at !== undefined && at < window.to;
      at = followingProgramSlot(daily.schedule, at, daily.id, 0)
    )
      slots.push(at);
    expect(slots).toHaveLength(5);
    expect(own.occurrences.map((item) => item.at)).toEqual(slots);
    expect(own.occurrences.every((item) => item.programId === daily.id)).toBe(true);
    expect(own.occurrences.at(-1)).toEqual({
      programId: daily.id,
      projectId: s.a.id,
      programName: "Daily tips",
      at: slots.at(-1),
      accountIds: [mine.id],
      platforms: ["x"],
      status: "planned",
    });
    await expect(
      s.call("calendar.window", { ...window, projectId: s.b.id }, principal),
    ).rejects.toThrow("another project");
    await expect(s.call("calendar.window", { from: 5, to: 5 })).rejects.toThrow("93 days");
    // Reading the calendar creates nothing: the program still has only its first occurrences.
    const before = await s.call<ProgramDetail>("programs.status", { id: daily.id });
    await s.call("calendar.window", window);
    expect(await s.call("programs.status", { id: daily.id })).toEqual(before);
  });
});

describe("campaigns.adapt", () => {
  it("returns one text per account, retries a text that is too long and reports a failed account", async () => {
    let calls = 0;
    const generate = vi.fn<SocialTextGenerator>(async (_agent, prompt) => {
      calls += 1;
      if (prompt.includes("for linkedin")) throw new Error("token=secret");
      return JSON.stringify({ text: calls === 1 ? "x".repeat(300) : "Short." });
    });
    const s = await fixture(generate);
    await s.call("policy.save", {
      policies: { global: { agent: { provider: "codex", model: "test" } }, platforms: {} },
    });
    const [x, linkedin] = [await s.account(), await s.account("linkedin")];
    const input = {
      projectId: s.a.id,
      accountIds: [x.id],
      text: "A long owner post.",
      link: "https://example.com/launch",
    };
    expect(await s.call("campaigns.adapt", input)).toEqual({
      variants: [{ accountId: x.id, text: "Short." }],
      failed: [],
    });
    expect(generate).toHaveBeenCalledTimes(2);
    const [first, second] = generate.mock.calls.map((call) => call[3]?.operationId);
    expect(first).not.toBe(second);
    expect(await s.call("campaigns.adapt", { ...input, accountIds: [x.id, linkedin.id] })).toEqual({
      variants: [{ accountId: x.id, text: "Short." }],
      failed: [{ accountId: linkedin.id, reason: expect.not.stringContaining("secret") }],
    });
    await s.call("ai.stop", {});
    await expect(s.call("campaigns.adapt", input)).rejects.toThrow("stopped by the owner");
    const { principal } = await s.session();
    await expect(s.call("campaigns.adapt", input, principal)).rejects.toThrow();
  });
});
