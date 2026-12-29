import { describe, expect, it } from "vitest";
import type { AiAction } from "../../model/autonomy";
import type { SocialAccount, SocialCampaign, SocialJob } from "../../model/social";
import {
  accountAttentionActionLabel,
  activitySummary,
  activityTitle,
  groupNextPosts,
  parseOverviewTarget,
  startOfLocalDay,
} from "./overviewModel";

const account = (id: string, patch: Partial<SocialAccount> = {}): SocialAccount => ({
  id,
  platform: "x",
  platformId: id,
  name: `Account ${id}`,
  accountType: "member",
  scopes: [],
  accessApproved: true,
  connected: true,
  paused: false,
  executorId: "exec",
  grants: {},
  createdAt: 1,
  ...patch,
});

const job = (id: string, patch: Partial<SocialJob> = {}): SocialJob => ({
  id,
  operationId: id,
  dedupeKey: id,
  accountId: "a1",
  projectIds: [],
  provider: "x",
  campaignId: "c1",
  kind: "publish",
  payload: { text: "Hello", media: [] },
  status: "queued",
  scheduledAt: 2_000,
  attempts: 0,
  createdAt: 1,
  actorId: "owner",
  ...patch,
});

const campaign = (id: string, patch: Partial<SocialCampaign> = {}): SocialCampaign => ({
  id,
  name: `Campaign ${id}`,
  projectIds: [],
  variants: [],
  revision: 1,
  paused: false,
  createdAt: 1,
  ...patch,
});

describe("overviewModel", () => {
  it("groups multi-account posts by campaign and scheduled time, sorted soonest first", () => {
    const posts = groupNextPosts({
      accounts: [account("a1", { platform: "x" }), account("a2", { platform: "linkedin" })],
      campaigns: [campaign("c1"), campaign("c2")],
      jobs: [
        job("j3", { campaignId: "c2", scheduledAt: 5_000, payload: { text: "Later", media: [] } }),
        job("j1", { campaignId: "c1", accountId: "a1", scheduledAt: 2_000 }),
        job("j2", { campaignId: "c1", accountId: "a2", scheduledAt: 2_000, status: "failed" }),
        job("j4", { campaignId: "c1", status: "cancelled" }),
      ],
    });
    expect(posts).toHaveLength(2);
    expect(posts[0]).toMatchObject({
      campaignId: "c1",
      platforms: ["x", "linkedin"],
      state: "failed",
    });
    expect(posts[1]?.caption).toBe("Later");
  });

  it("computes local start of day", () => {
    const sample = new Date(2026, 11, 28, 15, 42, 10, 500).getTime();
    const start = new Date(startOfLocalDay(sample));
    expect([
      start.getHours(),
      start.getMinutes(),
      start.getSeconds(),
      start.getMilliseconds(),
    ]).toEqual([0, 0, 0, 0]);
  });

  it("picks action verbs for accounts needing attention", () => {
    expect(
      accountAttentionActionLabel(account("a1"), { status: "error", text: "Connection needed" }),
    ).toBe("Sign in");
    expect(
      accountAttentionActionLabel(account("a1", { paused: true }), {
        status: "ok",
        text: "Connected",
      }),
    ).toBe("Resume");
    expect(
      accountAttentionActionLabel(account("a1"), { status: "warn", text: "Permission needed" }),
    ).toBe("Open");
  });

  it("maps activity titles and summaries without leaking raw action IDs", () => {
    const raw: AiAction = {
      id: "act-1",
      at: 1,
      actor: "ai",
      action: "replies.send",
      summary: "replies.send · acc-1",
      status: "done",
    };
    expect(activityTitle(raw)).toBe("Sent a reply");
    expect(activitySummary(raw)).toBe("Sent a reply");
  });

  it("parses overview navigation targets", () => {
    expect(parseOverviewTarget({ view: "activity", jobId: "j1" })).toEqual({
      view: "activity",
      jobId: "j1",
    });
    expect(parseOverviewTarget({ view: "other" })).toEqual({});
  });
});
