import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  COMPOSER_DRAFT_MAX_BYTES,
  ComposerDraftsSetParamsSchema,
} from "../../src/shared/model/host-contracts/composer-drafts";
import { IdentifierSchema, JsonObjectSchema } from "../../src/shared/model/host-contracts/schemas";
import { collectAttachmentGarbage } from "../attachments/attachments";
import { HostStore } from "../store";
import { ComposerDrafts } from "./composer-drafts";

const cleanupDirs: string[] = [];
const openStores: HostStore[] = [];

afterEach(async () => {
  for (const store of openStores.splice(0)) await store.close();
  for (const dir of cleanupDirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function tempStore(
  prefix: string,
): Promise<{ store: HostStore; dbPath: string; root: string }> {
  const root = await mkdtemp(join(tmpdir(), prefix));
  cleanupDirs.push(root);
  const dbPath = join(root, "host.db");
  const store = new HostStore(dbPath);
  openStores.push(store);
  await store.ready;
  return { store, dbPath, root };
}

async function fileSize(path: string): Promise<number> {
  try {
    return (await stat(path)).size;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw error;
  }
}

async function measureTenTextSavesWalBytes(inlineChars: number): Promise<{
  walBytes: number;
  finalDraft: Record<string, unknown> | undefined;
}> {
  const { store, dbPath } = await tempStore("composer-drafts-wal-");
  const drafts = new ComposerDrafts(store);
  await drafts.ready;
  const attachments = [{ id: "att-big", data: "x".repeat(inlineChars) }];

  // Initial base save writes the large inline attachment once.
  await drafts.set("chat", { text: "a", attachments });
  await store.db.scope(async () => {
    await store.db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get();
    await store.db.exec("PRAGMA wal_autocheckpoint=0");
  });

  // 10 subsequent text-only edits increasing by 1 character each.
  for (let i = 1; i <= 10; i++) {
    await drafts.set("chat", { text: "a".repeat(i + 1), attachments });
  }

  const walBytes = await fileSize(`${dbPath}-wal`);
  const listed = await drafts.list();
  const finalDraft = listed.drafts.find((row) => row.sessionId === "chat")?.draft;
  return { walBytes, finalDraft };
}

describe("composer draft WAL amplification regression", () => {
  it("skips unchanged large bodies while rechecking stamps and isolating caller mutations", async () => {
    const { store } = await tempStore("draft-stamps-");
    const drafts = new ComposerDrafts(store, () => 100);
    const data = "x".repeat(160_000);
    await drafts.set("chat", { text: "a", attachments: [{ id: "file", data }] });
    const first = await drafts.list();
    first.drafts.find((row) => row.sessionId === "chat")!.draft.attachments = [];
    await drafts.set("small", { text: "tiny" });
    const reads = vi.spyOn(store.db, "readScope");
    const next = await drafts.list();
    const rows = await reads.mock.results[0]!.value;
    reads.mockRestore();
    expect(rows).toContainEqual(expect.objectContaining({ session_id: "chat", draft_json: null }));
    expect(next.drafts.find((row) => row.sessionId === "chat")!.draft.attachments).toEqual([
      { id: "file", data },
    ]);
    expect(next.compactTextTokens?.chat).not.toBe(first.compactTextTokens?.chat);
    expect((await drafts.patchText("chat", "b", next.compactTextTokens!.chat!)).applied).toBe(true);
    expect((await drafts.list()).drafts.find((row) => row.sessionId === "chat")!.draft.text).toBe(
      "b",
    );
    const replacement = data.slice(1) + "y";
    await store.db
      .prepare(
        "UPDATE composer_drafts SET draft_json = replace(draft_json,?,?) WHERE session_id='chat'",
      )
      .run(data, replacement);
    const changed = await drafts.list();
    expect(changed.drafts.find((row) => row.sessionId === "chat")!.draft.attachments).toEqual([
      { id: "file", data: replacement },
    ]);
    await store.db.prepare("DELETE FROM composer_draft_stamps WHERE session_id='chat'").run();
    expect((await drafts.list()).drafts).toEqual(changed.drafts);
    await store.db.prepare("DELETE FROM composer_drafts WHERE session_id='chat'").run();
    expect((await drafts.list()).drafts).toEqual([{ sessionId: "small", draft: { text: "tiny" } }]);
  });

  it("expires large bodies after a quiet interval and respects the aggregate byte budget", async () => {
    const { store } = await tempStore("draft-cache-");
    const drafts = new ComposerDrafts(store);
    const data = "x".repeat(4_200_000);
    for (const id of ["one", "two"]) {
      await drafts.set(id, { text: id, attachments: [{ id, data }] });
    }
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await drafts.list();
      const reads = vi.spyOn(store.db, "readScope");
      await drafts.list();
      const warm = await reads.mock.results[0]!.value;
      expect(warm.filter((row: { draft_json: unknown }) => row.draft_json === null)).toHaveLength(
        1,
      );
      vi.advanceTimersByTime(5001);
      await drafts.list();
      const cold = await reads.mock.results[1]!.value;
      expect(cold.every((row: { draft_json: unknown }) => typeof row.draft_json === "string")).toBe(
        true,
      );
      reads.mockRestore();
    } finally {
      vi.useRealTimers();
    }
  });

  it("avoids rewriting unchanged 1,385,600-char inline data across 10 text edits", async () => {
    const inlineChars = 1_385_600;
    const { walBytes, finalDraft } = await measureTenTextSavesWalBytes(inlineChars);
    expect(finalDraft).toEqual({
      text: "a".repeat(11),
      attachments: [{ id: "att-big", data: "x".repeat(inlineChars) }],
    });
    expect(walBytes).toBeLessThan(256 * 1024);
  });

  it("avoids rewriting unchanged 5,000,000-char inline data across 10 text edits", async () => {
    const inlineChars = 5_000_000;
    const { walBytes, finalDraft } = await measureTenTextSavesWalBytes(inlineChars);
    expect(finalDraft).toEqual({
      text: "a".repeat(11),
      attachments: [{ id: "att-big", data: "x".repeat(inlineChars) }],
    });
    expect(walBytes).toBeLessThan(256 * 1024);
  });

  it("avoids WAL amplification when alternating 4093/4094 ASCII chars across 10 full and compact edits", async () => {
    const inlineChars = 5_000_000;
    const attachments = [{ id: "att-big", data: "x".repeat(inlineChars) }];

    // Full set() path alternating 4093/4094 ASCII chars (previously ~50.6 MB WAL).
    {
      const { store, dbPath } = await tempStore("composer-drafts-4093-full-");
      const drafts = new ComposerDrafts(store);
      await drafts.ready;
      await drafts.set("chat", { text: "a".repeat(4093), attachments, mcpTags: [] });
      await store.db.scope(async () => {
        await store.db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get();
        await store.db.exec("PRAGMA wal_autocheckpoint=0");
      });
      for (let i = 1; i <= 10; i++) {
        await drafts.set("chat", {
          text: "a".repeat(i % 2 === 1 ? 4094 : 4093),
          attachments,
          mcpTags: [],
        });
      }
      const walBytes = await fileSize(`${dbPath}-wal`);
      expect(walBytes).toBeLessThan(256 * 1024);
      const raw = await store.db
        .prepare(
          "SELECT draft_json, typeof(draft_json) AS kind FROM composer_drafts WHERE session_id='chat'",
        )
        .get();
      expect(raw?.kind).toBe("text");
      expect(JSON.parse(String(raw?.draft_json))).toEqual({
        text: "a".repeat(4093),
        attachments,
        mcpTags: [],
      });
    }

    // Compact patchText() path alternating 4093/4094 ASCII chars without 5MB JSON work.
    {
      const { store, dbPath } = await tempStore("composer-drafts-4093-compact-");
      const drafts = new ComposerDrafts(store);
      await drafts.ready;
      const base = await drafts.set("chat", { text: "a".repeat(4093), attachments, mcpTags: [] });
      expect(base.compactTextToken).toBeTruthy();
      await store.db.scope(async () => {
        await store.db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get();
        await store.db.exec("PRAGMA wal_autocheckpoint=0");
      });

      let largeStringifies = 0;
      let largeParses = 0;
      const origStringify = JSON.stringify;
      const origParse = JSON.parse;
      const stringifySpy = vi.spyOn(JSON, "stringify").mockImplementation(((...args: unknown[]) => {
        const out = (origStringify as (...a: unknown[]) => string)(...args);
        if (typeof out === "string" && out.length >= 1_000_000) largeStringifies += 1;
        return out;
      }) as typeof JSON.stringify);
      const parseSpy = vi.spyOn(JSON, "parse").mockImplementation(((...args: unknown[]) => {
        if (typeof args[0] === "string" && args[0].length >= 1_000_000) largeParses += 1;
        return (origParse as (...a: unknown[]) => unknown)(...args);
      }) as typeof JSON.parse);

      let token = base.compactTextToken!;
      try {
        for (let i = 1; i <= 10; i++) {
          const text = "a".repeat(i % 2 === 1 ? 4094 : 4093);
          const result = await drafts.patchText("chat", text, token);
          expect(result.applied).toBe(true);
          expect(result.compactTextToken).toBeTruthy();
          token = result.compactTextToken!;
        }
      } finally {
        stringifySpy.mockRestore();
        parseSpy.mockRestore();
      }

      expect({ largeStringifies, largeParses }).toEqual({ largeStringifies: 0, largeParses: 0 });
      const walBytes = await fileSize(`${dbPath}-wal`);
      expect(walBytes).toBeLessThan(256 * 1024);
      const raw = await store.db
        .prepare(
          "SELECT draft_json, typeof(draft_json) AS kind FROM composer_drafts WHERE session_id='chat'",
        )
        .get();
      expect(raw?.kind).toBe("text");
      expect(JSON.parse(String(raw?.draft_json))).toEqual({
        text: "a".repeat(4093),
        attachments,
        mcpTags: [],
      });
    }
  });

  it("reuses on-disk padding across cold restarts and avoids oscillation after crossing a growth boundary", async () => {
    const inlineChars = 1_385_600;
    const attachments = [{ id: "att-big", data: "x".repeat(inlineChars) }];
    const { store, dbPath } = await tempStore("composer-drafts-hysteresis-");
    const drafts1 = new ComposerDrafts(store);
    await drafts1.ready;
    await drafts1.set("chat", { text: "a".repeat(4093), attachments });
    await store.close();
    openStores.pop();

    const reopened = new HostStore(dbPath);
    openStores.push(reopened);
    await reopened.ready;
    const drafts2 = new ComposerDrafts(reopened);
    await drafts2.ready;
    await reopened.db.scope(async () => {
      await reopened.db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get();
      await reopened.db.exec("PRAGMA wal_autocheckpoint=0");
    });

    // Cold full set without calling list() first still reuses the existing on-disk padding.
    for (let i = 1; i <= 6; i++) {
      await drafts2.set("chat", { text: "a".repeat(i % 2 === 1 ? 4094 : 4093), attachments });
    }
    expect(await fileSize(`${dbPath}-wal`)).toBeLessThan(256 * 1024);

    // Grow past the initial 8 KiB headroom once, checkpoint, then oscillate across the boundary.
    await drafts2.set("chat", { text: "a".repeat(13_000), attachments });
    await reopened.db.scope(async () => {
      await reopened.db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get();
      await reopened.db.exec("PRAGMA wal_autocheckpoint=0");
    });
    for (let i = 1; i <= 10; i++) {
      await drafts2.set("chat", { text: "a".repeat(i % 2 === 1 ? 13_001 : 12_999), attachments });
    }
    expect(await fileSize(`${dbPath}-wal`)).toBeLessThan(256 * 1024);
    expect((await drafts2.list()).drafts[0]?.draft).toEqual({
      text: "a".repeat(12_999),
      attachments,
    });
  });
});

describe("composer draft recovery, ordering, and compatibility", () => {
  const bigData = "x".repeat(18_432);

  it("preserves multibyte edits, key order and byte limits for readers of the raw row", async () => {
    const { store } = await tempStore("composer-drafts-limit-");
    const drafts = new ComposerDrafts(store);
    const readRaw = async () => {
      const row = await store.db
        .prepare("SELECT draft_json FROM composer_drafts WHERE session_id=?")
        .get("chat");
      return String(row?.draft_json);
    };
    const text = 'İş 🚀 "ç"\n\u0000';
    const attachments = [{ id: "file", data: bigData }];
    for (const draft of [
      { text, attachments },
      { attachments, text },
    ]) {
      await drafts.set("chat", draft);
      const first = await readRaw();
      const edited = { ...draft, text: text + "🧪" };
      await drafts.set("chat", edited);
      const last = await readRaw();
      expect(Buffer.byteLength(first)).toBe(Buffer.byteLength(last));
      expect(JSON.stringify(JSON.parse(last))).toBe(JSON.stringify(edited));
    }
    const remaining =
      COMPOSER_DRAFT_MAX_BYTES - Buffer.byteLength(JSON.stringify({ text, attachments }));
    attachments[0]!.data += "x".repeat(remaining - 1);
    await drafts.set("chat", { text, attachments });
    expect(Buffer.byteLength(await readRaw())).toBe(COMPOSER_DRAFT_MAX_BYTES);
    await drafts.set("chat", { text: text + "!", attachments });
    await expect(drafts.set("chat", { text: text + "!!", attachments })).rejects.toThrow(
      "draft is too large",
    );
    expect(JSON.parse(await readRaw()).text).toBe(text + "!");
  });

  it("keeps the newest text and sort order across restarts and for legacy readers", async () => {
    const { store, dbPath } = await tempStore("composer-drafts-restart-");
    let clock = 100;
    const drafts = new ComposerDrafts(store, () => clock);
    const attachments = [{ id: "att-1", data: bigData }];

    await drafts.set("big-chat", { text: "v1", attachments, mcpTags: [] });
    clock = 200;
    await drafts.set("small-chat", { text: "newer-small" });
    clock = 300;
    await drafts.set("big-chat", {
      text: 'v2 "quoted" \\ \n 😀 \u0000 \ud800',
      attachments,
      mcpTags: [],
    });

    await store.close();
    openStores.pop();

    const reopened = new HostStore(dbPath);
    openStores.push(reopened);
    await reopened.ready;
    let clock2 = 400;
    const drafts2 = new ComposerDrafts(reopened, () => clock2);
    await drafts2.ready;

    const listed = await drafts2.list();
    expect(listed.drafts.map((row) => row.sessionId)).toEqual(["big-chat", "small-chat"]);
    expect(listed.drafts[0]?.draft).toEqual({
      text: 'v2 "quoted" \\ \n 😀 \u0000 \ud800',
      attachments,
      mcpTags: [],
    });

    clock2 = 500;
    await drafts2.set("big-chat", { text: "v3-after-restart", attachments, mcpTags: [] });
    clock2 = 600;
    await drafts2.set("big-chat", { attachments, mcpTags: [] });
    const withoutText = (await drafts2.list()).drafts[0]?.draft;
    expect(withoutText).toEqual({ attachments, mcpTags: [] });
    expect("text" in (withoutText ?? {})).toBe(false);

    clock2 = 700;
    await drafts2.set("big-chat", { text: "v4-restored", attachments, mcpTags: [] });
    expect((await drafts2.list()).drafts[0]?.draft).toEqual({
      text: "v4-restored",
      attachments,
      mcpTags: [],
    });

    // Base row in composer_drafts remains valid JSON with intact attachments for older Host readers.
    const rawBase = await reopened.db
      .prepare("SELECT draft_json FROM composer_drafts WHERE session_id='big-chat'")
      .get();
    expect(JSON.parse(String(rawBase?.draft_json))).toEqual({
      text: "v4-restored",
      attachments,
      mcpTags: [],
    });
  });

  it("preserves the 4-column composer_draft_write view and stays compatible with older writers and desktop import", async () => {
    const { store } = await tempStore("composer-drafts-compat-");
    // Seed a database matching the previous 4-column composer_draft_write schema.
    await store.db.exec(`
      CREATE TABLE composer_drafts (session_id TEXT PRIMARY KEY, draft_json TEXT NOT NULL, updated_at INTEGER NOT NULL);
      CREATE TABLE composer_draft_files (session_id TEXT PRIMARY KEY, ids TEXT);
      CREATE TABLE composer_draft_index_guard (session_id TEXT PRIMARY KEY) WITHOUT ROWID;
      CREATE VIEW composer_draft_write(session_id,draft_json,updated_at,ids) AS SELECT NULL,NULL,NULL,NULL WHERE 0;
      CREATE TRIGGER composer_draft_save INSTEAD OF INSERT ON composer_draft_write BEGIN
        INSERT INTO composer_draft_index_guard(session_id) VALUES(NEW.session_id);
        INSERT INTO composer_drafts(session_id,draft_json,updated_at) VALUES(NEW.session_id,NEW.draft_json,NEW.updated_at)
          ON CONFLICT(session_id) DO UPDATE SET draft_json=excluded.draft_json, updated_at=excluded.updated_at;
        INSERT INTO composer_draft_files(session_id,ids) VALUES(NEW.session_id,NEW.ids)
          ON CONFLICT(session_id) DO UPDATE SET ids=excluded.ids WHERE ids IS NOT excluded.ids;
        DELETE FROM composer_draft_index_guard WHERE session_id=NEW.session_id;
      END;
      INSERT INTO composer_drafts VALUES ('preexisting', '${JSON.stringify({ text: "old", attachments: [{ id: "pre", data: bigData }] })}', 10);
    `);

    const drafts = new ComposerDrafts(store);
    await drafts.ready;
    expect((await drafts.list()).drafts[0]?.draft).toEqual({
      text: "old",
      attachments: [{ id: "pre", data: bigData }],
    });

    const attachments = [{ id: "pre", data: bigData }];
    await drafts.set("preexisting", { text: "v1", attachments });
    await drafts.set("preexisting", { text: "v2-edited", attachments });
    // Desktop import (`INSERT OR IGNORE`) must not overwrite the existing Host draft.
    await store.db
      .prepare(
        "INSERT OR IGNORE INTO composer_drafts(session_id,draft_json,updated_at) VALUES(?,?,?)",
      )
      .run("preexisting", JSON.stringify({ text: "stale-desktop" }), 1);
    expect((await drafts.list()).drafts.find((r) => r.sessionId === "preexisting")?.draft).toEqual({
      text: "v2-edited",
      attachments,
    });

    // Previous 4-column composer_draft_write caller still works.
    await store.db
      .prepare(
        "INSERT INTO composer_draft_write(session_id,draft_json,updated_at,ids) VALUES(?,?,?,?)",
      )
      .run(
        "preexisting",
        JSON.stringify({ text: "from-4col", attachments: [{ id: "f4" }] }),
        50,
        '["f4"]',
      );
    expect((await drafts.list()).drafts.find((r) => r.sessionId === "preexisting")?.draft).toEqual({
      text: "from-4col",
      attachments: [{ id: "f4" }],
    });

    await drafts.set("preexisting", { text: "big-v1", attachments });
    await drafts.set("preexisting", { text: "big-v2", attachments });
    await store.db
      .prepare(
        "INSERT INTO composer_drafts(session_id,draft_json,updated_at) VALUES(?,?,?) ON CONFLICT(session_id) DO UPDATE SET draft_json=excluded.draft_json, updated_at=excluded.updated_at",
      )
      .run("preexisting", JSON.stringify({ text: "from-old-host", attachments: [] }), 90);
    expect((await drafts.list()).drafts.find((r) => r.sessionId === "preexisting")?.draft).toEqual({
      text: "from-old-host",
      attachments: [],
    });
    expect(
      (await drafts.list({ scope: "attachments" })).drafts.find(
        (r) => r.sessionId === "preexisting",
      )?.draft,
    ).toEqual({ attachments: [] });

    await drafts.set("preexisting", { text: "big-v3", attachments });
    expect((await drafts.list()).drafts.find((r) => r.sessionId === "preexisting")?.draft).toEqual({
      text: "big-v3",
      attachments,
    });
    expect(
      (await drafts.list({ scope: "attachments" })).drafts.find(
        (r) => r.sessionId === "preexisting",
      )?.draft,
    ).toEqual({ attachments: [{ id: "pre" }] });

    await drafts.clear("preexisting");
    expect(
      await store.db.prepare("SELECT COUNT(*) AS count FROM composer_draft_files").get(),
    ).toEqual({ count: 0 });
  });

  it("rolls back large drafts atomically when the index write fails", async () => {
    const { store } = await tempStore("composer-drafts-atomic-");
    const drafts = new ComposerDrafts(store);
    const a1 = [{ id: "a1", data: bigData }];
    const a2 = [{ id: "a2", data: bigData }];

    await drafts.set("chat", { text: "v1", attachments: a1 });
    await drafts.set("chat", { text: "v1-edited", attachments: a1 });

    await store.db.exec(`CREATE TRIGGER forbid_a2_index BEFORE UPDATE ON composer_draft_files
      WHEN OLD.session_id='chat'
      BEGIN SELECT RAISE(ABORT, 'blocked a2 index'); END;`);
    await expect(drafts.set("chat", { text: "v2", attachments: a2 })).rejects.toThrow(
      "blocked a2 index",
    );
    await store.db.exec("DROP TRIGGER forbid_a2_index");

    // Previous draft and index must remain intact after rollback.
    expect((await drafts.list()).drafts[0]?.draft).toEqual({
      text: "v1-edited",
      attachments: a1,
    });
    expect((await drafts.list({ scope: "attachments" })).drafts[0]?.draft).toEqual({
      attachments: [{ id: "a1" }],
    });

    await drafts.set("chat", { text: "tiny", attachments: [] });
    expect((await drafts.list()).drafts[0]?.draft).toEqual({ text: "tiny", attachments: [] });
  });

  it("stays compatible with attachment garbage collection without BLOBs or missed UUIDs", async () => {
    const { store } = await tempStore("composer-drafts-gc-");
    const drafts = new ComposerDrafts(store);
    await drafts.ready;

    const baseUuid = "11111111-1111-4111-8111-111111111111";
    const textUuid = "22222222-2222-4222-8222-222222222222";
    const orphanUuid = "33333333-3333-4333-8333-333333333333";

    await mkdir(store.attachmentDir, { recursive: true });
    for (const id of [baseUuid, textUuid, orphanUuid]) {
      await writeFile(join(store.attachmentDir, id), "payload");
    }

    const attachments = [{ id: baseUuid, data: bigData }];
    await drafts.set("chat", { text: "initial", attachments });
    await drafts.set("chat", { text: `mentions ${textUuid}`, attachments });

    const futureNow = Date.now() + 14 * 24 * 60 * 60 * 1000;
    const removed = await collectAttachmentGarbage(store, () => new Set(), futureNow);
    expect(removed).toEqual([orphanUuid]);
  });

  it("guards compact text updates across multibyte edits, growth, external writes, rollback, GC and downgrade schemas", async () => {
    const { store } = await tempStore("composer-drafts-compact-guards-");
    let clock = 1_000;
    const drafts = new ComposerDrafts(store, () => clock);
    await drafts.ready;

    const baseUuid = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const patchedUuid = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const orphanUuid = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    await mkdir(store.attachmentDir, { recursive: true });
    for (const id of [baseUuid, patchedUuid, orphanUuid]) {
      await writeFile(join(store.attachmentDir, id), "payload");
    }

    const attachments = [{ id: baseUuid, data: bigData }];
    const initial = await drafts.set("chat", { text: "v1", attachments, mcpTags: [] });
    expect(initial.compactTextToken).toBeTruthy();

    // Multibyte UTF-8, escapes, NUL, lone surrogate, and growth beyond initial headroom.
    clock = 2_000;
    const complexText = `İş 🚀 "ç"\n\u0000 \ud800 ${patchedUuid}`;
    const p1 = await drafts.patchText("chat", complexText, initial.compactTextToken!);
    expect(p1.applied).toBe(true);
    expect(p1.compactTextToken).toBeTruthy();

    clock = 3_000;
    const grownText = `${complexText} ${"g".repeat(12_000)}`;
    const p2 = await drafts.patchText("chat", grownText, p1.compactTextToken!);
    expect(p2.applied).toBe(true);
    expect(p2.compactTextToken).toBeTruthy();
    expect((await drafts.list()).drafts[0]?.draft).toEqual({
      text: grownText,
      attachments,
      mcpTags: [],
    });

    // Authoritative TEXT row keeps UUIDs visible to attachment GC with zero stale overlays.
    const futureNow = Date.now() + 14 * 24 * 60 * 60 * 1000;
    expect(await collectAttachmentGarbage(store, () => new Set(), futureNow)).toEqual([orphanUuid]);

    // Stale token, unknown session, and oversized text fail closed with applied: false.
    expect(await drafts.patchText("chat", "stale", initial.compactTextToken!)).toMatchObject({
      applied: false,
    });
    expect(await drafts.patchText("missing", "x", p2.compactTextToken!)).toMatchObject({
      applied: false,
    });
    expect(
      await drafts.patchText("chat", "z".repeat(COMPOSER_DRAFT_MAX_BYTES), p2.compactTextToken!),
    ).toMatchObject({ applied: false });

    // List issues fresh compact tokens for eligible rows.
    const listed = await drafts.list();
    const listToken = listed.compactTextTokens?.chat;
    expect(listToken).toBeTruthy();

    // Atomic rollback when guard cleanup fails leaves row and guard intact.
    await store.db
      .exec(`CREATE TRIGGER forbid_compact_guard_delete BEFORE DELETE ON composer_draft_index_guard
      BEGIN SELECT RAISE(ABORT, 'compact guard cleanup failed'); END;`);
    await expect(drafts.patchText("chat", "should-rollback", listToken!)).rejects.toThrow(
      "compact guard cleanup failed",
    );
    await store.db.exec("DROP TRIGGER forbid_compact_guard_delete");
    expect(
      await store.db.prepare("SELECT COUNT(*) AS count FROM composer_draft_index_guard").get(),
    ).toEqual({ count: 0 });
    expect((await drafts.list()).drafts[0]?.draft.text).toBe(grownText);

    // External direct SQL modification invalidates compact update without corrupting row.
    const afterRollbackToken = (await drafts.list()).compactTextTokens?.chat;
    if (!afterRollbackToken) throw new Error("Missing compact token after rollback");
    await store.db
      .prepare("UPDATE composer_drafts SET draft_json=?, updated_at=? WHERE session_id='chat'")
      .run(JSON.stringify({ text: "external", attachments: [] }), 9_999);
    expect(await drafts.patchText("chat", "should-miss", afterRollbackToken)).toMatchObject({
      applied: false,
    });
    expect((await drafts.list()).drafts[0]?.draft).toEqual({ text: "external", attachments: [] });

    // Missing composer_draft_files row invalidates compact update too.
    const reseeded = await drafts.set("chat", { text: "reseeded", attachments });
    await store.db.exec("DELETE FROM composer_draft_files WHERE session_id='chat'");
    expect(await drafts.patchText("chat", "no-index", reseeded.compactTextToken!)).toMatchObject({
      applied: false,
    });

    // Downgrade schema compatibility: older Host strict schema rejects textPatch cleanly,
    // while current schema accepts both full draft and textPatch.
    const legacyStrictSchema = z.strictObject({
      sessionId: IdentifierSchema,
      draft: JsonObjectSchema,
    });
    const compactWire = {
      sessionId: "chat",
      textPatch: { text: "next", baseToken: "cdt:abc:1" },
    };
    expect(legacyStrictSchema.safeParse(compactWire).success).toBe(false);
    expect(ComposerDraftsSetParamsSchema.safeParse(compactWire).success).toBe(true);
  });
});
