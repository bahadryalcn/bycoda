import { afterEach, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HostStore, sessionLastActivity, summary } from "./store";
import type { HostSession } from "../src/features/connections/model/protocol";
import type { Block } from "../src/features/sessions/model/session";

const host = (blocks: Partial<Block>[], over: Partial<HostSession> = {}): HostSession =>
  ({
    projectId: "p",
    revision: 1,
    status: "idle",
    updatedAt: 10_000,
    session: { id: "s", cwd: "/w", harness: "claude", model: "", title: "t", blocks },
    ...over,
  }) as unknown as HostSession;

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()?.();
});

async function openStore() {
  const dir = mkdtempSync(join(tmpdir(), "bycoda-last-activity-"));
  const store = new HostStore(join(dir, "host.db"));
  cleanups.push(async () => {
    await store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  await store.ready;
  return store;
}

it("dates a finished conversation by its last turn's end, not a later metadata save", () => {
  const value = host([
    { id: "u1", role: "user", text: "a", startedAt: 1_000, durationMs: 500 },
    { id: "a1", role: "assistant", text: "b" },
    { id: "u2", role: "user", text: "c", startedAt: 3_000, durationMs: 2_000 },
    ...Array.from({ length: 40 }, (_, index) => ({ id: `t${index}`, role: "tool" as const })),
    { id: "d", role: "user", text: "unsent", startedAt: 9_000, draft: true },
  ]);
  expect(sessionLastActivity(value)).toBe(5_000);
  expect(summary(value).lastActivityAt).toBe(5_000);
});

it("keeps a running turn anchored to turn start instead of streaming updatedAt or runActivity", () => {
  const timed = [{ id: "u", role: "user" as const, text: "a", startedAt: 1_000 }];
  expect(
    sessionLastActivity(
      host(timed, {
        status: "running",
        updatedAt: 10_000,
        runActivity: { runId: "r", lastActivityAt: 9_500 },
      }),
    ),
  ).toBe(1_000);
  // A persisted transition stamp (e.g. question/answer during the run) stays monotonic.
  expect(
    sessionLastActivity(
      host(timed, {
        status: "running",
        updatedAt: 10_000,
        lastActivityAt: 6_000,
        runActivity: { runId: "r", lastActivityAt: 9_500 },
      }),
    ),
  ).toBe(6_000);
  // A finished session still preserves legacy run activity and untimed history.
  expect(
    sessionLastActivity(
      host([{ ...timed[0], durationMs: 100 }], {
        runActivity: { runId: "r", lastActivityAt: 7_000 },
      }),
    ),
  ).toBe(7_000);
  expect(sessionLastActivity(host([{ id: "u", role: "user", text: "old" }]))).toBe(10_000);
  expect(sessionLastActivity(host([]))).toBe(10_000);
  // Never later than the record's own update stamp.
  expect(sessionLastActivity(host([{ ...timed[0], durationMs: 50_000 }]))).toBe(10_000);
});

it("freezes lastActivityAt during streaming and advances monotonically on state transitions", async () => {
  const store = await openStore();
  const project = await store.addProject("/tmp/proj-a", "proj-a");
  const base = (over: Partial<HostSession>): HostSession =>
    ({
      projectId: project.id,
      revision: 1,
      status: "running",
      runId: "run-1",
      updatedAt: 1_000,
      session: {
        id: "s-run",
        cwd: project.cwd,
        harness: "claude",
        model: "m",
        runtimeMode: "supervised",
        title: "Running",
        blocks: [{ id: "u1", role: "user", text: "hi", startedAt: 1_000 }],
      },
      ...over,
    }) as unknown as HostSession;

  let current = await store.save(base({}), { type: "send" });
  expect(summary(current).lastActivityAt).toBe(1_000);

  // Streaming assistant chunks and tool output must NOT move lastActivityAt.
  current = await store.save(
    {
      ...current,
      revision: current.revision + 1,
      updatedAt: 3_000,
      runActivity: { runId: "run-1", lastActivityAt: 3_000 },
      session: {
        ...current.session,
        blocks: [...current.session.blocks, { id: "a1", role: "assistant", text: "working..." }],
      },
    },
    { type: "events", events: [] },
    { deferred: true },
  );
  expect(summary(current).lastActivityAt).toBe(1_000);

  // Metadata writes (e.g. unread ack or pin) during a running turn must NOT move lastActivityAt.
  current = await store.save(
    { ...current, revision: current.revision + 1, updatedAt: 4_000, pinned: true },
    { type: "session.metadata", patch: { pinned: true } },
  );
  expect(summary(current).lastActivityAt).toBe(1_000);

  // Question / approval arrival advances lastActivityAt immediately.
  current = await store.save(
    {
      ...current,
      revision: current.revision + 1,
      updatedAt: 5_000,
      session: {
        ...current.session,
        pendingQuestion: {
          requestId: 1,
          questions: [
            { id: "q", prompt: "Proceed?", options: [], multiSelect: false, allowCustom: false },
          ],
        },
      },
    },
    { type: "events", events: [] },
  );
  expect(summary(current).lastActivityAt).toBe(5_000);

  // Answering the question resumes running without dropping back to startedAt (monotonic).
  current = await store.save(
    {
      ...current,
      revision: current.revision + 1,
      updatedAt: 6_000,
      session: { ...current.session, pendingQuestion: undefined },
    },
    { type: "question.answer" },
  );
  expect(summary(current).lastActivityAt).toBe(6_000);

  // Subsequent streaming keeps the answer timestamp frozen.
  current = await store.save(
    {
      ...current,
      revision: current.revision + 1,
      updatedAt: 7_500,
      runActivity: { runId: "run-1", lastActivityAt: 7_500 },
      session: {
        ...current.session,
        blocks: current.session.blocks.map((block) =>
          block.id === "a1" ? { ...block, text: "working... more" } : block,
        ),
      },
    },
    { type: "events", events: [] },
    { deferred: true },
  );
  expect(summary(current).lastActivityAt).toBe(6_000);

  // Delivered steer (continuation user block without startedAt) advances lastActivityAt.
  current = await store.save(
    {
      ...current,
      revision: current.revision + 1,
      updatedAt: 8_000,
      session: {
        ...current.session,
        blocks: [
          ...current.session.blocks,
          { id: "u2", role: "user", text: "also check tests", continuationOf: "u1" },
        ],
      },
    },
    { type: "followUp.delivery", blockId: "u2", outcome: "delivered" },
  );
  expect(summary(current).lastActivityAt).toBe(8_000);

  // Streaming after steer stays frozen at 8_000.
  current = await store.save(
    {
      ...current,
      revision: current.revision + 1,
      updatedAt: 9_000,
      runActivity: { runId: "run-1", lastActivityAt: 9_000 },
      session: {
        ...current.session,
        blocks: [...current.session.blocks, { id: "a2", role: "assistant", text: "checking" }],
      },
    },
    { type: "events", events: [] },
    { deferred: true },
  );
  expect(summary(current).lastActivityAt).toBe(8_000);

  // Turn completion (done / failed) advances to completion time.
  current = await store.save(
    {
      ...current,
      revision: current.revision + 1,
      status: "idle",
      updatedAt: 10_000,
      session: {
        ...current.session,
        blocks: current.session.blocks.map((block) =>
          block.id === "u1" ? { ...block, durationMs: 9_000 } : block,
        ),
      },
    },
    { type: "done" },
  );
  expect(summary(current).lastActivityAt).toBe(10_000);

  // Metadata write after completion keeps 10_000.
  current = await store.save(
    { ...current, revision: current.revision + 1, updatedAt: 20_000, archived: true },
    { type: "session.metadata", patch: { archived: true } },
  );
  expect(summary(current).lastActivityAt).toBe(10_000);
});
