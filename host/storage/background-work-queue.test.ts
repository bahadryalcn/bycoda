import { afterEach, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import {
  attachmentPath,
  collectAttachmentGarbage,
  writeAttachmentChunk,
} from "../attachments/attachments";
import type { HarnessEvent } from "../../src/integrations/harness/core/types";
import { cleanups as engineCleanups, setup } from "../engine-support/engine.test-support";
import { SessionSearch } from "../search/session-search";
import { runEventCompaction } from "./event-compaction-task";
import { batch, compactionFixture, output, replay, started } from "./event-compaction.test-support";
import { sameReplay } from "./event-compaction";

// Three kinds of background work share the Host's one database queue in short steps: the event
// log compaction, session search indexing and the attachment sweep. None may hold the queue
// across a yield, none may make another think the Host is busy, and the compaction, which
// rewrites `events`, must not touch what search reads.

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  for (const cleanup of engineCleanups.splice(0).reverse()) await cleanup();
});

type Internals = { catchUp(): Promise<void>; pendingIds(): Promise<{ ids: string[] }> };
const internals = (search: SessionSearch) => search as unknown as Internals;

const SESSIONS = 8;
const ids = Array.from({ length: SESSIONS }, (_, index) => `s${index}`);

/** A log the compaction shortens: one command printing, each chunk superseding the last. */
const logOf = () => {
  const rows: unknown[] = [batch(started())];
  let text = "";
  for (let index = 0; index < 240; index++) rows.push(batch(output((text += `line ${index}\n`))));
  return rows;
};

/** Long messages, so the search index takes many steps for each conversation; the first
 * conversation is long enough that indexing it in one transaction would hold the queue. */
const blockCount = (id: string) => (id === "s0" ? 480 : 48);
const blocksOf = (id: string) =>
  Array.from({ length: blockCount(id) }, (_, index) => ({
    id: `${id}-b${index}`,
    role: index % 2 ? "assistant" : "user",
    text: `${id}word${index} ${"lorem ipsum dolor sit amet ".repeat(160)}`,
  }));

it("runs compaction, search indexing and the attachment sweep on one queue without starving a request", async () => {
  const store = await compactionFixture(
    Object.fromEntries(ids.map((id) => [id, logOf()])),
    cleanups,
  );
  for (const id of ids)
    await store.db
      .prepare(
        "UPDATE sessions SET snapshot=json_set(snapshot, '$.session.blocks', json(?)) WHERE id=?",
      )
      .run(JSON.stringify(blocksOf(id)), id);
  // One attachment a conversation names, one nothing names.
  const kept = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const orphan = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  for (const id of [kept, orphan])
    await writeAttachmentChunk(store, {
      id,
      offset: 0,
      size: 3,
      data: Buffer.from("abc").toString("base64"),
    });
  await store.db
    .prepare(
      "UPDATE sessions SET snapshot=json_set(snapshot, '$.session.blocks[0].text', ?) WHERE id='s1'",
    )
    .run(`see attachment ${kept}`);
  const replays = new Map<string, Awaited<ReturnType<typeof replay>>>();
  for (const id of ids) replays.set(id, await replay(store, id));
  const search = new SessionSearch(store);
  cleanups.push(async () => search.close());
  await search.ready;
  const indexed = async () =>
    Number((await store.db.prepare("SELECT count(*) AS n FROM session_search_docs").get())?.n);

  // Search progress as each compaction batch ends; and what a request waits behind meanwhile.
  const seenByCompaction: number[] = [];
  let compactionDone = false;
  let indexingDone = false;
  const compaction = runEventCompaction(store, {
    stopped: () => false,
    newStart: true,
    batchRows: 10,
    afterBatch: async () => {
      seenByCompaction.push(await indexed());
    },
  }).finally(() => (compactionDone = true));
  const indexing = internals(search)
    .catchUp()
    .finally(() => (indexingDone = true));
  const removed: string[] = [];
  const sweepPass = async () => {
    const resume: Parameters<typeof collectAttachmentGarbage>[7] = {};
    const future = Date.now() + 8 * 24 * 60 * 60 * 1000;
    do
      removed.push(
        ...(await collectAttachmentGarbage(
          store,
          () => new Set<string>(),
          future,
          undefined,
          new Set([kept, orphan]),
          undefined,
          undefined,
          resume,
        )),
      );
    while (resume.pending);
  };
  let sweepDone = false;
  const sweep = sweepPass().finally(() => (sweepDone = true));

  // The queue numbers its holders in the order they enter, so the holders that entered between
  // a request joining the queue and that request entering are the steps it waited behind. That
  // count does not depend on how fast the machine runs a step.
  const holders = () => (store.db as unknown as { ownerSequence: number }).ownerSequence;
  const holdersAtStart = holders();
  const stepsAhead: number[] = [];
  /** Rows each conversation's index holds, as a request between steps sees them. */
  const building = new Set<number>();
  while (!compactionDone || !indexingDone || !sweepDone) {
    const queuedAfter = holders();
    await store.transaction(async () => {
      stepsAhead.push(holders() - queuedAfter - 1);
      await store.db
        .prepare("INSERT OR REPLACE INTO metadata (key, value) VALUES ('probe', ?)")
        .run(String(queuedAfter));
      for (const row of await store.db
        .prepare("SELECT count(*) AS n FROM session_search_rows GROUP BY session_id")
        .all())
        building.add(Number(row.n));
    });
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  const backgroundSteps = holders() - holdersAtStart - stepsAhead.length;
  const run = await compaction;
  await indexing;
  await sweep;
  // A pass that saw another write since its last slice began deletes nothing (it cannot
  // prove no reference was added), so beside the others it may defer; it never takes the
  // named one. Once they are done a pass collects the orphan.
  expect(removed.filter((id) => id !== orphan)).toEqual([]);
  if (!removed.length) await sweepPass();
  expect(removed).toEqual([orphan]);
  expect(readFileSync(attachmentPath(store, kept), "utf8")).toBe("abc");

  // Search was never quiet-blocking: the compaction ran to the end in this one call.
  expect(run.state).toBe("completed");
  expect(run.stats.failed).toEqual([]);
  expect(run.stats.failedCheck).toEqual([]);
  for (const id of ids) expect(sameReplay(await replay(store, id), replays.get(id)!)).toBe(true);
  // They interleaved: search made progress while compaction batches were still to come.
  expect(seenByCompaction.some((count) => count > 0 && count < SESSIONS)).toBe(true);
  // A request queued behind both was served between their steps, including in the middle of
  // one conversation's index: part written, not empty and not whole.
  // The work took the queue in hundreds of short steps, and no request waited behind more
  // than the one step each of the three kinds of work can have in the queue at a time.
  expect(stepsAhead.length).toBeGreaterThan(3);
  expect(backgroundSteps).toBeGreaterThan(100);
  expect(Math.max(...stepsAhead)).toBeLessThanOrEqual(3);
  const whole = new Set<number>(ids.map(blockCount));
  expect([...building].some((length) => length > 0 && !whole.has(length))).toBe(true);

  // The compaction rewrote `events` only: no conversation needs indexing again, each index
  // is whole, and every index row has its row record.
  expect((await internals(search).pendingIds()).ids).toEqual([]);
  expect(await indexed()).toBe(SESSIONS);
  const hits = await search.searchContent({ query: "s3word47" });
  expect(hits.sessions.map((session) => session.sessionId)).toEqual(["s3"]);
  expect(
    Number((await store.db.prepare("SELECT count(*) AS n FROM session_search_fts").get())?.n),
  ).toBe(ids.reduce((sum, id) => sum + blockCount(id), 0));
  expect(
    Number((await store.db.prepare("SELECT count(*) AS n FROM session_search_rows").get())?.n),
  ).toBe(ids.reduce((sum, id) => sum + blockCount(id), 0));
});

it("indexes what memory holds and matches the final write, never tool output", async () => {
  const { engine, store, id, turns, waitForTurnStart } = await setup();
  const search = new SessionSearch(store);
  cleanups.push(async () => search.close());
  const sessionsFor = async (query: string) =>
    (await search.searchContent({ query })).sessions.map((session) => session.sessionId);
  const receipt = await engine.command({
    type: "send",
    commandId: "run",
    sessionId: id,
    text: "Explain the failure",
  });
  await waitForTurnStart();
  const emit = turns[0].input.onEvent;
  emit({ type: "tool.started", callId: "cmd", title: "pnpm test", kind: "execute" });
  emit({
    type: "tool.updated",
    callId: "cmd",
    kind: "execute",
    detail: "printed platypus",
    status: "in_progress",
  } as HarnessEvent);
  emit({ type: "message.delta", text: "The zebra test" });
  await vi.waitFor(async () =>
    expect(
      (await store.session(id)).session.blocks.some((block) => block.text?.includes("zebra")),
    ).toBe(true),
  );
  // The newest text is only in memory; indexing reads the session as readers see it.
  expect(store.pendingSessionValues().some((value) => value.session.id === id)).toBe(true);
  await internals(search).catchUp();
  expect(await sessionsFor("zebra")).toEqual([id]);

  emit({ type: "message.delta", text: " fails on quokka input." });
  emit({
    type: "tool.updated",
    callId: "cmd",
    detail: "done",
    status: "completed",
  } as HarnessEvent);
  turns[0].finish();
  await engine.waitForRun(id, receipt.runId);
  await store.flushAll();
  await internals(search).catchUp();
  // After the final write the stored stamp matches and the index holds the final text.
  expect((await internals(search).pendingIds()).ids).toEqual([]);
  expect(await sessionsFor("quokka")).toEqual([id]);
  expect(await sessionsFor("zebra test fails")).toEqual([id]);
  // Tool output is not conversation text.
  expect(await sessionsFor("platypus")).toEqual([]);
});
