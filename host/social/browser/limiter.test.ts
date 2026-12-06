import { afterEach, expect, it, vi } from "vitest";
import { SocialPlatformError, type SocialAdapter } from "../../../src/integrations/social/adapter";
import {
  SOCIAL_ACCOUNT_TYPES,
  type SocialAccount,
  type SocialCampaign,
  type SocialJob,
} from "../../../src/features/social/model/social";
import { fixture, runCleanups } from "../social-test-support";
import { BrowserSendLimiter, humanDelay, type BrowserLimiterStore } from "./limiter";

afterEach(runCleanups);

const T0 = Date.UTC(2026, 9, 26, 10, 0, 0);
const NEXT_DAY = Date.UTC(2026, 9, 27);

/** In-memory stand-in for the persisted counter and settings rows the limiter uses. */
function fakeStore() {
  const settings = new Map<string, string>();
  const counters = new Map<string, number>();
  const store: BrowserLimiterStore = {
    async getSetting(key) {
      return settings.get(key);
    },
    async putSetting(key, value) {
      settings.set(key, value);
    },
    async getCounter(accountId, action, day) {
      return counters.get(`${accountId}|${action}|${day}`) ?? 0;
    },
    async incrementCounter(accountId, action, day, by = 1) {
      const key = `${accountId}|${action}|${day}`;
      const next = (counters.get(key) ?? 0) + by;
      counters.set(key, next);
      return next;
    },
  };
  return { store, settings, counters };
}

function clock(start: number) {
  let at = start;
  return {
    now: () => at,
    set(next: number) {
      at = next;
    },
  };
}

it("enforces the minimum gap between browser sends for one account", async () => {
  const time = clock(T0);
  const limiter = new BrowserSendLimiter({ now: time.now });
  await limiter.reserve("account-a");
  await limiter.record("account-a");
  time.set(T0 + 10_000);
  await expect(limiter.reserve("account-a")).rejects.toMatchObject({
    code: "rate_limit",
    retryAt: T0 + 30_000,
  });
  // Another account is not paced by this one.
  await expect(limiter.reserve("account-b")).resolves.toBeUndefined();
  time.set(T0 + 30_000);
  await expect(limiter.reserve("account-a")).resolves.toBeUndefined();
});

it("keeps the gap and daily count across limiter instances when the store is shared", async () => {
  const { store, settings } = fakeStore();
  const first = new BrowserSendLimiter({ store, now: () => T0 });
  await first.record("account-a");
  expect(settings.get("browser-send:last:account-a")).toBe(String(T0));
  expect(settings.has("rate:account-a")).toBe(false);

  const restarted = new BrowserSendLimiter({ store, now: () => T0 + 5_000 });
  await expect(restarted.reserve("account-a")).rejects.toMatchObject({
    code: "rate_limit",
    retryAt: T0 + 30_000,
  });
});

it("refuses sends after the daily cap and resets at the next UTC day", async () => {
  const { store } = fakeStore();
  const time = clock(T0);
  const limiter = new BrowserSendLimiter({ store, now: time.now, dailyLimit: 1 });
  await limiter.record("account-a");

  time.set(T0 + 60_000);
  await expect(limiter.reserve("account-a")).rejects.toMatchObject({
    code: "rate_limit",
    retryAt: NEXT_DAY,
  });

  time.set(NEXT_DAY + 60_000);
  await expect(limiter.reserve("account-a")).resolves.toBeUndefined();
});

it("keeps only the in-memory gap when no store is configured", async () => {
  const time = clock(T0);
  const limiter = new BrowserSendLimiter({ now: time.now, dailyLimit: 1 });
  await limiter.record("account-a");
  time.set(T0 + 31_000);
  // Without a store there is no daily counter, so the cap cannot apply.
  await expect(limiter.reserve("account-a")).resolves.toBeUndefined();
  // A fresh instance has no memory and no persisted rows.
  await expect(
    new BrowserSendLimiter({ now: () => T0 }).reserve("account-a"),
  ).resolves.toBeUndefined();
});

it("forgets only the in-memory gap for a disconnected account", async () => {
  const time = clock(T0);
  const limiter = new BrowserSendLimiter({ now: time.now });
  await limiter.record("account-a");
  limiter.forget("account-a");
  time.set(T0 + 1_000);
  await expect(limiter.reserve("account-a")).resolves.toBeUndefined();
});

it("computes human delays inside the requested bounds", () => {
  expect(humanDelay(1_000, 3_000, () => 0)).toBe(1_000);
  expect(humanDelay(1_000, 3_000, () => 1)).toBe(3_000);
  expect(humanDelay(1_000, 3_000, () => 0.5)).toBe(2_000);
  expect(() => humanDelay(3_000, 1_000)).toThrow(RangeError);
  expect(() => humanDelay(-1, 1_000)).toThrow(RangeError);
});

it("raises a platform error for a refused send", async () => {
  const limiter = new BrowserSendLimiter({ now: () => T0 });
  await limiter.record("account-a");
  const error = await limiter.reserve("account-a").catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(SocialPlatformError);
});

it("refuses a send at an invalid clock reading before any counter is read or written", async () => {
  const { store, counters } = fakeStore();
  const limiter = new BrowserSendLimiter({ store, now: () => Number.NaN });
  await expect(limiter.reserve("acc-1")).rejects.toThrow(RangeError);
  expect(counters.size).toBe(0);
});

async function browserDispatchFixture(options: { dailyLimit?: number } = {}) {
  let limiter!: BrowserSendLimiter;
  const browserSend = vi.fn<SocialAdapter["send"]>(async (account, job) => {
    await limiter.reserve(account.id);
    await limiter.record(account.id);
    return {
      platformId: `browser-${job.id}`,
      url: `https://x.com/status/${job.id}`,
    };
  });
  const browserAdapter: SocialAdapter = {
    send: browserSend,
    poll: async () => ({ events: [] }),
  };
  const s = await fixture(undefined, browserAdapter);
  const pacingStore: BrowserLimiterStore = {
    getCounter: (...args) => s.social.audience.getCounter(...args),
    incrementCounter: (...args) => s.social.audience.incrementCounter(...args),
    getSetting: (...args) => s.social.audience.getSetting(...args),
    putSetting: (...args) => s.social.audience.putSetting(...args),
  };
  limiter = new BrowserSendLimiter({
    store: pacingStore,
    now: () => s.clock.value,
    dailyLimit: options.dailyLimit,
  });
  const account = await s.call<SocialAccount>("accounts.create", {
    platform: "x",
    accountType: SOCIAL_ACCOUNT_TYPES.x[0],
    connection: "browser",
    name: "Browser X",
    projectIds: [s.a.id],
  });
  await s.social.connectAccount(
    account.id,
    {
      platformId: `web:x:${account.id}`,
      name: account.name,
      connection: "browser",
      scopes: [],
      accessApproved: true,
    },
    { accessToken: "browser-session" },
  );
  await s.call("accounts.grants", {
    accountId: account.id,
    projectId: s.a.id,
    permissions: ["read", "draft", "publish"],
  });
  await s.enable();
  const schedulePost = async (text: string, scheduledAt: number) => {
    const campaign = await s.call<SocialCampaign>("campaigns.create", {
      name: text,
      projectIds: [s.a.id],
      variants: [{ accountId: account.id, text, scheduledAt, media: [], factIds: [] }],
    });
    await s.call("campaigns.approve", { id: campaign.id });
    const [job] = await s.call<SocialJob[]>("campaigns.schedule", { id: campaign.id });
    return job;
  };
  return { s, account, browserSend, schedulePost };
}

it("dispatches consecutive browser sends spaced 30 to 40 seconds apart without colliding with the dispatcher cooldown", async () => {
  const { s, account, browserSend, schedulePost } = await browserDispatchFixture();
  const t0 = s.clock.value;
  const first = await schedulePost("First browser post.", t0);
  const second = await schedulePost("Second browser post.", t0 + 35_000);
  const third = await schedulePost("Third browser post.", t0 + 65_000);

  await s.social.tick();
  expect(browserSend).toHaveBeenCalledTimes(1);
  expect(await s.call<SocialJob>("jobs.status", { id: first.id })).toMatchObject({
    status: "succeeded",
    attempts: 1,
  });

  s.clock.value = t0 + 35_000;
  await s.social.tick();
  expect(browserSend).toHaveBeenCalledTimes(2);
  expect(await s.call<SocialJob>("jobs.status", { id: second.id })).toMatchObject({
    status: "succeeded",
    attempts: 1,
  });

  s.clock.value = t0 + 65_000;
  await s.social.tick();
  expect(browserSend).toHaveBeenCalledTimes(3);
  expect(await s.call<SocialJob>("jobs.status", { id: third.id })).toMatchObject({
    status: "succeeded",
    attempts: 1,
  });
  expect(await s.social.audience.getSetting(`rate:${account.id}`)).toBe(String(t0 + 95_000));
  expect(await s.social.audience.getSetting(`browser-send:last:${account.id}`)).toBe(
    String(t0 + 65_000),
  );
});

it("sends cleanly at next UTC midnight after hitting the browser daily cap through SocialService", async () => {
  const { s, account, browserSend, schedulePost } = await browserDispatchFixture({ dailyLimit: 1 });
  const t0 = s.clock.value;
  const nextUtcMidnight = Date.UTC(2026, 9, 11, 0, 0, 0);
  const first = await schedulePost("Daily cap post 1.", t0);
  const second = await schedulePost("Daily cap post 2.", t0 + 60_000);

  await s.social.tick();
  expect(await s.call<SocialJob>("jobs.status", { id: first.id })).toMatchObject({
    status: "succeeded",
    attempts: 1,
  });

  s.clock.value = t0 + 60_000;
  await s.social.tick();
  expect(await s.call<SocialJob>("jobs.status", { id: second.id })).toMatchObject({
    status: "queued",
    scheduledAt: nextUtcMidnight,
    attempts: 1,
  });
  expect(await s.social.audience.getSetting(`rate:${account.id}`)).toBe(String(nextUtcMidnight));

  s.clock.value = nextUtcMidnight;
  await s.social.tick();
  expect(browserSend).toHaveBeenCalledTimes(3);
  expect(await s.call<SocialJob>("jobs.status", { id: second.id })).toMatchObject({
    status: "succeeded",
    attempts: 2,
  });
});
