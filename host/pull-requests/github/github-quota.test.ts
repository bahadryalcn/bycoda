import { describe, expect, it } from "vitest";
import { GithubQuota, rateLimitRetryAt, rateLimitStop } from "./github-quota";

const NOW = Date.UTC(2026, 11, 9, 12);
const RESET_S = NOW / 1_000 + 600;

const headers = (values: Record<string, string>) => new Headers(values);
const quotaHeaders = (remaining: number, limit = 5_000, resource = "core") =>
  headers({
    "x-ratelimit-resource": resource,
    "x-ratelimit-remaining": String(remaining),
    "x-ratelimit-limit": String(limit),
    "x-ratelimit-reset": String(RESET_S),
  });

describe("rate limit detection", () => {
  it("treats 429 as a limit and honours Retry-After", () => {
    expect(rateLimitStop(429, headers({ "retry-after": "60" }), "", NOW)).toEqual({
      until: NOW + 60_000,
    });
  });

  it("treats a 403 with nothing remaining as a limit until the reset", () => {
    expect(rateLimitStop(403, quotaHeaders(0), "{}", NOW)).toEqual({ until: RESET_S * 1_000 });
  });

  it("treats a 403 naming a secondary limit as a limit with an unknown end", () => {
    const body =
      '{"message":"You have exceeded a secondary rate limit. Please wait a few minutes."}';
    expect(rateLimitStop(403, quotaHeaders(4_000), body, NOW)).toEqual({});
  });

  it("treats a GraphQL RATE_LIMITED error as a limit", () => {
    expect(
      rateLimitStop(200, headers({}), '{"errors":[{"type":"RATE_LIMITED","message":"x"}]}', NOW),
    ).toEqual({});
  });

  it("does not treat an ordinary 403 or a title mentioning rate limits as a limit", () => {
    expect(
      rateLimitStop(
        403,
        quotaHeaders(4_000),
        '{"message":"Resource not accessible by integration"}',
        NOW,
      ),
    ).toBeNull();
    expect(
      rateLimitStop(200, headers({}), '{"data":{"title":"Fix rate limit handling"}}', NOW),
    ).toBeNull();
    expect(rateLimitStop(404, quotaHeaders(0), "", NOW)).toBeNull();
  });
});

describe("GithubQuota", () => {
  it("stops background reads below 10 % and interactive ones at zero", () => {
    let now = NOW;
    const quota = new GithubQuota(() => now);
    quota.observe(quotaHeaders(500));
    quota.admit("core", "background");
    expect(() => quota.admit("core", "background")).toThrow(/^PULL_REQUEST_RATE_LIMITED:/);
    quota.admit("core", "interactive");
    quota.observe(quotaHeaders(1));
    quota.admit("core", "interactive");
    expect(() => quota.admit("core", "interactive")).toThrow(/^PULL_REQUEST_RATE_LIMITED:/);
    // Another resource has its own budget.
    quota.admit("graphql", "background");
    now = RESET_S * 1_000;
    quota.admit("core", "background");
  });

  it("names the reset time in the error", () => {
    const quota = new GithubQuota(() => NOW);
    quota.observe(quotaHeaders(0));
    let message = "";
    try {
      quota.admit("core", "interactive");
    } catch (error) {
      message = (error as Error).message;
    }
    expect(rateLimitRetryAt(message)).toBe(RESET_S * 1_000);
  });

  it("pauses for a stated time, then doubles an unknown wait from 30 s up to 15 min", () => {
    let now = NOW;
    const quota = new GithubQuota(() => now);
    expect(quota.pause(NOW + 5_000)).toBe(NOW + 5_000);
    expect(() => quota.admit("core", "interactive")).toThrow(/RATE_LIMITED/);
    now = NOW + 5_000;
    quota.admit("core", "interactive");
    const waits: number[] = [];
    for (let i = 0; i < 7; i += 1) {
      const until = quota.pause();
      waits.push(until - now);
      now = until;
    }
    expect(waits).toEqual([30_000, 60_000, 120_000, 240_000, 480_000, 900_000, 900_000]);
    quota.succeeded();
    expect(quota.pause() - now).toBe(30_000);
  });

  it("caps a malformed stated wait and reports the pause in its snapshot", () => {
    const quota = new GithubQuota(() => NOW);
    quota.observe(quotaHeaders(4_200, 5_000, "graphql"));
    const until = quota.pause(NOW + 7 * 24 * 60 * 60_000);
    expect(until).toBe(NOW + 2 * 60 * 60_000);
    expect(quota.snapshot()).toEqual({
      resources: [
        { resource: "graphql", remaining: 4_200, limit: 5_000, resetAt: RESET_S * 1_000 },
      ],
      pausedUntil: until,
    });
  });

  it("ignores responses without complete rate limit headers", () => {
    const quota = new GithubQuota(() => NOW);
    quota.observe(headers({ "x-ratelimit-remaining": "0" }));
    expect(quota.snapshot()).toEqual({ resources: [] });
  });
});
