import { afterEach, describe, expect, it } from "vitest";
import type { BoostRule } from "../../../src/features/social/model/publishingKit";
import type { SocialJob } from "../../../src/features/social/model/social";
import { SocialPlatformError } from "../../../src/integrations/social/adapter";
import { fixture, runCleanups } from "../social-test-support";
import { boostActions, runBoostRules } from "./boosts";
import {
  DAY,
  HOUR,
  PUBLISHED,
  cleanMetricFixtures,
  metricFixture,
  videoJob,
  youtubeAccount,
} from "./metric-test-support";
import { runPublishingBackground } from "./publishing-background";

afterEach(async () => {
  await cleanMetricFixtures();
  await runCleanups();
});

const settings = {
  name: "Popular videos",
  projectId: "p1",
  accountId: "yt",
  metric: "views",
  threshold: 50,
  action: { kind: "comment", text: "Thank you for watching." },
  windowDays: 7,
};

type MetricFixture = Awaited<ReturnType<typeof metricFixture>>;

const save = (f: MetricFixture, input: Record<string, unknown> = {}) =>
  f.call<BoostRule>(boostActions, "boosts.save", { ...settings, ...input });
const setEnabled = async (f: MetricFixture, id: string, enabled: boolean, seen?: BoostRule) =>
  f.call<BoostRule>(boostActions, "boosts.setEnabled", {
    id,
    enabled,
    ...(enabled
      ? {
          confirm: "ENABLE_AUTOMATIC_FOLLOW_UPS",
          expectedUpdatedAt: (seen ?? (await f.store.getRecord("boost-rule", id)))?.updatedAt,
        }
      : {}),
  });
const passAt = async (f: MetricFixture, age: number) => {
  f.clock.value = PUBLISHED + age;
  await runBoostRules(f.background());
};
const measure = (f: MetricFixture, jobId: string, age: number, views?: number) =>
  f.store.addMetricCheck({
    jobId,
    accountId: "yt",
    at: PUBLISHED + age,
    ...(views === undefined ? { skipped: "unavailable" as const } : { views }),
  });

async function enabledFixture(jobs?: SocialJob[]) {
  const f = await metricFixture({ jobs });
  const rule = await save(f);
  await setEnabled(f, rule.id, true);
  return { f, rule };
}

describe("follow-up rules", () => {
  it("fires once per post, also after a restart and later samples", async () => {
    const { f, rule } = await enabledFixture();
    await measure(f, "job-1", HOUR, 49);
    await passAt(f, HOUR);
    expect(f.enqueue).not.toHaveBeenCalled();
    await measure(f, "job-1", 6 * HOUR, 50);
    await passAt(f, 6 * HOUR);
    expect(f.enqueue.mock.calls).toEqual([
      [
        {
          parentJobId: "job-1",
          action: settings.action,
          source: { kind: "boost-rule", ruleId: rule.id },
        },
      ],
    ]);
    await f.restart();
    await measure(f, "job-1", DAY, 500);
    await passAt(f, DAY);
    expect(f.enqueue).toHaveBeenCalledTimes(1);
    expect(await f.store.getRecord("boost-rule", rule.id)).toMatchObject({
      fired: 1,
      lastFiredAt: PUBLISHED + 6 * HOUR,
    });
  });

  it("needs the exact confirmation and turns off when an enabled rule is edited", async () => {
    const f = await metricFixture();
    const rule = await save(f);
    expect(rule.enabled).toBe(false);
    await expect(
      f.call(boostActions, "boosts.setEnabled", { id: rule.id, enabled: true, confirm: "yes" }),
    ).rejects.toThrow("Confirm");
    await setEnabled(f, rule.id, true);
    expect((await save(f, { id: rule.id })).enabled).toBe(true);
    expect((await save(f, { id: rule.id, threshold: 60 })).enabled).toBe(false);
    await measure(f, "job-1", HOUR, 100);
    await passAt(f, HOUR);
    expect(f.enqueue).not.toHaveBeenCalled();
  });

  it("does not fire when the owner disables the rule while the post is read again", async () => {
    const { f, rule } = await enabledFixture();
    await measure(f, "job-1", HOUR, 100);
    f.read.mockImplementationOnce(async (_account, _token, ids) => {
      await setEnabled(f, rule.id, false);
      return { [ids[0]]: { views: 100 } };
    });
    await passAt(f, 5 * HOUR);
    expect(f.read).toHaveBeenCalledTimes(1);
    expect(f.enqueue).not.toHaveBeenCalled();
  });

  it("refuses to enable a rule that another window changed after the owner saw it", async () => {
    const f = await metricFixture();
    const seen = await save(f);
    // Saved in the same millisecond, with a comment the owner has not read.
    await save(f, { id: seen.id, action: { kind: "comment", text: "Something else." } });
    await expect(setEnabled(f, seen.id, true, seen)).rejects.toThrow("The rule changed.");
    await expect(
      f.call(boostActions, "boosts.setEnabled", {
        id: seen.id,
        enabled: true,
        confirm: "ENABLE_AUTOMATIC_FOLLOW_UPS",
      }),
    ).rejects.toThrow("The rule changed.");
  });

  it("never fires for a deleted post or a metric that was not measured", async () => {
    const { f } = await enabledFixture([videoJob(1), videoJob(2), videoJob(3)]);
    await measure(f, "job-1", HOUR, 100);
    await measure(f, "job-1", 6 * HOUR);
    await f.store.addMetricCheck({
      jobId: "job-2",
      accountId: "yt",
      at: PUBLISHED + 6 * HOUR,
      likes: 900,
    });
    // Popular an hour after publishing, deleted since: the read before acting finds nothing.
    await measure(f, "job-3", HOUR, 100);
    f.read.mockResolvedValueOnce({});
    await passAt(f, 6 * HOUR);
    expect(f.read.mock.calls.map((call) => call[2])).toEqual([["video-00003"]]);
    expect(f.enqueue).not.toHaveBeenCalled();
  });

  it("acts on at most three posts a day and only inside the window", async () => {
    const old = videoJob(9, { dispatchedAt: PUBLISHED - 8 * DAY });
    const jobs = [old, ...[1, 2, 3, 4].map((index) => videoJob(index))];
    const { f } = await enabledFixture(jobs);
    for (const job of jobs) await measure(f, job.id, HOUR, 100);
    await passAt(f, HOUR);
    await passAt(f, 2 * HOUR);
    expect(f.enqueue).toHaveBeenCalledTimes(3);
    await passAt(f, DAY + 2 * HOUR);
    expect(f.enqueue.mock.calls.map(([input]) => input.parentJobId).sort()).toEqual([
      "job-1",
      "job-2",
      "job-3",
      "job-4",
    ]);
  });

  it("continues past a post the queue refuses and shows the reason", async () => {
    const { f, rule } = await enabledFixture([
      videoJob(1),
      videoJob(2, { dispatchedAt: PUBLISHED + 1 }),
    ]);
    await measure(f, "job-1", HOUR, 100);
    await measure(f, "job-2", HOUR, 100);
    f.enqueue.mockRejectedValueOnce(new Error("Comments are closed."));
    await passAt(f, HOUR);
    expect(await f.store.getRecord("boost-rule", rule.id)).toMatchObject({
      fired: 1,
      lastError: "Comments are closed.",
    });
    await passAt(f, 2 * HOUR);
    const recovered = await f.store.getRecord("boost-rule", rule.id);
    expect(recovered).toMatchObject({ fired: 2 });
    expect(recovered?.lastError).toBeUndefined();
  });

  it.each([
    ["stopped", { stopped: "true" }],
    ["not sending", { sending: "false" }],
  ])("does nothing while Social is %s", async (_name, change) => {
    const { f } = await enabledFixture();
    await measure(f, "job-1", HOUR, 100);
    Object.assign(f.settings, change);
    await passAt(f, HOUR);
    expect(f.enqueue).not.toHaveBeenCalled();
  });

  it("leaves a paused account and other projects' posts alone", async () => {
    const { f } = await enabledFixture([videoJob(1), videoJob(2, { projectIds: ["p2"] })]);
    await measure(f, "job-1", HOUR, 100);
    await measure(f, "job-2", HOUR, 100);
    f.accounts[0] = youtubeAccount({ paused: true });
    await passAt(f, HOUR);
    expect(f.enqueue).not.toHaveBeenCalled();
    f.accounts[0] = youtubeAccount();
    await passAt(f, 2 * HOUR);
    expect(f.enqueue.mock.calls.map(([input]) => input.parentJobId)).toEqual(["job-1"]);
  });

  it("prepares a disabled rule without access and checks activation and enabled saves", async () => {
    const f = await metricFixture();
    f.accounts[0] = youtubeAccount({ grants: {} });
    const rule = await save(f);
    expect(rule.enabled).toBe(false);
    expect(f.accounts[0].grants).toEqual({});
    await expect(setEnabled(f, rule.id, true)).rejects.toThrow("RULE_ACCESS_CHANGED");
    f.accounts[0] = youtubeAccount();
    await setEnabled(f, rule.id, true);
    f.accounts[0] = youtubeAccount({ grants: { p1: ["read", "publish"] } });
    await expect(save(f, { id: rule.id })).rejects.toThrow("publication and comment permission");
  });

  it("refuses a rule the account can never carry out", async () => {
    const f = await metricFixture({
      accounts: [
        youtubeAccount(),
        youtubeAccount({ id: "web", connection: "browser" }),
        youtubeAccount({ id: "read-only", scopes: youtubeAccount().scopes.slice(0, 1) }),
      ],
    });
    await expect(save(f, { action: { kind: "repost" } })).rejects.toThrow("cannot repost");
    await expect(save(f, { metric: "reach" })).rejects.toThrow("does not report reach");
    await expect(save(f, { accountId: "web" })).rejects.toThrow("no official post metrics");
    await expect(save(f, { accountId: "read-only" })).rejects.toThrow("Reconnect this account");
    f.adapter.repostOwnPost = async () => {
      throw new SocialPlatformError("unknown");
    };
    expect((await save(f, { action: { kind: "repost" } })).action).toEqual({ kind: "repost" });
  });

  it("rolls back partial follow-up access on refusal", async () => {
    const f = await fixture();
    const account = await f.account();
    const target = { accountId: account.id, projectId: f.a.id };
    const rule = await f.call<BoostRule>("boosts.save", { ...settings, ...target });
    await f.call("accounts.grants", { ...target, permissions: ["read"] });
    const enable = (add: string[]) =>
      f.call<BoostRule>("boosts.setEnabled", {
        id: rule.id,
        enabled: true,
        expectedUpdatedAt: rule.updatedAt,
        confirm: "ENABLE_AUTOMATIC_FOLLOW_UPS",
        access: [{ ...target, add }],
      });
    await expect(enable(["publish"])).rejects.toThrow("RULE_ACCESS_CHANGED");
    expect((await f.social.account(account.id)).grants[f.a.id]).toEqual(["read"]);
    expect((await enable(["publish", "comment"])).enabled).toBe(true);
    expect((await f.social.account(account.id)).grants[f.a.id]).toContain("publish");
  });
  it("measures a post and queues one comment through the real service", async () => {
    const f = await fixture();
    const account = await f.account("x");
    f.adapters.x.getAnalytics = async (_account, _token, ids) =>
      Object.fromEntries(ids.map((id) => [id, { views: 80 }]));
    await f.enable();
    const job = videoJob(1, {
      accountId: account.id,
      projectIds: [f.a.id],
      platformId: "1234567890",
      dispatchedAt: f.clock.value - 30 * 60_000,
    });
    await f.social.writeJob(job);
    const rule = await f.call<BoostRule>("boosts.save", {
      ...settings,
      projectId: f.a.id,
      accountId: account.id,
    });
    await f.call("boosts.setEnabled", {
      id: rule.id,
      enabled: true,
      confirm: "ENABLE_AUTOMATIC_FOLLOW_UPS",
      expectedUpdatedAt: rule.updatedAt,
    });
    const pass = async (minutes: number) => {
      f.clock.value += minutes * 60_000;
      await runPublishingBackground({
        service: f.social,
        store: f.social.audience,
        now: () => f.clock.value,
        executorId: f.store.environmentId,
        current: () => true,
      });
    };
    await pass(40);
    await pass(10);
    const queued = (await f.call<SocialJob[]>("jobs.status")).filter((item) => item.id !== job.id);
    expect(queued).toMatchObject([
      { kind: "comment", accountId: account.id, payload: { text: settings.action.text } },
    ]);
    expect((await f.call<BoostRule[]>("boosts.list"))[0].fired).toBe(1);
  });

  it("is reachable only by the owner", async () => {
    const f = await fixture();
    const { principal } = await f.session();
    for (const action of ["boosts.list", "boosts.save", "boosts.setEnabled", "boosts.delete"])
      await expect(f.call(action, {}, principal)).rejects.toThrow("Only the account owner");
    expect(await f.call("boosts.list")).toEqual([]);
  });
});
