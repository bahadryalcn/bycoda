import { afterEach, describe, expect, it } from "vitest";
import type {
  BestTimesResult,
  MetricsHistoryResult,
} from "../../../src/features/social/model/publishingKit";
import { SocialPlatformError } from "../../../src/integrations/social/adapter";
import type { SocialPrincipal } from "../social";
import { fixture, runCleanups } from "../social-test-support";
import {
  DAY,
  HOUR,
  PUBLISHED,
  cleanMetricFixtures,
  metricFixture,
  videoJob,
  youtubeAccount,
} from "./metric-test-support";
import { metricActions, sampleDueMetrics } from "./metrics";

afterEach(async () => {
  await cleanMetricFixtures();
  await runCleanups();
});

type MetricFixture = Awaited<ReturnType<typeof metricFixture>>;

async function passAt(f: MetricFixture, age: number) {
  f.clock.value = PUBLISHED + age;
  await sampleDueMetrics(f.background());
}
const samples = async (f: MetricFixture, jobId = "job-1") =>
  (await f.store.metricSamplesOf([jobId])).map((sample) => sample.at - PUBLISHED);

describe("metric sampling", () => {
  it("measures each checkpoint once, also across a restart", async () => {
    const f = await metricFixture();
    await passAt(f, 30 * 60_000);
    expect(f.read).not.toHaveBeenCalled();
    await passAt(f, HOUR);
    await f.restart();
    await passAt(f, 2 * HOUR);
    expect(await samples(f)).toEqual([HOUR]);
    await passAt(f, 6 * HOUR);
    await passAt(f, 7 * HOUR);
    expect(f.read).toHaveBeenCalledTimes(2);

    // The Host was off for days: one read closes every checkpoint that passed meanwhile.
    await passAt(f, 8 * DAY);
    await passAt(f, 9 * DAY);
    expect(await samples(f)).toEqual([HOUR, 6 * HOUR, 8 * DAY]);
    await passAt(f, 14 * DAY);
    await passAt(f, 30 * DAY);
    await passAt(f, 36 * DAY);
    expect(f.read).toHaveBeenCalledTimes(5);
  });

  it("counts a natively scheduled post from the time it becomes visible", async () => {
    const youtube = { publishAt: PUBLISHED + 5 * HOUR, privacy: "private" } as never;
    const f = await metricFixture({
      jobs: [videoJob(1, { visibility: "private", payload: { text: "", media: [], youtube } })],
    });
    await passAt(f, 5.5 * HOUR);
    expect(f.read).not.toHaveBeenCalled();
    await passAt(f, 6 * HOUR);
    expect(f.read).toHaveBeenCalledTimes(1);
  });

  it("waits out a rate limit, longer after each one, and resumes afterwards", async () => {
    const f = await metricFixture();
    f.read.mockRejectedValueOnce(
      new SocialPlatformError("rate_limit", PUBLISHED + HOUR + 3 * HOUR),
    );
    await passAt(f, HOUR);
    await f.restart();
    await passAt(f, 3 * HOUR);
    expect(f.read).toHaveBeenCalledTimes(1);
    await passAt(f, 4 * HOUR);
    expect(f.read).toHaveBeenCalledTimes(2);
    expect(await samples(f)).toEqual([4 * HOUR]);
  });

  it("limits the backoff to the account the provider refused", async () => {
    const f = await metricFixture({
      accounts: [youtubeAccount(), youtubeAccount({ id: "yt-2" })],
      jobs: [videoJob(1), videoJob(2, { accountId: "yt-2" })],
    });
    f.read.mockImplementation(async (account, _token, ids) => {
      if (account.id === "yt") throw new SocialPlatformError("rate_limit");
      return { [ids[0]]: { views: 5 } };
    });
    await passAt(f, HOUR);
    expect(await samples(f, "job-1")).toEqual([]);
    expect(await samples(f, "job-2")).toEqual([HOUR]);
  });

  it("gives up one checkpoint of a post that keeps failing", async () => {
    const f = await metricFixture();
    f.read.mockRejectedValue(new SocialPlatformError("unknown"));
    for (let hour = 24; hour < 48; hour++) await passAt(f, hour * HOUR);
    const check = (await f.store.latestMetricChecks(["job-1"])).get("job-1");
    expect(check?.skipped).toBe("failed");
    expect(f.read).toHaveBeenCalledTimes(5);
  });

  it("records unsupported and deleted posts instead of asking again", async () => {
    const f = await metricFixture({
      accounts: [youtubeAccount(), youtubeAccount({ id: "web", connection: "browser" })],
      jobs: [
        videoJob(1),
        videoJob(2, { accountId: "web" }),
        videoJob(3, { platformId: "web:youtube:post" }),
      ],
    });
    f.read.mockResolvedValue({});
    await passAt(f, HOUR);
    await passAt(f, 2 * HOUR);
    const checks = await f.store.latestMetricChecks(["job-1", "job-2", "job-3"]);
    expect([...checks.values()].map((check) => [check.jobId, check.skipped]).sort()).toEqual([
      ["job-1", "unavailable"],
      ["job-2", "unsupported"],
      ["job-3", "unsupported"],
    ]);
    expect(f.read).toHaveBeenCalledTimes(1);
    expect(f.read.mock.calls[0][2]).toEqual(["video-00001"]);
  });

  it.each([
    ["paused", { paused: true }],
    ["disconnected", { connected: false }],
    ["running on another Host", { executorId: "host-2" }],
    [
      "X without the owner's paid API choice",
      { platform: "x", accountType: "member", scopes: ["tweet.read", "users.read"] },
    ],
  ] as const)("never reads an account that is %s", async (_name, overrides) => {
    const f = await metricFixture({
      accounts: [
        youtubeAccount({
          ...overrides,
          scopes: [...("scopes" in overrides ? overrides.scopes : youtubeAccount().scopes)],
        }),
      ],
      jobs: [videoJob(1, { platformId: "12345678901" })],
    });
    await passAt(f, DAY);
    expect(f.read).not.toHaveBeenCalled();
    expect((await f.store.latestMetricChecks(["job-1"])).size).toBe(0);
  });

  it("reads nothing while Social is stopped", async () => {
    const f = await metricFixture();
    f.settings.stopped = "true";
    await passAt(f, DAY);
    expect(f.read).not.toHaveBeenCalled();
  });

  it("keeps 400 days", async () => {
    const f = await metricFixture({ jobs: [] });
    const now = PUBLISHED + 500 * DAY;
    for (const age of [401, 399])
      await f.store.addMetricCheck({
        jobId: "job-1",
        accountId: "yt",
        at: now - age * DAY,
        views: 1,
      });
    await passAt(f, 500 * DAY);
    expect(await samples(f)).toEqual([101 * DAY]);
  });
});

describe("best times", () => {
  /** Monday posts at 23:30 UTC are Tuesday 02:30 in Istanbul and do better than Friday posts. */
  async function measured(count: number) {
    const monday = Date.UTC(2026, 11, 7, 23, 30);
    const friday = Date.UTC(2026, 11, 11, 12);
    const jobs = Array.from({ length: count }, (_, index) =>
      videoJob(index, {
        dispatchedAt: (index % 2 ? friday : monday) - (index >> 1) * 7 * DAY,
        projectIds: [index % 2 ? "p2" : "p1"],
      }),
    );
    const f = await metricFixture({ jobs });
    f.clock.value = PUBLISHED + 30 * DAY;
    for (const [index, job] of jobs.entries()) {
      const add = (age: number, likes: number) =>
        f.store.addMetricCheck({
          jobId: job.id,
          accountId: "yt",
          at: job.dispatchedAt! + age,
          likes,
        });
      // Only the sample at one day is comparable; the others would reverse the answer.
      await add(HOUR, index % 2 ? 900 : 0);
      await add(DAY, index % 2 ? 10 : 30);
      await add(30 * DAY, index % 2 ? 900 : 0);
    }
    return f;
  }
  const best = (f: MetricFixture) =>
    f.call<BestTimesResult>(metricActions, "metrics.bestTimes", { accountId: "yt" });

  it("names no time below the minimum number of measured posts", async () => {
    const f = await measured(19);
    expect(await best(f)).toMatchObject({ enough: false, times: [], posts: 19, minimumPosts: 20 });
  });

  it("groups by the account's posting time zone and compares posts at one day", async () => {
    const f = await measured(20);
    await f.store.putRecord("posting-slots", "yt", {
      accountId: "yt",
      timeZone: "Europe/Istanbul",
      slots: [],
      isDefault: false,
    });
    expect(await best(f)).toEqual({
      accountId: "yt",
      timeZone: "Europe/Istanbul",
      posts: 20,
      enough: true,
      minimumPosts: 20,
      times: [{ day: 2, hour: 2, posts: 10, score: 1.5 }],
    });
  });

  it("does not count posts first measured long after publishing", async () => {
    const jobs = Array.from({ length: 20 }, (_, index) => videoJob(index));
    const f = await metricFixture({ jobs });
    await passAt(f, 20 * DAY);
    expect(await best(f)).toMatchObject({ enough: false, posts: 0 });
  });
});

describe("metric history access", () => {
  it("shows a project session only its own posts on accounts it may read", async () => {
    const f = await fixture();
    const shared = await f.account("x", [f.a.id, f.b.id]);
    const other = await f.account("x", [f.b.id]);
    const add = async (id: string, accountId: string, projectId: string, at: number) => {
      await f.social.writeJob(
        videoJob(1, { id, dedupeKey: id, accountId, projectIds: [projectId] }),
      );
      await f.social.audience.addMetricCheck({ jobId: id, accountId, at, views: at });
    };
    await add("mine", shared.id, f.a.id, 10);
    await add("theirs", shared.id, f.b.id, 5);
    await add("hidden", other.id, f.b.id, 20);
    await f.social.audience.addMetricCheck({
      jobId: "mine",
      accountId: shared.id,
      at: 30,
      skipped: "unavailable",
    });
    const history = (input: Record<string, unknown>, principal?: SocialPrincipal) =>
      f.call<MetricsHistoryResult>("metrics.history", { from: 0, to: 100, ...input }, principal);
    const ids = ({ samples }: MetricsHistoryResult) => samples.map((sample) => sample.jobId);
    const { principal } = await f.session(f.a.id);

    expect(await history({}, principal)).toEqual({
      samples: [{ jobId: "mine", accountId: shared.id, at: 10, views: 10 }],
      since: 10,
      truncated: false,
    });
    expect(ids(await history({ jobId: "theirs" }, principal))).toEqual([]);
    await expect(history({ accountId: other.id }, principal)).rejects.toThrow("no permission");
    await expect(history({ projectId: f.b.id }, principal)).rejects.toThrow("another project");
    expect(ids(await history({}))).toEqual(["theirs", "mine", "hidden"]);
    expect(ids(await history({ projectId: f.b.id }))).toEqual(["theirs", "hidden"]);
  });

  it("returns the newest 5000 samples and says that older ones were left out", async () => {
    const f = await metricFixture();
    await f.store.transaction(async () => {
      for (let at = 1; at <= 5001; at++)
        await f.store.addMetricCheck({ jobId: "job-1", accountId: "yt", at, views: at });
    });
    const page = await f.call<MetricsHistoryResult>(metricActions, "metrics.history", {
      from: 0,
      to: 6000,
    });
    expect(page).toMatchObject({ truncated: true, since: 1 });
    expect([page.samples.length, page.samples[0].at, page.samples.at(-1)?.at]).toEqual([
      5000, 2, 5001,
    ]);
  });
});
