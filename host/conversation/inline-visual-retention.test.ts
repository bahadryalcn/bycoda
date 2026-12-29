import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, expect, it } from "vitest";
import {
  INLINE_VISUAL_RECLAIM_GRACE_MS,
  inlineVisualIds,
  reclaimDeletedInlineVisuals,
  retireDeletedSessionVisuals,
  sweepOrphanInlineVisuals,
} from "./inline-visual-retention";

const roots: string[] = [];
afterEach(() => roots.splice(0).forEach((path) => rmSync(path, { recursive: true, force: true })));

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
