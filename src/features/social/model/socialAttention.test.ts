import { describe, expect, it } from "vitest";
import type { SocialAccount, SocialDraft, SocialJob, SocialThread } from "./social";
import {
  buildNeedsYou,
  canApproveReplyDraft,
  isPendingReplyDraft,
  knownJobErrorReason,
  recoverableReply,
} from "./socialAttention";

const account = (id: string, patch: Partial<SocialAccount> = {}): SocialAccount => ({
  id,
  platform: "x",
  platformId: "1",
  name: `Account ${id}`,
  accountType: "member",
  scopes: [],
  accessApproved: true,
  connected: true,
  paused: false,
  executorId: "host",
  grants: { project: ["read", "draft"] },
  createdAt: 1,
  ...patch,
});
const job = (
  id: string,
  status: SocialJob["status"],
  patch: Partial<SocialJob> = {},
): SocialJob => ({
  id,
  operationId: id,
  dedupeKey: id,
  accountId: "a",
  projectIds: ["project"],
  provider: "owner",
  kind: "publish",
  payload: { text: `Post ${id}`, media: [] },
  status,
  scheduledAt: 2_000_000,
  attempts: 1,
  createdAt: 1,
  actorId: "owner",
  ...patch,
});
const draft = (id: string, patch: Partial<SocialDraft> = {}): SocialDraft => ({
  id,
  accountId: "a",
  projectId: "project",
  kind: "reply",
  contactId: "c",
  text: "Hi",
  factIds: [],
  createdAt: 1,
  ...patch,
});

describe("buildNeedsYou", () => {
  const checkAccount = ({ account: acc }: { account: SocialAccount }) =>
    !acc.connected
      ? { needsYou: false, status: "warn" as const, text: "Not connected" }
      : acc.expiresAt !== undefined && acc.expiresAt < 10_000
        ? { needsYou: true, status: "error" as const, text: "Connection needed" }
        : { needsYou: false, status: "ok" as const, text: "Connected" };

  it("requires a successful send on the other channel of the exact comment to recover after an outbound event", () => {
    const answer = draft("private", {
      threadId: "t",
      inboundEventId: "in",
      approvedAt: 2,
      instagramPrivateReply: true,
    });
    const thread: SocialThread = {
      id: "t",
      accountId: "a",
      projectId: "project",
      contactId: "c",
      platformThreadId: "comment",
      kind: "comment",
      lastInboundAt: 1,
      events: [{ id: "op", direction: "outbound", platformId: "post", text: "Hi", at: 3 }],
    };
    const sent = job("op", "succeeded", { kind: "reply", dedupeKey: "reply:t:in" });
    expect(recoverableReply(answer, thread, [], [sent])).toBe(true);
    for (const mismatch of [
      { operationId: "different" },
      { accountId: "other" },
      { dedupeKey: "reply:t:old" },
      { dedupeKey: "instagram-private:t:in" },
      { status: "review" as const },
    ]) {
      expect(recoverableReply(answer, thread, [], [{ ...sent, ...mismatch }])).toBe(false);
    }
    expect(
      recoverableReply(
        answer,
        thread,
        [],
        [sent, job("uncertain", "review", { dedupeKey: "instagram-private:t:in" })],
      ),
    ).toBe(false);
  });

  it("never infers a held draft from identical text", () => {
    const result = buildNeedsYou({
      accounts: [account("a")],
      capabilities: {},
      needsHuman: [],
      needsHumanKnown: true,
      accountRequests: [],
      checkAccount,
      jobs: [
        job("lost", "review", {
          accountId: "a",
          kind: "reply",
          reviewReason: "awaiting_approval",
          payload: { text: "Hi", media: [] },
        }),
      ],
      drafts: ["one", "two"].map((id) => draft(id, { threadId: id, factIds: ["fact"] })),
    });
    expect(result.items.find((item) => item.kind === "held_job")).not.toHaveProperty("draft");
    expect(result.items.filter((item) => item.kind === "reply_draft")).toHaveLength(2);
  });

  it("collects browser checks, failed/uncertain sends, held posts, reply drafts, requests and expired accounts in urgency order", () => {
    const result = buildNeedsYou({
      accounts: [
        account("a", { name: "Studio X", expiresAt: 5 }),
        account("b", { name: "Browser IG", platform: "instagram" }),
      ],
      capabilities: {},
      jobs: [
        job("j-fail", "failed", {
          accountId: "a",
          error: "Platform rejected the request. Check content and account access.",
        }),
        job("j-uncertain", "review", { accountId: "a", reviewReason: "retry_exhausted" }),
        job("j-held", "review", {
          accountId: "a",
          campaignId: "c1",
          reviewReason: "awaiting_approval",
        }),
        job("j-held-reply", "review", {
          accountId: "a",
          kind: "reply",
          draftId: "d-held",
          reviewReason: "awaiting_approval",
        }),
        job("j-ok", "succeeded", { accountId: "a" }),
      ],
      drafts: [
        draft("d-held", {
          accountId: "a",
          threadId: "t1",
          factIds: ["f1"],
          text: "Covered by held job",
        }),
        draft("d-open", {
          accountId: "a",
          threadId: "t2",
          factIds: ["f1"],
          text: "Here is our pricing page.",
        }),
        draft("d-done", { accountId: "a", threadId: "t3", factIds: ["f1"], approvedAt: 100 }),
      ],
      needsHuman: [
        {
          id: "nh-1",
          accountId: "b",
          platform: "instagram",
          reason: "challenge",
          at: 500,
        },
      ],
      needsHumanKnown: true,
      accountRequests: [
        {
          id: "req-1",
          projectId: "p1",
          platform: "linkedin",
          accountType: "organization",
          reason: "Need a company page",
          requestedBy: { provider: "codex", actorId: "s1" },
          status: "pending",
          createdAt: 400,
          updatedAt: 400,
        },
        {
          id: "req-2",
          projectId: "p1",
          platform: "x",
          accountType: "member",
          reason: "Already done",
          requestedBy: { provider: "codex", actorId: "s1" },
          status: "approved",
          createdAt: 300,
          updatedAt: 300,
        },
      ],
      platformRequests: [
        {
          id: "pr-1",
          accountId: "a",
          platform: "facebook",
          source: "facebook",
          summary: "Update page bio",
          at: 450,
        },
      ],
      checkAccount,
      now: 10_000,
    });

    // Every item is a rendered row: 1 browser check, 1 failed, 1 uncertain, 2 held jobs,
    // 1 unapproved draft (d-held deduplicated!), 1 pending account request, 1 platform request,
    // 1 expired account (account b skipped because it already has browser_check).
    expect(result.items.map((item) => item.id)).toEqual([
      "human:nh-1",
      "failed:j-fail",
      "uncertain:j-uncertain",
      "held:j-held",
      "held:j-held-reply",
      "draft:d-open",
      "platform:facebook:a:pr-1",
      "request:req-1",
      "account:a",
    ]);
    const heldReply = result.items.find((item) => item.id === "held:j-held-reply");
    expect(heldReply?.kind === "held_job" && heldReply.draft?.id).toBe("d-held");
    const failedSend = result.items.find((item) => item.id === "failed:j-fail");
    expect(failedSend?.kind === "failed_send" && failedSend.reason).toBe(
      "The platform rejected the send. Check the content and account access.",
    );
  });

  it("translates known Host job errors and keeps unknown raw provider text off the row", () => {
    expect(knownJobErrorReason("Platform rate limit reached.")).toBe(
      "Platform rate limit reached. Try again later.",
    );
    expect(knownJobErrorReason("Rate limited")).toBeUndefined();
    expect(knownJobErrorReason('HTTP 429 {"code":"rate_limit"}')).toBeUndefined();
    const result = buildNeedsYou({
      accounts: [account("a")],
      capabilities: {},
      jobs: [job("j-raw", "failed", { error: 'HTTP 429 {"code":"rate_limit"}' })],
      drafts: [],
      needsHuman: [],
      needsHumanKnown: true,
      accountRequests: [],
      checkAccount,
      now: 10_000,
    });
    const failed = result.items[0];
    expect(failed?.kind === "failed_send" && failed.reason).toBe("The send failed.");
  });

  it("matches Inbox eligibility for ready, already sent, dismissed, and review-gated reply drafts", () => {
    const readyDraft = draft("d-ready", {
      accountId: "a",
      threadId: "t1",
      inboundEventId: "ev-1",
      text: "Annual billing saves 20%.",
    });
    const sentDraft = draft("d-sent", {
      accountId: "a",
      threadId: "t2",
      inboundEventId: "ev-2",
      text: "Already sent via job.",
    });
    const dismissedDraft = draft("d-dismissed", {
      accountId: "a",
      threadId: "t3",
      inboundEventId: "ev-3",
      text: "Dismissed by owner.",
    });
    const needsEditDraft = draft("d-review", {
      accountId: "a",
      threadId: "t4",
      inboundEventId: "ev-4",
      reviewReason: "Verify price before sending.",
      text: "Check this draft.",
    });
    const opts = {
      projectId: "project",
      dismissed: new Set(["d-dismissed"]),
      jobs: [job("j-sent", "succeeded", { draftId: "d-sent", kind: "reply" })],
    };

    expect(isPendingReplyDraft(readyDraft, opts)).toBe(true);
    expect(canApproveReplyDraft(readyDraft, opts)).toBe(true);
    expect(isPendingReplyDraft(sentDraft, opts)).toBe(false);
    expect(isPendingReplyDraft(dismissedDraft, opts)).toBe(false);
    // A draft with reviewReason still surfaces in Needs you / Inbox, but cannot be approved directly.
    expect(isPendingReplyDraft(needsEditDraft, opts)).toBe(true);
    expect(canApproveReplyDraft(needsEditDraft, opts)).toBe(false);
  });
});
