import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, expect, it, vi } from "vitest";
import type { HostSession } from "../../src/features/connections/model/protocol";
import { HostStore } from "../store";
import { storeInlineVisual } from "./inline-visual-store";
import {
  INLINE_VISUAL_RECLAIM_GRACE_MS,
  INLINE_VISUAL_SWEEP_LIMIT,
  inlineVisualIds,
  reclaimDeletedInlineVisuals,
  retireDeletedSessionVisuals,
  sweepOrphanInlineVisuals,
} from "./inline-visual-retention";

const roots: string[] = [];
afterEach(() =>
  roots.splice(0).forEach((path) => rmSync(path, { recursive: true, force: true, maxRetries: 5 })),
);

const id = (text: string) => createHash("sha256").update(text).digest("hex");
const ref = (text: string) => ({
  inlineVisual: { version: 2, id: id(text), title: "t", height: 200 },
});

/** Writes a visual file and backdates it past the grace window unless `fresh`. */
function store(files: string[], fresh = false) {
  const dataDir = mkdtempSync(join(tmpdir(), "bycoda-visual-retention-"));
  roots.push(dataDir);
  mkdirSync(join(dataDir, "inline-visuals"));
  const now = Date.now();
  for (const text of files) {
    const path = join(dataDir, "inline-visuals", `${id(text)}.json`);
    writeFileSync(path, JSON.stringify({ version: 1, html: text }));
    const old = new Date(now - INLINE_VISUAL_RECLAIM_GRACE_MS - 60_000);
    if (!fresh) utimesSync(path, old, old);
  }
  return dataDir;
}
const exists = (dataDir: string, text: string) =>
  existsSync(join(dataDir, "inline-visuals", `${id(text)}.json`));

it("collects only store-backed v2 visual ids, ignoring legacy snapshots and malformed ids", () => {
  const legacy = { inlineVisual: { version: 1, title: "t", html: "<b>x</b>", height: 90 } };
  const broken = { inlineVisual: { version: 2, id: "not-a-hash", title: "t", height: 90 } };
  expect(inlineVisualIds({ blocks: [ref("a"), ref("a"), legacy, broken, {}] })).toEqual([id("a")]);
});

it("removes a deleted session's unreferenced, aged visual file", async () => {
  const dataDir = store(["only-deleted"]);
  const result = await reclaimDeletedInlineVisuals({
    dataDir,
    deletedIds: [id("only-deleted")],
    remaining: [{ blocks: [ref("other")] }],
  });
  expect(result.removed).toEqual([id("only-deleted")]);
  expect(exists(dataDir, "only-deleted")).toBe(false);
});

it("preserves a file that a remaining session references, including an archived one", async () => {
  const dataDir = store(["shared"]);
  const archived = { archived: true, blocks: [ref("shared")] };
  const result = await reclaimDeletedInlineVisuals({
    dataDir,
    deletedIds: [id("shared")],
    remaining: [archived],
  });
  expect(result.retained).toEqual([id("shared")]);
  expect(exists(dataDir, "shared")).toBe(true);
});

it("keeps a file still inside the grace window", async () => {
  const dataDir = store(["just-written"], true);
  const result = await reclaimDeletedInlineVisuals({
    dataDir,
    deletedIds: [id("just-written")],
    remaining: [],
  });
  expect(result.retained).toEqual([id("just-written")]);
  expect(exists(dataDir, "just-written")).toBe(true);
});

it("tolerates an id whose file is already gone", async () => {
  const dataDir = store([]);
  const result = await reclaimDeletedInlineVisuals({
    dataDir,
    deletedIds: [id("missing")],
    remaining: [],
  });
  expect(result).toEqual({ removed: [], retained: [] });
});

it("removes nothing when the remaining-session scan fails, so ownership stays unproven", async () => {
  const dataDir = store(["unproven"]);
  await expect(
    retireDeletedSessionVisuals(
      { sessions: () => Promise.reject(new Error("store unavailable")) },
      dataDir,
      [id("unproven")],
    ),
  ).rejects.toThrow("store unavailable");
  expect(exists(dataDir, "unproven")).toBe(true);
});

it("skips the remaining-session scan entirely when the deleted session had no visuals", async () => {
  const dataDir = store(["untouched"]);
  const result = await retireDeletedSessionVisuals(
    {
      sessions: () => {
        throw new Error("must not scan");
      },
    },
    dataDir,
    [],
  );
  expect(result).toEqual({ removed: [], retained: [] });
  expect(exists(dataDir, "untouched")).toBe(true);
});

it("reclaims visuals deleted within grace and crash orphans on a later restart sweep while keeping referenced and newly rewritten files", async () => {
  const dataDir = store(
    ["deleted-fresh", "crash-orphan", "live-ref", "archived-ref", "rewritten"],
    true,
  );
  // Ignore unrelated non-v2 files (e.g., staging temp files).
  writeFileSync(join(dataDir, "inline-visuals", "not-a-v2-file.tmp"), "temp");
  const t0 = Date.now();

  // Delete happens inside the grace window: immediate retire retains the fresh file.
  const liveSession = { session: { blocks: [ref("live-ref")] } };
  const archivedSession = { session: { archived: true, blocks: [ref("archived-ref")] } };
  const firstRetire = await retireDeletedSessionVisuals(
    { sessions: async () => [liveSession, archivedSession] },
    dataDir,
    [id("deleted-fresh")],
    { now: t0 },
  );
  expect(firstRetire).toEqual({ removed: [], retained: [id("deleted-fresh")] });
  expect(exists(dataDir, "deleted-fresh")).toBe(true);

  // Advance clock past grace window and simulate a Host restart running a maintenance sweep.
  const afterGrace = t0 + INLINE_VISUAL_RECLAIM_GRACE_MS + 60_000;
  let sweptOnce = false;
  const result = await sweepOrphanInlineVisuals(
    {
      sessions: async () => {
        if (!sweptOnce) {
          sweptOnce = true;
          // Simulate a concurrent write refreshing "rewritten" while the session scan runs.
          const rewrittenPath = join(dataDir, "inline-visuals", `${id("rewritten")}.json`);
          const freshTime = new Date(afterGrace);
          utimesSync(rewrittenPath, freshTime, freshTime);
        }
        return [liveSession, archivedSession];
      },
    },
    dataDir,
    { now: () => afterGrace },
  );

  expect(result.skipped).toBe(false);
  expect(result.removed.sort()).toEqual([id("crash-orphan"), id("deleted-fresh")].sort());
  expect(exists(dataDir, "deleted-fresh")).toBe(false);
  expect(exists(dataDir, "crash-orphan")).toBe(false);
  expect(exists(dataDir, "live-ref")).toBe(true);
  expect(exists(dataDir, "archived-ref")).toBe(true);
  expect(exists(dataDir, "rewritten")).toBe(true);
  expect(existsSync(join(dataDir, "inline-visuals", "not-a-v2-file.tmp"))).toBe(true);
});

it("skips removal during maintenance sweep when session scan fails or returns incomplete records", async () => {
  const dataDir = store(["orphan-a"]);
  await expect(
    sweepOrphanInlineVisuals({ sessions: () => Promise.reject(new Error("db busy")) }, dataDir),
  ).rejects.toThrow("db busy");
  expect(exists(dataDir, "orphan-a")).toBe(true);

  const incomplete = await sweepOrphanInlineVisuals(
    {
      sessions: async () => [{ session: null as never }],
    },
    dataDir,
  );
  expect(incomplete.skipped).toBe(true);
  expect(incomplete.removed).toEqual([]);
  expect(exists(dataDir, "orphan-a")).toBe(true);
});

it("retains a visual that becomes referenced by a new session before the sweep runs", async () => {
  const dataDir = store(["reused-visual"]);
  const result = await sweepOrphanInlineVisuals(
    { sessions: async () => [{ session: { blocks: [ref("reused-visual")] } }] },
    dataDir,
  );
  expect(result.removed).toEqual([]);
  expect(result.retained).toContain(id("reused-visual"));
  expect(exists(dataDir, "reused-visual")).toBe(true);
});

it("filters referenced files before bounding removals so 256 older referenced visuals never stall orphan cleanup", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "bycoda-visual-retention-"));
  roots.push(dataDir);
  mkdirSync(join(dataDir, "inline-visuals"));
  const now = Date.now();
  const referencedNames = Array.from(
    { length: INLINE_VISUAL_SWEEP_LIMIT },
    (_, i) => `referenced-${i}`,
  );
  const older = new Date(now - INLINE_VISUAL_RECLAIM_GRACE_MS - 120_000);
  for (const name of referencedNames) {
    const filePath = join(dataDir, "inline-visuals", `${id(name)}.json`);
    writeFileSync(filePath, JSON.stringify({ version: 1, html: name }));
    utimesSync(filePath, older, older);
  }
  // Orphan is slightly newer than all 256 referenced files, yet still past the grace window.
  const orphanName = "orphan-after-256";
  const orphanPath = join(dataDir, "inline-visuals", `${id(orphanName)}.json`);
  writeFileSync(orphanPath, JSON.stringify({ version: 1, html: orphanName }));
  const orphanAge = new Date(now - INLINE_VISUAL_RECLAIM_GRACE_MS - 60_000);
  utimesSync(orphanPath, orphanAge, orphanAge);

  const result = await sweepOrphanInlineVisuals(
    {
      sessions: async () => [{ session: { blocks: referencedNames.map((name) => ref(name)) } }],
    },
    dataDir,
    { now: () => now },
  );

  expect(result.removed).toEqual([id(orphanName)]);
  expect(exists(dataDir, orphanName)).toBe(false);
  for (const name of referencedNames) {
    expect(exists(dataDir, name)).toBe(true);
  }
});

it("serializes store rewrites with sweep removals per id so a rewrite after the last check is never deleted", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "bycoda-visual-retention-"));
  roots.push(dataDir);
  const source = { title: "Chart", height: 240, html: "<p>chart</p>" };
  const stored = await storeInlineVisual(dataDir, source);
  const filePath = join(dataDir, "inline-visuals", `${stored.id}.json`);
  const old = new Date(Date.now() - INLINE_VISUAL_RECLAIM_GRACE_MS - 60_000);
  utimesSync(filePath, old, old);

  const result = await sweepOrphanInlineVisuals({ sessions: async () => [] }, dataDir, {
    beforeRemove: async (visualId) => {
      expect(visualId).toBe(stored.id);
      // Rewrite happens right after the pre-lock check and before removal runs.
      await storeInlineVisual(dataDir, source);
    },
  });

  expect(result.removed).toEqual([]);
  expect(result.retained).toContain(stored.id);
  expect(existsSync(filePath)).toBe(true);
});

it("retains visuals referenced in assistant threads, drafts, side threads, and exports and aborts when any source fails", async () => {
  const dataDir = store(["assistant-ref", "draft-ref", "export-ref", "real-orphan"]);
  const hostStore = new HostStore(join(dataDir, "host.db"));
  try {
    await hostStore.db.exec(`
      CREATE TABLE IF NOT EXISTS assistant_messages (id TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS composer_drafts (session_id TEXT PRIMARY KEY, draft_json TEXT NOT NULL, updated_at INTEGER NOT NULL);
    `);
    await hostStore.db
      .prepare("INSERT INTO assistant_messages(id, value) VALUES (?, ?)")
      .run("m1", JSON.stringify({ text: `visual ${id("assistant-ref")}` }));
    await hostStore.db
      .prepare("INSERT INTO composer_drafts(session_id, draft_json, updated_at) VALUES (?, ?, ?)")
      .run("s1", JSON.stringify({ text: id("draft-ref") }), Date.now());
    mkdirSync(join(dataDir, "handoff-history", "exports"), { recursive: true });
    writeFileSync(
      join(dataDir, "handoff-history", "exports", "export-1.json"),
      JSON.stringify({ messages: [{ text: id("export-ref") }] }),
    );

    // If an extra reference source cannot be read, nothing is removed.
    await expect(
      sweepOrphanInlineVisuals(hostStore, dataDir, {
        extraReferenceSources: [() => Promise.reject(new Error("source unreadable"))],
      }),
    ).rejects.toThrow("source unreadable");
    expect(exists(dataDir, "real-orphan")).toBe(true);

    const result = await sweepOrphanInlineVisuals(hostStore, dataDir);
    expect(result.removed).toEqual([id("real-orphan")]);
    expect(exists(dataDir, "assistant-ref")).toBe(true);
    expect(exists(dataDir, "draft-ref")).toBe(true);
    expect(exists(dataDir, "export-ref")).toBe(true);
    expect(exists(dataDir, "real-orphan")).toBe(false);
  } finally {
    await hostStore.close();
  }
});

it("retains visuals referenced in legacy handoff-history/*.json archives and skips DB scans when no aged candidate exists (#2208)", async () => {
  const freshDir = store(["fresh-only"], true);
  let sessionsCalled = false;
  const freshResult = await sweepOrphanInlineVisuals(
    {
      sessions: async () => {
        sessionsCalled = true;
        return [];
      },
    },
    freshDir,
  );
  expect(sessionsCalled).toBe(false);
  expect(freshResult.removed).toEqual([]);
  expect(exists(freshDir, "fresh-only")).toBe(true);

  const legacyDir = store(["legacy-handoff-ref", "aged-orphan"]);
  mkdirSync(join(legacyDir, "handoff-history"), { recursive: true });
  writeFileSync(
    join(legacyDir, "handoff-history", `${id("session-legacy")}.json`),
    JSON.stringify({
      sessionId: "session-legacy",
      messages: [{ id: "m1", role: "assistant", text: id("legacy-handoff-ref") }],
    }),
  );
  const legacyResult = await sweepOrphanInlineVisuals({ sessions: async () => [] }, legacyDir);
  expect(legacyResult.removed).toEqual([id("aged-orphan")]);
  expect(exists(legacyDir, "legacy-handoff-ref")).toBe(true);
  expect(exists(legacyDir, "aged-orphan")).toBe(false);
});

it("runs paged readScope scans outside the write queue so concurrent saves are not blocked and mid-sweep references keep their files (#2208)", async () => {
  const dataDir = store(["added-during-sweep", "true-orphan"]);
  const hostStore = new HostStore(join(dataDir, "host.db"));
  try {
    const project = await hostStore.addProject("/tmp/sweep-proj", "sweep-proj");
    const makeHostSession = (
      sessionId: string,
      blocks: unknown[] = [],
      revision = 0,
    ): HostSession =>
      ({
        projectId: project.id,
        status: "idle",
        revision,
        updatedAt: Date.now(),
        session: {
          id: sessionId,
          cwd: project.cwd,
          title: sessionId,
          harness: "claude",
          createdAt: Date.now(),
          updatedAt: Date.now(),
          blocks,
        },
      }) as unknown as HostSession;

    // Seed 3 sessions so pageSize=1 scans multiple pages.
    for (const name of ["s1", "s2", "s3"]) {
      await hostStore.save(makeHostSession(name), {});
    }

    const sessionsSpy = vi.spyOn(hostStore, "sessions");
    const readScopeSpy = vi.spyOn(hostStore.db, "readScope");
    const storeScopeSpy = vi.spyOn(hostStore.db, "storeScope");

    let pauseReached!: () => void;
    const paused = new Promise<void>((resolve) => {
      pauseReached = resolve;
    });
    let releaseSweep!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseSweep = resolve;
    });
    let didPause = false;

    const sweepPromise = sweepOrphanInlineVisuals(hostStore, dataDir, {
      pageSize: 1,
      onDbPage: async (table, page) => {
        if (!didPause && table === "sessions" && page === 1) {
          didPause = true;
          pauseReached();
          await gate;
        }
      },
    });

    await paused;
    // Sweep never loads all sessions via store.sessions(), never enters storeScope, and reads via readScope.
    expect(sessionsSpy).not.toHaveBeenCalled();
    expect(storeScopeSpy).not.toHaveBeenCalled();
    expect(readScopeSpy).toHaveBeenCalled();

    // While the sweep is paused mid-scan, a save updating the ALREADY-SCANNED first session
    // must complete immediately (not blocked on the write queue) and add a reference to
    // "added-during-sweep".
    await hostStore.save(
      makeHostSession(
        "s1",
        [{ id: "b1", role: "tool", text: "", ...ref("added-during-sweep") }],
        1,
      ),
      {},
    );
    const storeScopeCallsAfterSave = storeScopeSpy.mock.calls.length;

    releaseSweep();
    const result = await sweepPromise;
    // Sweep completion and verification pass still never enter storeScope.
    expect(storeScopeSpy.mock.calls.length).toBe(storeScopeCallsAfterSave);
    expect(result.removed).toEqual([id("true-orphan")]);
    expect(exists(dataDir, "added-during-sweep")).toBe(true);
    expect(exists(dataDir, "true-orphan")).toBe(false);
  } finally {
    await hostStore.close();
  }
});

it("uses a fresh reference set during verification so an already-referenced visual A never hides a mid-sweep reference to B (#2208)", async () => {
  const dataDir = store(["already-ref-a", "mid-sweep-ref-b"]);
  const hostStore = new HostStore(join(dataDir, "host.db"));
  try {
    const project = await hostStore.addProject("/tmp/verify-proj", "verify-proj");
    const makeHostSession = (
      sessionId: string,
      blocks: unknown[] = [],
      revision = 0,
    ): HostSession =>
      ({
        projectId: project.id,
        status: "idle",
        revision,
        updatedAt: Date.now(),
        session: {
          id: sessionId,
          cwd: project.cwd,
          title: sessionId,
          harness: "claude",
          createdAt: Date.now(),
          updatedAt: Date.now(),
          blocks,
        },
      }) as unknown as HostSession;

    // s1 starts empty (page 1); s2 already references A (page 2).
    await hostStore.save(makeHostSession("s1"), {});
    await hostStore.save(
      makeHostSession("s2", [{ id: "ba", role: "tool", text: "", ...ref("already-ref-a") }]),
      {},
    );

    let added = false;
    const result = await sweepOrphanInlineVisuals(hostStore, dataDir, {
      pageSize: 1,
      onDbPage: async (table, page) => {
        if (!added && table === "sessions" && page === 1) {
          added = true;
          // After page 1 (s1) is scanned, update s1 to reference B.
          await hostStore.save(
            makeHostSession(
              "s1",
              [{ id: "bb", role: "tool", text: "", ...ref("mid-sweep-ref-b") }],
              1,
            ),
            {},
          );
        }
      },
    });

    expect(result.removed).toEqual([]);
    expect(exists(dataDir, "already-ref-a")).toBe(true);
    expect(exists(dataDir, "mid-sweep-ref-b")).toBe(true);
  } finally {
    await hostStore.close();
  }
});
