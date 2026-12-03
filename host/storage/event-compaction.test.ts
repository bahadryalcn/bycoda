import { afterEach, describe, expect, it, vi } from "vitest";
import type { HarnessEvent } from "../../src/integrations/harness/core/types";
import { HostStore } from "../store";
import {
  compactSupersededToolUpdates,
  emptyReplaySession,
  sameReplay,
  type KeptReason,
} from "./event-compaction";
import {
  approval,
  batch,
  compactionFixture,
  context,
  delta,
  expectedLog,
  logOf,
  output,
  replay,
  started,
} from "./event-compaction.test-support";

// One marked output stands for an update whose effect the field rule cannot see: replaying it
// adds a block. Everything else applies unchanged.
vi.mock("../../src/integrations/harness/core/apply", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/integrations/harness/core/apply")>();
  return {
    ...actual,
    applyHarnessEvent: (...args: Parameters<typeof actual.applyHarnessEvent>) => {
      const [, event] = args;
      const next = actual.applyHarnessEvent(...args);
      if (event.type !== "tool.updated") return next;
      if (event.detail === "observable")
        return { ...next, blocks: [...next.blocks, { id: "x", role: "system", text: "seen" }] };
      if (event.detail === "affects-label")
        return {
          ...next,
          blocks: next.blocks.map((block) =>
            block.tool?.callId === event.callId
              ? {
                  ...block,
                  text: "Preserved title",
                  tool: { ...block.tool, title: "Preserved title" },
                }
              : block,
          ),
        };
      return next;
    },
  };
});

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanups.splice(0).reverse()) await close();
});

const other = (detail: string, patch: Record<string, unknown> = {}) =>
  output(detail, { callId: "other", ...patch });
const preview = (title: string) => ({ kind: "shell", title });

/** Payload rows by revision, starting at 1. */
const LOGS: Record<string, unknown[]> = {
  mixed: [
    batch(started(), output("a")),
    batch(output("ab")),
    batch(output("abc"), output("abcd")),
    batch(delta("thinking"), output("abcde"), approval()),
    batch(output("abcdef"), other("other"), output("abcdefg")),
    batch(output("abcdefgh")),
    { type: "settled" },
    batch(output("after boundary")),
    batch(output("done", { status: "completed" })),
  ],
  running: [batch(started(), output("a"), output("ab"), output("abc"))],
  edges: [
    // An update without readable output does not replace the one before it.
    batch(started(), output("kept"), output("")),
    batch(output("x", { fileChanges: [] }), output("y")),
  ],
};
/** What each session must still hold: only superseded updates are gone. */
const EXPECTED: Record<string, unknown[]> = {
  mixed: [
    batch(started()),
    batch(),
    batch(),
    batch(delta("thinking"), output("abcde"), approval()),
    batch(other("other")),
    batch(output("abcdefgh")),
    { type: "settled" },
    batch(),
    batch(output("done", { status: "completed" })),
  ],
  running: LOGS.running,
  edges: LOGS.edges,
};

const fixture = () => compactionFixture(LOGS, cleanups, ["running"]);
const replayAll = async (store: HostStore) =>
  Promise.all(Object.keys(LOGS).map((id) => replay(store, id)));

async function expectCompacted(store: HostStore) {
  for (const id of Object.keys(LOGS))
    expect(await logOf(store, id)).toEqual(expectedLog(EXPECTED[id]));
}

it("compares replays by block position and ignores clock readings", () => {
  const session = (ids: [string, string], since: number, continuation = ids[0]) => ({
    ...emptyReplaySession(),
    backgroundSince: since,
    blocks: [
      { id: ids[0], role: "user" as const, text: "a" },
      { id: ids[1], role: "user" as const, text: "b", continuationOf: continuation },
    ],
  });
  expect(sameReplay(session(["1", "2"], 10), session(["3", "4"], 20))).toBe(true);
  expect(sameReplay(session(["1", "2"], 10), session(["3", "4"], 20, "4"))).toBe(false);
  expect(
    sameReplay(session(["1", "2"], 10), { ...session(["3", "4"], 20), backgroundSince: undefined }),
  ).toBe(false);
});

it("reports without writing unless applied", async () => {
  const store = await fixture();
  const report = await compactSupersededToolUpdates(store);
  expect(report).toMatchObject({ applied: false, removedEvents: 7, rewrittenRows: 5 });
  expect(report.bytesRemoved).toBeGreaterThan(0);
  expect(report.toolUpdatesRemoved.count).toBe(7);
  for (const id of Object.keys(LOGS)) expect(await logOf(store, id)).toEqual(expectedLog(LOGS[id]));
});

it("removes only superseded updates, replays identically and is idempotent", async () => {
  const store = await fixture();
  const before = await replayAll(store);
  const result = await compactSupersededToolUpdates(store, { apply: true, batchRows: 1 });
  expect(result).toMatchObject({
    sessions: 2,
    compactedSessions: 1,
    removedEvents: 7,
    rewrittenRows: 5,
    skippedRunning: ["running"],
    failedCheck: [],
    failed: [],
  });
  await expectCompacted(store);
  (await replayAll(store)).forEach((after, index) =>
    expect(sameReplay(after, before[index])).toBe(true),
  );
  expect(await compactSupersededToolUpdates(store, { apply: true })).toMatchObject({
    removedEvents: 0,
    rewrittenRows: 0,
    bytesBefore: result.bytesBefore - result.bytesRemoved,
  });
});

it("keeps every event cursor resolving", async () => {
  const store = await fixture();
  await compactSupersededToolUpdates(store, { apply: true });
  const total = LOGS.mixed.length;
  for (let after = 0; after <= total; after++) {
    const page = await store.events("mixed", after);
    expect(page.snapshot).toBeUndefined();
    expect((page.events as { revision: number }[]).map((row) => row.revision)).toEqual(
      Array.from({ length: total - after }, (_, index) => after + index + 1),
    );
  }
});

it("resumes after an interruption between batches", async () => {
  const store = await fixture();
  const before = await replayAll(store);
  await expect(
    compactSupersededToolUpdates(store, {
      apply: true,
      batchRows: 1,
      afterBatch: () => {
        throw new Error("interrupted");
      },
    }),
  ).rejects.toThrow("interrupted");
  // Half done already replays the same.
  (await replayAll(store)).forEach((half, index) =>
    expect(sameReplay(half, before[index])).toBe(true),
  );
  expect(await compactSupersededToolUpdates(store, { apply: true })).toMatchObject({
    removedEvents: 6,
    rewrittenRows: 4,
  });
  await expectCompacted(store);
});

it("stops a session that starts running between batches", async () => {
  const store = await fixture();
  const result = await compactSupersededToolUpdates(store, {
    apply: true,
    batchRows: 1,
    afterBatch: async (id) => {
      await store.db.prepare("UPDATE session_state SET status='running' WHERE id=?").run(id);
    },
  });
  expect(result).toMatchObject({ rewrittenRows: 1, skippedRunning: ["mixed", "running"] });
});

it("leaves a session whose write authority is fenced untouched", async () => {
  const store = await fixture();
  await store.db
    .prepare("INSERT INTO host_authority_heads VALUES (?, 'mixed', 1, 'm', 'native-fenced')")
    .run(store.environmentId);
  const result = await compactSupersededToolUpdates(store, { apply: true });
  expect(result).toMatchObject({ skippedFenced: ["mixed"], rewrittenRows: 0 });
  expect(await logOf(store, "mixed")).toEqual(expectedLog(LOGS.mixed));
});

it("leaves a session with an unreadable log untouched without quoting it", async () => {
  const store = await fixture();
  await store.db
    .prepare("UPDATE events SET payload=? WHERE session_id='mixed' AND revision=7")
    .run("secret text");
  const result = await compactSupersededToolUpdates(store, { apply: true });
  expect(result.failed).toEqual([{ sessionId: "mixed", error: "SyntaxError" }]);
  expect(result.rewrittenRows).toBe(0);
});

describe("the stored-data rule", () => {
  /** Compacts one session and returns what stays, with the reasons. */
  async function compactOne(rows: unknown[]) {
    const store = await compactionFixture({ one: rows }, cleanups);
    const before = await replay(store, "one");
    const result = await compactSupersededToolUpdates(store, { apply: true });
    expect(sameReplay(await replay(store, "one"), before)).toBe(true);
    const events = (await logOf(store, "one")).flatMap(({ row }) =>
      row.type === "events" ? (row.events as HarnessEvent[]) : [],
    );
    const kept = Object.fromEntries(
      Object.entries(result.kept).map(([reason, tally]) => [reason, tally!.count]),
    ) as Partial<Record<KeptReason, number>>;
    return { result, events, kept, store };
  }
  const outputs = (events: HarnessEvent[], callId = "cmd") =>
    events.flatMap((event) =>
      event.type === "tool.updated" && event.callId === callId ? [event.detail] : [],
    );

  it("removes updates superseded across context events, other calls and their starts", async () => {
    const { events, result } = await compactOne([
      batch(started(), output("a"), context(1), output("ab")),
      batch(started("other"), other("x"), output("abc"), context(2)),
      batch(other("xy"), output("abcd")),
    ]);
    expect(outputs(events)).toEqual(["abcd"]);
    expect(outputs(events, "other")).toEqual(["xy"]);
    expect(result).toMatchObject({ removedEvents: 4, failedCheck: [] });
    expect(events.filter((event) => event.type === "context")).toHaveLength(2);
  });

  it("rewrites a row large enough to get a checkpoint step first", async () => {
    const long = "x".repeat(600_000);
    const { events, result } = await compactOne([
      batch(started(), output(long), output(`${long}y`), output(`${long}yz`)),
    ]);
    expect(outputs(events)).toEqual([`${long}yz`]);
    expect(result.removedEvents).toBe(2);
    expect(result.steps).toBeGreaterThan(3);
  });

  it("compares previews by value", async () => {
    const { events } = await compactOne([
      batch(started(), output("a", { preview: preview("t") })),
      batch(output("ab", { preview: preview("t") })),
    ]);
    expect(outputs(events)).toEqual(["ab"]);
  });

  it("keeps an update whose preview the next one changes", async () => {
    const { events, kept } = await compactOne([
      batch(started(), output("a", { preview: preview("first") })),
      batch(output("ab", { preview: preview("second") })),
    ]);
    expect(outputs(events)).toEqual(["a", "ab"]);
    expect(kept).toMatchObject({ preview: 1, last: 1 });
  });

  it("keeps an update that sets a field the next one does not", async () => {
    const { events, kept } = await compactOne([
      batch(started(), output("a", { agentModel: "model" }), output("ab")),
    ]);
    expect(outputs(events)).toEqual(["a", "ab"]);
    expect(kept.fields).toBe(1);
  });

  it("keeps an update whose status the next one does not set", async () => {
    const { events, kept } = await compactOne([
      batch(started(), output("a", { status: "pending" }), output("ab")),
    ]);
    expect(outputs(events)).toEqual(["a", "ab"]);
    expect(kept.status).toBe(1);
  });

  it("removes an update whose status and output a finishing one replaces", async () => {
    const { events } = await compactOne([
      batch(started(), output("a", { status: "running" }), output("ab", { status: "completed" })),
    ]);
    expect(outputs(events)).toEqual(["ab"]);
  });

  it("keeps an update when the next one has no output", async () => {
    const { events, kept } = await compactOne([batch(started(), output("a"), output(""))]);
    expect(outputs(events)).toEqual(["a", ""]);
    expect(kept.emptyOutput).toBe(1);
  });

  it("keeps a finishing update", async () => {
    const { events, kept } = await compactOne([
      batch(started(), output("a", { status: "completed" }), output("ab", { status: "completed" })),
    ]);
    expect(outputs(events)).toEqual(["a", "ab"]);
    expect(kept.terminal).toBe(1);
  });

  it("keeps an update followed by an approval of its call or one without a call", async () => {
    const { events, kept } = await compactOne([
      batch(started(), output("a"), approval("cmd"), output("ab")),
      batch(started("other"), other("x"), approval(), other("xy")),
    ]);
    expect(outputs(events)).toEqual(["a", "ab"]);
    expect(outputs(events, "other")).toEqual(["x", "xy"]);
    // The approval without a call also holds the newest update of the first call.
    expect(kept).toMatchObject({ sameCallEvent: 1, approval: 2 });
  });

  it("keeps an update that creates its block", async () => {
    const { events, kept } = await compactOne([batch(output("a"), delta("text"), output("ab"))]);
    expect(outputs(events)).toEqual(["a", "ab"]);
    expect(kept.createsBlock).toBe(1);
  });

  it("keeps an update whose successor lies after a settled row", async () => {
    const { events, kept } = await compactOne([
      batch(started(), output("a")),
      { type: "settled" },
      batch(output("ab")),
    ]);
    expect(outputs(events)).toEqual(["a", "ab"]);
    expect(kept.boundary).toBe(1);
  });

  it("leaves a session untouched when replay without the candidates differs", async () => {
    const rows = [
      batch(started(), output("observable"), output("next"), output("a"), output("ab")),
    ];
    const { result, store, kept } = await compactOne(rows);
    expect(result).toMatchObject({ failedCheck: ["one"], removedEvents: 0, rewrittenRows: 0 });
    expect(kept.replayCheck).toBe(3);
    expect(await logOf(store, "one")).toEqual(expectedLog(rows));
  });

  it("retains updates for a changed tool block and compacts independently safe calls", async () => {
    const { events, kept, result } = await compactOne([
      batch(started(), started("other"), output("affects-label"), other("a")),
      batch(output("failed", { status: "failed" }), other("ab")),
    ]);
    expect(result.failedCheck).toEqual([]);
    expect(kept.replayCheck).toBe(1);
    expect(outputs(events)).toEqual(["affects-label", "failed"]);
    expect(outputs(events, "other")).toEqual(["ab"]);
  });
});
