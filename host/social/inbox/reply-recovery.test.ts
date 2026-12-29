import { afterEach, expect, it, vi } from "vitest";
import type {
  SocialDraft,
  SocialJob,
  SocialWorkspaceResponse,
} from "../../../src/features/social/model/social";
import { fixture, runCleanups } from "../social-test-support";

afterEach(runCleanups);

async function setup() {
  const s = await fixture();
  const account = await s.account();
  const thread = await s.thread(account);
  const approve = async (text: string) => {
    const reviewedDraft = await s.call<SocialDraft>("replies.draft", { threadId: thread.id, text });
    return s.call<SocialDraft>("drafts.approve", { id: reviewedDraft.id, reviewedDraft });
  };
  const send = (draft: SocialDraft, retry = false) =>
    s.call<SocialJob & { conflict: boolean }>("replies.send", {
      id: draft.id,
      ...(retry ? { retryApprovedAt: draft.approvedAt } : {}),
    });
  const lookup = (draftId: string) => s.call<{ jobs: SocialJob[] }>("jobs.forDraft", { draftId });
  return { s, approve, send, lookup, account };
}

it("uses destination and draft indexes for both job tables", async () => {
  const { s, approve, lookup } = await setup();
  const draft = await approve("Ready");
  const statements = vi.spyOn(s.store.db, "prepare");
  await lookup(draft.id);
  const sql = statements.mock.calls.find(([sql]) => sql.includes("WITH matching_drafts"))?.[0];
  statements.mockRestore();
  expect(sql).toBeDefined();
  const plan = await s.store.db.prepare("EXPLAIN QUERY PLAN " + sql).all(...Array(8).fill(""));
  const detail = plan.map((row) => String(row.detail)).join("\n");
  expect(detail).toContain("social_drafts_destination");
  expect(detail).toContain("social_jobs_draft_status");
  expect(detail).toContain("social_jobs_cold_draft_status");
  expect(detail).not.toMatch(/SCAN social_jobs/);
});

it("loads approved drafts and breaks related job ties across archive and active rows after restart", async () => {
  const { s, approve, send, lookup } = await setup();
  const draft = await approve("Ready");
  const snapshot = async (projectId?: string) =>
    (
      await s.call<SocialWorkspaceResponse>("workspace.snapshot", {
        section: "inbox",
        ...(projectId ? { projectId, filters: { drafts: { kind: "reply" } } } : {}),
      })
    ).snapshot!;
  expect((await snapshot()).drafts).toContainEqual(draft);
  await s.restart();
  expect((await snapshot(s.a.id)).drafts).toContainEqual(draft);
  expect((await snapshot(s.b.id)).drafts).toEqual([]);
  expect(await lookup(draft.id)).toEqual({ jobs: [], currentDraft: true });
  const job = await send(draft, true);
  for (const id of ["zz-archived", "aa-archived"]) {
    const archived = { ...job, id, status: "succeeded", dedupeKey: id };
    await s.store.db
      .prepare("INSERT INTO social_jobs_cold VALUES (?,?,?,?,?,?)")
      .run(id, id, job.accountId, archived.status, job.scheduledAt, JSON.stringify(archived));
  }
  for (const scope of [undefined, s.a.id]) {
    expect((await snapshot(scope)).related?.jobs?.map((row) => row.id)).toEqual(["zz-archived"]);
  }
  expect((await lookup(draft.id)).jobs.map((row) => row.id)).toEqual([
    "zz-archived",
    ...[job.id, "aa-archived"].sort().reverse(),
  ]);
  expect(
    (await s.call<SocialWorkspaceResponse>("workspace.snapshot", { section: "audience" })).snapshot,
  ).toBeDefined();
});

it.each([true, false])(
  "blocks stale sends after cancellation for the same draft or a competing draft (same %s)",
  async (same) => {
    const { s, approve, send, lookup } = await setup();
    const original = await approve("Original");
    expect(await lookup(original.id)).toEqual({ jobs: [], currentDraft: true });
    const competing = same ? original : await approve("Competing");
    const job = await send(competing);
    await expect(send(original, true)).rejects.toThrow(/changed|exists/i);
    await s.call("jobs.cancel", { id: job.id });
    await s.restart();
    await expect(send(original, true)).rejects.toThrow(/approv|changed/i);
    await expect(send(original)).rejects.toThrow(/approv/i);
    expect((await lookup(original.id)).jobs).toMatchObject([{ id: job.id, status: "cancelled" }]);
    const fresh = await s.call<SocialDraft>("drafts.approve", {
      id: original.id,
      reviewedDraft: original,
    });
    await expect(send(original, true)).rejects.toThrow(/approv|changed/i);
    const replacement = await send(fresh);
    expect(replacement.id).not.toBe(job.id);
    if (!same) expect(await send(competing)).toMatchObject({ id: replacement.id, conflict: true });
    expect((await lookup(original.id)).jobs.map((row) => row.id).sort()).toEqual(
      [job.id, replacement.id].sort(),
    );
    await s.enable();
    await s.social.tick();
    expect(s.send).toHaveBeenCalledTimes(1);
  },
);

it("identifies the winning draft without persisting a caller's conflict on the job", async () => {
  const { s, approve, send, lookup, account } = await setup();
  const first = await approve("First"),
    second = await approve("Second");
  const job = await send(first);
  expect(job).toMatchObject({ draftId: first.id, accountId: account.id, conflict: false });
  expect(await send(second)).toMatchObject({ id: job.id, draftId: first.id, conflict: true });
  expect(await send(first)).toMatchObject({ id: job.id, conflict: false });
  expect((await lookup(second.id)).jobs).toMatchObject([{ id: job.id }]);
  expect(await s.call("jobs.status", { id: job.id })).not.toHaveProperty("conflict");
  await expect(
    s.call("jobs.forDraft", { draftId: first.id }, (await s.session()).principal),
  ).rejects.toThrow();
});

it("checks an archived cancellation and accepts only a newly approved replacement", async () => {
  const { s, approve, send, lookup } = await setup();
  const original = await approve("First");
  const job = await send(original);
  await s.call("jobs.cancel", { id: job.id });
  await s.store.transaction(async () => {
    await s.store.db
      .prepare("INSERT INTO social_jobs_cold SELECT * FROM social_jobs WHERE id=?")
      .run(job.id);
    await s.store.db.prepare("DELETE FROM social_jobs WHERE id=?").run(job.id);
  });
  expect((await lookup(original.id)).jobs).toMatchObject([{ id: job.id, status: "cancelled" }]);
  await expect(send(original, true)).rejects.toThrow(/approv/i);
  await expect(send(original)).rejects.toThrow(/approv/i);
  const next = await approve("Replacement");
  expect((await send(next, true)).draftId).toBe(next.id);
});

it("offers recovery only for the exact approved cancellation set, never after a later cancellation", async () => {
  const { s, approve, send } = await setup();
  const original = await approve("First");
  const previous = await send(original);
  await s.call("jobs.cancel", { id: previous.id });
  const replacement = await approve("Replacement");
  const candidates = async () =>
    (
      await s.call<SocialWorkspaceResponse>("workspace.snapshot", {
        section: "inbox",
        projectId: s.a.id,
      })
    ).snapshot!.related?.replyReplacements ?? [];
  await s.restart();
  expect(await candidates()).toEqual([
    { id: replacement.id, approvedAt: replacement.approvedAt, cancellations: [previous.id] },
  ]);
  const second = await send(replacement, true);
  await s.call("jobs.cancel", { id: second.id });
  await s.restart();
  expect(await candidates()).toEqual([]);
  await expect(send(replacement, true)).rejects.toThrow(/cancel|approve/i);
  await s.enable();
  await s.social.tick();
  expect(s.send).not.toHaveBeenCalled();
});

it("checks the exact cancellation list again under the approval lock", async () => {
  const { s, approve, send, lookup } = await setup();
  const first = await approve("First");
  const replacement = await s.call<SocialDraft>("replies.draft", {
    threadId: first.threadId,
    text: "Replacement",
  });
  expect((await lookup(replacement.id)).jobs).toEqual([]);
  const late = await send(first);
  await s.call("jobs.cancel", { id: late.id });
  await expect(
    s.call("drafts.approve", {
      id: replacement.id,
      reviewedDraft: replacement,
      reviewedCancellations: [],
    }),
  ).rejects.toThrow("history changed");
  expect(await s.call("drafts.read", { id: replacement.id })).toEqual(replacement);
});

it("never marks a cancelled dispatch with unknown delivery as replaceable", async () => {
  const { s, approve, send, lookup } = await setup();
  const first = await approve("First");
  const job = await send(first);
  await s.social.writeJob({ ...job, status: "cancelled", dispatchedAt: s.clock.value });
  const replacement = await s.call<SocialDraft>("replies.draft", {
    threadId: first.threadId,
    text: "Replacement",
  });
  expect(await lookup(replacement.id)).not.toHaveProperty("canReplaceCancelled", true);
  await expect(
    s.call("drafts.approve", {
      id: replacement.id,
      reviewedDraft: replacement,
      reviewedCancellations: [job.id],
    }),
  ).rejects.toThrow("history changed");
});

it("returns only the current choice even when tied drafts land on separate inbox pages", async () => {
  const { s, approve, lookup } = await setup();
  const first = await approve("First approval");
  const chosen = await approve("Chosen approval");
  expect(chosen.createdAt).toBe(first.createdAt);
  const page = async (offset: number) =>
    (
      await s.call<SocialWorkspaceResponse>("workspace.snapshot", {
        section: "inbox",
        projectId: s.a.id,
        limit: 1,
        offsets: { drafts: offset },
      })
    ).snapshot!;
  await s.restart();
  const pages = [await page(0), await page(1)];
  expect(pages.flatMap((row) => row.drafts.map((item) => item.id)).sort()).toEqual(
    [first.id, chosen.id].sort(),
  );
  expect(pages.flatMap((row) => row.related?.currentReplyDraftIds)).toEqual([chosen.id]);
  expect(await lookup(first.id)).toMatchObject({ currentDraft: false });
  expect(await lookup(chosen.id)).toMatchObject({ currentDraft: true });
  const latest = await s.call<SocialDraft>("replies.draft", {
    threadId: first.threadId,
    text: "New suggestion",
  });
  expect(latest.createdAt).toBe(chosen.createdAt);
  await s.restart();
  const updated = [await page(0), await page(1), await page(2)];
  expect(updated.flatMap((row) => row.related?.currentReplyDraftIds)).toEqual([latest.id]);
  expect(await lookup(chosen.id)).toMatchObject({ currentDraft: false });
});

it("rechecks the latest draft when a new draft races recovery", async () => {
  const { s, approve, send, lookup } = await setup();
  const first = await approve("First");
  expect(await lookup(first.id)).toMatchObject({ currentDraft: true });
  await s.call("replies.draft", { threadId: first.threadId, text: "Second" });
  await expect(send(first, true)).rejects.toThrow("draft changed");
  expect(s.send).not.toHaveBeenCalled();
});

it("looks up only the approved event and rejects a stale retry marker even with no job", async () => {
  const { s, approve, send, lookup, account } = await setup();
  const first = await approve("First");
  await send(first);
  await s.thread(account, "event-2", "Next");
  const next = await approve("Next answer");
  expect(await lookup(next.id)).toEqual({ jobs: [], currentDraft: true });
  await expect(send({ ...next, approvedAt: next.approvedAt! - 1 }, true)).rejects.toThrow(
    /approv|changed/i,
  );
  expect((await send(next, true)).draftId).toBe(next.id);
});
