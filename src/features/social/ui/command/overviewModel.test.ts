import { describe, expect, it } from "vitest";
import type { Capability, SocialAccount, SocialCampaign, SocialJob } from "../../model/social";
import {
  groupNextPosts,
  overviewAccountModeText,
  sortOverviewAccounts,
  unhealthyAccountCount,
} from "./overviewModel";

const account = (id: string, patch: Partial<SocialAccount> = {}): SocialAccount => ({
  id,
  platform: "x",
  platformId: `pid-${id}`,
  name: `Account ${id}`,
  accountType: "member",
  scopes: [],
  accessApproved: true,
  connected: true,
  paused: false,
  executorId: "exec-1",
  grants: {},
  createdAt: 1,
  ...patch,
});

const job = (id: string, patch: Partial<SocialJob> = {}): SocialJob => ({
  id,
  operationId: `op-${id}`,
  dedupeKey: `dk-${id}`,
  accountId: "a1",
  projectIds: ["p1"],
  provider: "x",
  campaignId: "c1",
  kind: "publish",
  payload: { text: "Launch day post", media: [] },
  status: "queued",
  scheduledAt: 1000,
  attempts: 0,
  createdAt: 1,
  actorId: "owner",
  ...patch,
});

const campaign = (id: string, patch: Partial<SocialCampaign> = {}): SocialCampaign => ({
  id,
  name: `Campaign ${id}`,
  projectIds: ["p1"],
  variants: [],
  revision: 1,
  paused: false,
  createdAt: 1,
  ...patch,
});

describe("Control Room overview model", () => {
  it("labels API, Browser, and Token connection modes", () => {
    expect(overviewAccountModeText(account("a1"))).toBe("API");
    expect(overviewAccountModeText(account("a2", { connection: "oauth" }))).toBe("API");
    expect(overviewAccountModeText(account("a3", { connection: "browser" }))).toBe("Browser");
    expect(overviewAccountModeText(account("a4", { connection: "token" }))).toBe("Token");
  });

  it("sorts problems first: expired error, warnings, paused, then healthy connected", () => {
    const now = 5_000;
    const rows = sortOverviewAccounts({
      accounts: [
        account("healthy", { name: "Healthy X" }),
        account("paused", { name: "Paused X", paused: true }),
        account("disconnected", {
          name: "Disconnected IG",
          platform: "instagram",
          connected: false,
        }),
        account("human", { name: "Browser LI", platform: "linkedin", connection: "browser" }),
        account("expired", { name: "Expired YT", platform: "youtube", expiresAt: 1_000 }),
      ],
      capabilities: {
        healthy: [
          {
            operation: "publish",
            status: "available",
            reason: "",
            reasonCode: "",
            scopes: [],
            source: "",
          },
        ] as Capability[],
      },
      needsHumanAccountIds: new Set(["human"]),
      now,
    });
    expect(rows.map((row) => row.account.id)).toEqual([
      "expired",
      "disconnected",
      "human",
      "paused",
      "healthy",
    ]);
    expect(rows.map((row) => row.needsReconnect)).toEqual([true, true, true, false, false]);
    expect(unhealthyAccountCount(rows)).toBe(3);
  });

  it("groups multi-platform publish jobs by campaignId and scheduledAt, soonest first", () => {
    const accounts = [
      account("a-x", { platform: "x" }),
      account("a-ig", { platform: "instagram" }),
      account("a-li", { platform: "linkedin" }),
    ];
    const campaigns = [
      campaign("c1", {
        name: "Spring Launch",
        variants: [
          {
            accountId: "a-x",
            text: "Spring launch is live!",
            media: [{ kind: "image", url: "https://cdn.example.com/hero.png" }],
            scheduledAt: 2000,
            factIds: [],
          },
        ],
      }),
      campaign("c2", {
        name: "Unsafe image fallback",
        variants: [
          {
            accountId: "a-li",
            text: "",
            media: [{ kind: "image", url: "javascript:alert(1)" }],
            scheduledAt: 1000,
            factIds: [],
          },
        ],
      }),
    ];
    const jobs = [
      job("j1", {
        campaignId: "c1",
        accountId: "a-x",
        scheduledAt: 2000,
        payload: { text: "Spring launch is live!", media: [] },
      }),
      job("j2", {
        campaignId: "c1",
        accountId: "a-ig",
        scheduledAt: 2000,
        status: "review",
        reviewReason: "needs_human",
        payload: { text: "Spring launch IG", media: [] },
      }),
      job("j3", {
        campaignId: "c2",
        accountId: "a-li",
        scheduledAt: 1000,
        payload: { text: "", media: [] },
      }),
      job("j4", { campaignId: "c1", accountId: "a-x", scheduledAt: 500, status: "succeeded" }),
      job("j5", { campaignId: "c1", accountId: "a-x", scheduledAt: 600, status: "cancelled" }),
      job("j6", { campaignId: "c1", accountId: "a-x", scheduledAt: 700, kind: "reply" }),
    ];

    const posts = groupNextPosts({ jobs, campaigns, accounts });
    expect(posts).toHaveLength(2);
    expect(posts[0]).toMatchObject({
      campaignId: "c2",
      scheduledAt: 1000,
      caption: "Unsafe image fallback",
      platforms: ["linkedin"],
      state: "queued",
    });
    expect(posts[0]?.thumbnailUrl).toBeUndefined();
    expect(posts[1]).toMatchObject({
      campaignId: "c1",
      scheduledAt: 2000,
      caption: "Spring launch is live!",
      thumbnailUrl: "https://cdn.example.com/hero.png",
      platforms: ["x", "instagram"],
      state: "needs_human",
    });
  });
});
