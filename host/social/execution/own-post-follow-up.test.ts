import { afterEach, describe, expect, it, vi } from "vitest";
import type { BoostRule } from "../../../src/features/social/model/publishingKit";
import type {
  SocialAccount,
  SocialCampaign,
  SocialJob,
} from "../../../src/features/social/model/social";
import { SocialPlatformError } from "../../../src/integrations/social/adapter";
import { AutomationEventOutbox } from "../../automations/event-outbox";
import { fixture, owner, runCleanups } from "../social-test-support";

afterEach(runCleanups);

type Fixture = Awaited<ReturnType<typeof fixture>>;

async function plannedPost(s: Fixture, account: SocialAccount, firstComment = "  More below.  ") {
  const campaign = await s.call<SocialCampaign>("campaigns.create", {
    name: "Launch",
    projectIds: [s.a.id],
    variants: [
      { accountId: account.id, text: "The post.", scheduledAt: s.clock.value, firstComment },
    ],
  });
  await s.call("campaigns.approve", { id: campaign.id });
  const [job] = await s.call<SocialJob[]>("campaigns.schedule", { id: campaign.id });
  return { campaign, job };
}

const jobs = async (s: Fixture) =>
  (
    await s.store.db
      .prepare("SELECT value FROM social_jobs_all ORDER BY json_extract(value,'$.createdAt')")
      .all()
  ).map((row) => JSON.parse(String(row.value)) as SocialJob);
const followUps = async (s: Fixture) => (await jobs(s)).filter((job) => job.followUp);
const sentComments = (s: Fixture) =>
  s.send.mock.calls.filter(([, job]) => job.kind === "comment").map(([, job]) => job);

/** One dispatch pass after the account's own pacing delay. */
async function pass(s: Fixture) {
  s.clock.value += 60_000;
  await s.social.tick();
}

describe("first comment", () => {
  it("is trimmed on save and refused where the account cannot comment", async () => {
    const s = await fixture();
    const { campaign } = await plannedPost(s, await s.account());
    expect(campaign.variants[0].firstComment).toBe("More below.");
    await expect(plannedPost(s, await s.account("snapchat"))).rejects.toThrow(
      "This platform or connection cannot comment on its own posts.",
    );
    await expect(plannedPost(s, await s.account(), "x".repeat(281))).rejects.toThrow(
      "The first comment is longer than X allows.",
    );
  });

  it("is sent once under the published post, also across Host restarts", async () => {
    const s = await fixture();
    const { job } = await plannedPost(s, await s.account());
    await s.enable();
    await s.social.tick();
    // The comment committed together with the published status; the Host stops before sending it.
    expect(await followUps(s)).toMatchObject([
      { status: "queued", payload: { text: "More below.", postId: `post-${job.id}` } },
    ]);
    expect(sentComments(s)).toHaveLength(0);
    s.clock.value += 60_000;
    await s.restart();
    await pass(s);
    expect(sentComments(s)).toHaveLength(1);
    await s.restart();
    await pass(s);
    const [comment] = await followUps(s);
    expect(comment.status).toBe("succeeded");
    expect(sentComments(s)).toHaveLength(1);
    const repeat = await s.social.enqueueOwnPostFollowUp({
      parentJobId: job.id,
      action: { kind: "comment", text: "More below." },
      source: { kind: "first-comment" },
    });
    expect(repeat.id).toBe(comment.id);
  });

  it("is found by its post among the comments that came after it", async () => {
    const s = await fixture();
    const { job } = await plannedPost(s, await s.account());
    await s.enable();
    await s.social.tick();
    const [comment] = await followUps(s);
    const earlier = { ...comment, scheduledAt: comment.scheduledAt - 1 };
    for (let index = 0; index < 101; index++)
      await s.social.writeJob({ ...earlier, id: `c${index}`, dedupeKey: `c${index}` });
    const read = async (firstCommentOf: string) =>
      (
        await s.call<{ snapshot: { jobs: SocialJob[] } }>("workspace.snapshot", {
          section: "campaigns",
          limit: 1,
          filters: { jobs: { firstCommentOf } },
        })
      ).snapshot.jobs.map((item) => item.id);
    expect(await read(job.id)).toEqual([comment.id]);
    expect(await read("another-post")).toEqual([]);
  });

  it.each<[string, (s: Fixture, account: SocialAccount, campaign: SocialCampaign) => unknown]>([
    [
      "the comment permission is revoked",
      (s, account) =>
        s.call("accounts.grants", {
          accountId: account.id,
          projectId: s.a.id,
          permissions: ["read", "draft", "publish"],
        }),
    ],
    [
      "the campaign approval is gone",
      (s, _account, campaign) =>
        s.store.db.prepare("DELETE FROM social_approvals WHERE entity_id=?").run(campaign.id),
    ],
  ])("is not sent once %s", async (_name, revoke) => {
    const s = await fixture();
    const account = await s.account();
    const { campaign, job } = await plannedPost(s, account);
    await s.enable();
    await s.social.tick();
    await revoke(s, account, campaign);
    await pass(s);
    expect(sentComments(s)).toHaveLength(0);
    expect(await followUps(s)).toMatchObject([{ status: "cancelled", error: expect.any(String) }]);
    expect((await jobs(s)).find((item) => item.id === job.id)).toMatchObject({
      status: "succeeded",
    });
  });

  it("waits while the campaign is paused and continues afterwards", async () => {
    const s = await fixture();
    const { campaign } = await plannedPost(s, await s.account());
    await s.enable();
    await s.social.tick();
    await s.call("campaigns.pause", { id: campaign.id, paused: true });
    await pass(s);
    expect(await followUps(s)).toMatchObject([{ status: "queued", attempts: 0 }]);
    await s.call("campaigns.pause", { id: campaign.id, paused: false });
    await pass(s);
    expect(sentComments(s)).toHaveLength(1);
  });

  it("needs the owner under a post that AI published without approval", async () => {
    const s = await fixture();
    const account = await s.account();
    await s.call("autonomy.set", {
      accountId: account.id,
      policy: { levels: { publish: "autonomous", comment: "suggest" } },
      confirm: "ENABLE_AUTONOMY",
    });
    await s.enable();
    const { principal } = await s.session();
    const campaign = await s.call<SocialCampaign>(
      "campaigns.create",
      {
        name: "By an agent",
        projectIds: [s.a.id],
        variants: [
          {
            accountId: account.id,
            text: "The post.",
            scheduledAt: s.clock.value,
            firstComment: "More below.",
          },
        ],
      },
      principal,
    );
    await s.call("campaigns.schedule", { id: campaign.id }, principal);
    await s.social.tick();
    expect(s.send).toHaveBeenCalledTimes(1);
    await pass(s);
    expect(await followUps(s)).toMatchObject([
      { status: "review", reviewReason: "awaiting_approval" },
    ]);
    await s.call("campaigns.approve", { id: campaign.id });
    await pass(s);
    expect(sentComments(s)).toHaveLength(1);
  });

  it("holds an uncertain comment for review and leaves the post published", async () => {
    const s = await fixture();
    const { job } = await plannedPost(s, await s.account());
    s.send.mockImplementation(async (_account, sent) => {
      if (sent.kind === "comment") throw new SocialPlatformError("unknown");
      return { platformId: "post-1" };
    });
    await s.enable();
    await s.social.tick();
    await pass(s);
    await pass(s);
    expect(sentComments(s)).toHaveLength(1);
    expect(await followUps(s)).toMatchObject([{ status: "review" }]);
    expect((await jobs(s)).find((item) => item.id === job.id)?.status).toBe("succeeded");
  });
});

describe("follow-up rules", () => {
  const rule = (s: Fixture, account: SocialAccount, action: BoostRule["action"]): BoostRule => ({
    id: "rule-1",
    name: "Popular posts",
    projectId: s.a.id,
    accountId: account.id,
    metric: "likes",
    threshold: 10,
    action,
    windowDays: 7,
    enabled: true,
    fired: 0,
    createdAt: 1,
    updatedAt: 1,
  });
  async function published(s: Fixture) {
    const account = await s.account();
    const campaign = await s.campaign([account]);
    const [job] = await s.call<SocialJob[]>("campaigns.schedule", { id: campaign.id });
    await s.enable();
    await s.social.tick();
    return { account, job };
  }

  it("rechecks revoked grants at queue time and before dispatch", async () => {
    const s = await fixture();
    const { account, job } = await published(s);
    const saved = rule(s, account, { kind: "comment", text: "Thanks" });
    await s.social.audience.putRecord("boost-rule", saved.id, saved);
    const queue = () =>
      s.social.enqueueOwnPostFollowUp({
        parentJobId: job.id,
        action: saved.action,
        source: { kind: "boost-rule", ruleId: saved.id },
      });
    const grant = (permissions: string[]) =>
      s.call("accounts.grants", { accountId: account.id, projectId: s.a.id, permissions });
    await grant(["read", "publish"]);
    await expect(queue()).rejects.toThrow("publication and comment permission");
    await grant(["read", "publish", "comment"]);
    await queue();
    await grant(["read", "comment"]);
    await pass(s);
    expect(sentComments(s)).toHaveLength(0);
    expect((await followUps(s))[0].status).toBe("cancelled");
  });

  it("refuses a repost before any request where the adapter has none", async () => {
    const s = await fixture();
    const { account, job } = await published(s);
    await s.social.audience.putRecord("boost-rule", "rule-1", rule(s, account, { kind: "repost" }));
    await expect(
      s.social.enqueueOwnPostFollowUp({
        parentJobId: job.id,
        action: { kind: "repost" },
        source: { kind: "boost-rule", ruleId: "rule-1" },
      }),
    ).rejects.toThrow("cannot repost");
    expect(await followUps(s)).toEqual([]);
  });

  it("reposts once while the rule is unchanged and stops when the owner pauses it", async () => {
    const s = await fixture();
    const repost = vi.fn(async () => ({ platformId: "repost:1" }));
    s.adapters.x.repostOwnPost = repost;
    const { account, job } = await published(s);
    const saved = rule(s, account, { kind: "repost" });
    const queue = (ruleId: string) =>
      s.social.enqueueOwnPostFollowUp({
        parentJobId: job.id,
        action: { kind: "repost" },
        source: { kind: "boost-rule", ruleId },
      });
    await s.social.audience.putRecord("boost-rule", "rule-1", saved);
    expect((await queue("rule-1")).id).toBe((await queue("rule-1")).id);
    // A counter is not part of what the owner approved.
    await s.social.audience.putRecord("boost-rule", "rule-1", { ...saved, fired: 1 });
    await pass(s);
    expect(repost).toHaveBeenCalledTimes(1);

    await s.social.audience.putRecord("boost-rule", "rule-2", { ...saved, id: "rule-2" });
    await queue("rule-2");
    await s.social.audience.putRecord("boost-rule", "rule-2", {
      ...saved,
      id: "rule-2",
      enabled: false,
    });
    await pass(s);
    expect(repost).toHaveBeenCalledTimes(1);
    expect((await followUps(s)).map((item) => item.status)).toEqual(["succeeded", "cancelled"]);
  });
});

describe("publishing events", () => {
  it("reports a post Facebook holds when it becomes public, once, also after a restart", async () => {
    const s = await fixture();
    await new AutomationEventOutbox(s.store).prepare();
    const created = await s.account("facebook");
    const page = (await s.social.accounts(owner)).find((item) => item.id === created.id)!;
    await s.social.put("account", page.id, { ...page, platformId: "1234567890" });
    const publicAt = s.clock.value + 3 * 3_600_000;
    const campaign = await s.call<SocialCampaign>("campaigns.create", {
      name: "Held",
      projectIds: [s.a.id],
      variants: [
        {
          accountId: page.id,
          text: "Scheduled by Facebook.",
          scheduledAt: s.clock.value,
          facebook: { target: "feed", scheduledPublishAt: publicAt },
        },
      ],
    });
    await s.call("campaigns.approve", { id: campaign.id });
    await s.call("campaigns.schedule", { id: campaign.id });
    await s.enable();
    await s.social.tick();
    const [job] = await jobs(s);
    expect(job.status).toBe("succeeded");
    const events = async () =>
      await s.store.db.prepare("SELECT id,kind,at FROM automation_event_outbox").all();
    const listed = async () =>
      await s.social.publishedJobs({ since: publicAt, accountId: page.id, limit: 1 });
    s.clock.value = publicAt - 1;
    await s.social.tick();
    expect(await events()).toEqual([]);
    expect(await listed()).toEqual([]);

    await s.restart();
    // The event is no send, so the emergency stop does not lose or delay it.
    await s.call("execution.stop", {});
    s.clock.value = publicAt + 5000;
    await s.social.tick();
    await s.restart();
    await s.social.tick();
    expect(await events()).toEqual([
      { id: `social-post:${job.id}:published`, kind: "social.post_published", at: publicAt },
    ]);
    // Accepted hours ago, but among the newest public posts.
    await s.social.writeJob({
      ...job,
      id: "older",
      dedupeKey: "older",
      payload: { text: "Sent later, public earlier.", media: [] },
      dispatchedAt: publicAt - 1000,
    });
    expect((await listed()).map((item) => item.id)).toEqual([job.id]);
  });

  it("reports each outcome of a post to its project's automations once", async () => {
    const s = await fixture();
    await new AutomationEventOutbox(s.store).prepare();
    const account = await s.account();
    const first = await plannedPost(s, account);
    s.send.mockRejectedValueOnce(new SocialPlatformError("rejected"));
    await s.enable();
    await s.social.tick();
    await s.call("jobs.retry", { id: first.job.id });
    await pass(s);
    await pass(s);
    // A later write of the same outcome, such as a delivery receipt, is not a new event.
    const stored = (await jobs(s)).find((job) => job.id === first.job.id)!;
    await s.social.writeJob(stored);
    const events = await s.store.db
      .prepare("SELECT kind,project_id,data FROM automation_event_outbox ORDER BY sequence")
      .all();
    expect(events.map((event) => [event.kind, event.project_id])).toEqual([
      ["social.post_failed", s.a.id],
      ["social.post_published", s.a.id],
    ]);
    expect(JSON.parse(String(events[0].data))).toEqual({
      accountId: account.id,
      platform: "x",
      jobId: first.job.id,
      campaignId: first.campaign.id,
      reason: expect.stringContaining("rejected"),
    });
    expect(JSON.parse(String(events[1].data)).url).toBe(`https://example.com/${first.job.id}`);
    expect(await s.social.publishedJobs({ since: 0, accountId: account.id, limit: 5 })).toEqual([
      stored,
    ]);
    expect(owner.kind).toBe("owner");
  });
});
