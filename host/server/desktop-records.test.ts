import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EDITOR_DRAFT_CONFLICT } from "../../src/shared/model/host-contracts/editor-drafts";
import { AssistantDraftBackups } from "../drafts/assistant-draft-backups";
import { ComposerDrafts } from "../drafts/composer-drafts";
import { EditorDrafts } from "../editor-drafts/editor-drafts";
import { OrchestrationRuns } from "../orchestration/run-state";
import { ReminderDelivery } from "../reminders/reminder-delivery";
import { SessionReminders } from "../reminders/session-reminders";
import { HostStore } from "../store";
import { handleDesktopRecordsRpc } from "./rpc-desktop-records";

const stores: HostStore[] = [];
afterEach(async () => {
  for (const store of stores.splice(0)) await store.close();
});
function memoryStore() {
  const store = new HostStore(":memory:");
  stores.push(store);
  return store;
}

describe("assistant draft backups", () => {
  it("pages newest first, keeps each text once and never mixes conversations", async () => {
    const backups = new AssistantDraftBackups(memoryStore());
    const room = { environmentId: "room", threadId: "t1" };
    for (let index = 0; index < 34; index++)
      await backups.save({ ...room, text: `draft ${index}`, savedAt: index });
    await backups.save({ ...room, text: "draft 0", savedAt: 99 });
    const first = await backups.list(room);
    expect(first.backups).toHaveLength(32);
    expect(first.backups[0].savedAt).toBe(99);
    const rest = await backups.list({ ...room, before: first.next });
    expect(rest.backups.map((row) => row.savedAt)).toEqual([2, 1]);
    expect(rest.next).toBeUndefined();
    const other = { ...room, environmentId: "elsewhere" };
    expect((await backups.list(other)).backups).toEqual([]);
    await expect(backups.read({ ...other, hash: first.backups[0].hash })).rejects.toThrow();
    expect((await backups.read({ ...room, hash: first.backups[0].hash })).text).toBe("draft 0");
    // An import never replaces what the Host holds.
    expect(await backups.adopt({ ...room, text: "draft 0", savedAt: null })).toBe(false);
  });
});

describe("composer drafts", () => {
  it("indexes the saved attachment even if serialization changes the input object", async () => {
    const drafts = new ComposerDrafts(memoryStore());
    await drafts.set("chat", {
      attachments: [{ id: "saved" }],
      get text() {
        this.attachments = [];
        return "changed";
      },
    });
    const inventory = await drafts.list({ scope: "attachments" });
    expect(inventory.drafts[0]?.draft).toEqual({ attachments: [{ id: "saved" }] });
  });

  it("rolls back the draft and index together if guard removal fails", async () => {
    const store = memoryStore();
    const drafts = new ComposerDrafts(store);
    await drafts.ready;
    await store.db
      .exec(`CREATE TRIGGER forbid_guard_cleanup BEFORE DELETE ON composer_draft_index_guard
      BEGIN SELECT RAISE(ABORT,'guard cleanup failed'); END;`);
    await expect(drafts.set("chat", { attachments: [{ id: "new" }] })).rejects.toThrow(
      "guard cleanup failed",
    );
    expect((await drafts.list()).drafts).toEqual([]);
    expect(
      await store.db.prepare("SELECT COUNT(*) AS count FROM composer_draft_index_guard").get(),
    ).toEqual({ count: 0 });
  });

  it("does not rewrite the attachment index on text-only autosaves", async () => {
    const store = memoryStore();
    const drafts = new ComposerDrafts(store);
    const attachments = [{ id: "kept", data: "x".repeat(64_000) }];
    await drafts.set("chat", { text: "first", attachments });
    await store.db.exec(`CREATE TRIGGER forbid_file_delete BEFORE DELETE ON composer_draft_files
      BEGIN SELECT RAISE(ABORT,'unexpected index delete'); END;
      CREATE TRIGGER forbid_file_update BEFORE UPDATE ON composer_draft_files
      BEGIN SELECT RAISE(ABORT,'unexpected index update'); END;
      CREATE TRIGGER require_index_guard AFTER UPDATE ON composer_drafts
      BEGIN
        SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM composer_draft_index_guard)
          THEN RAISE(ABORT,'normal write should bypass json trigger') END;
      END;`);
    const second = await drafts.set("chat", { text: "second", attachments });
    expect(second.compactTextToken).toBeTruthy();
    const patched = await drafts.patchText("chat", "second-compact", second.compactTextToken!);
    expect(patched.applied).toBe(true);
    expect((await drafts.list()).drafts[0]?.draft).toEqual({
      text: "second-compact",
      attachments,
    });
    // A non-text metadata edit still updates composer_drafts under the guard without touching composer_draft_files.
    await drafts.set("chat", { text: "third", mode: "save", attachments });
    expect((await drafts.list()).drafts[0]?.draft).toEqual({
      text: "third",
      mode: "save",
      attachments,
    });
    expect(
      await store.db.prepare("SELECT COUNT(*) AS count FROM composer_draft_index_guard").get(),
    ).toEqual({ count: 0 });
  });

  it("dispatches guarded compact textPatch updates and stale fallbacks over desktop-records RPC", async () => {
    const store = memoryStore();
    const drafts = new ComposerDrafts(store);
    const dependencies = {
      composerDrafts: drafts,
      engine: { store },
    } as unknown as Parameters<typeof handleDesktopRecordsRpc>[0];
    const callRpc = async (method: string, params: Record<string, unknown> = {}) => {
      const request = {
        input: { method },
        params,
        domainContext: { authorized: () => true },
        result: undefined as unknown,
      };
      await handleDesktopRecordsRpc(
        dependencies,
        request as unknown as Parameters<typeof handleDesktopRecordsRpc>[1],
      );
      return request.result;
    };

    const attachments = [{ id: "img-1", data: "A".repeat(32_000) }];
    const saved = (await callRpc("composerDrafts.set", {
      sessionId: "s1",
      draft: { text: "initial", attachments, mcpTags: [] },
    })) as { revision: number; compactTextToken?: string };
    expect(saved.compactTextToken).toBeTruthy();

    const patched = (await callRpc("composerDrafts.set", {
      sessionId: "s1",
      textPatch: { text: "patched over rpc", baseToken: saved.compactTextToken! },
    })) as { revision: number; applied?: boolean; compactTextToken?: string };
    expect(patched.applied).toBe(true);
    expect(patched.compactTextToken).toBeTruthy();
    expect(patched.revision).toBeGreaterThan(saved.revision);

    const stale = (await callRpc("composerDrafts.set", {
      sessionId: "s1",
      textPatch: { text: "stale token", baseToken: saved.compactTextToken! },
    })) as { revision: number; applied?: boolean };
    expect(stale.applied).toBe(false);

    const listed = (await callRpc("composerDrafts.list")) as {
      drafts: { sessionId: string; draft: Record<string, unknown> }[];
      compactTextTokens?: Record<string, string>;
    };
    expect(listed.drafts).toEqual([
      { sessionId: "s1", draft: { text: "patched over rpc", attachments, mcpTags: [] } },
    ]);
    expect(listed.compactTextTokens?.s1).toBeTruthy();
  });

  it("upgrades legacy unguarded triggers, preserves atomicity, handles exotic drafts and older-host writes", async () => {
    const root = await mkdtemp(join(tmpdir(), "composer-drafts-upgrade-"));
    const dbPath = join(root, "host.db");
    try {
      // Simulate a database created by the previous build with unguarded triggers.
      const legacy = new HostStore(dbPath);
      try {
        await legacy.ready;
        await legacy.db.exec(`
          CREATE TABLE composer_drafts (session_id TEXT PRIMARY KEY, draft_json TEXT NOT NULL, updated_at INTEGER NOT NULL);
          CREATE TABLE composer_draft_files (session_id TEXT PRIMARY KEY, ids TEXT);
          CREATE TRIGGER composer_draft_insert AFTER INSERT ON composer_drafts BEGIN
            INSERT INTO composer_draft_files(session_id,ids) VALUES(NEW.session_id,'[]')
              ON CONFLICT(session_id) DO UPDATE SET ids=excluded.ids WHERE ids IS NOT excluded.ids;
          END;
          CREATE TRIGGER composer_draft_update AFTER UPDATE OF session_id,draft_json ON composer_drafts BEGIN
            INSERT INTO composer_draft_files(session_id,ids) VALUES(NEW.session_id,'[]')
              ON CONFLICT(session_id) DO UPDATE SET ids=excluded.ids WHERE ids IS NOT excluded.ids;
          END;
          CREATE TRIGGER composer_draft_delete AFTER DELETE ON composer_drafts BEGIN
            DELETE FROM composer_draft_files WHERE session_id=OLD.session_id;
          END;
          INSERT INTO composer_drafts VALUES ('legacy','{"attachments":[{"id":"from-legacy"}]}',1);
        `);
        await legacy.db.exec("DELETE FROM composer_draft_files");
      } finally {
        await legacy.close();
      }

      const store = new HostStore(dbPath);
      try {
        const drafts = new ComposerDrafts(store);
        await drafts.ready;
        const triggers = await store.db
          .prepare(
            "SELECT name, sql FROM sqlite_master WHERE type='trigger' AND name IN ('composer_draft_insert','composer_draft_update') ORDER BY name",
          )
          .all();
        expect(triggers).toHaveLength(2);
        for (const trigger of triggers) {
          expect(String(trigger.sql)).toContain("composer_draft_index_guard");
        }
        const inventory = async () => (await drafts.list({ scope: "attachments" })).drafts;
        expect(await inventory()).toEqual([
          { sessionId: "legacy", draft: { attachments: [{ id: "from-legacy" }] } },
        ]);

        // Reopening leaves up-to-date triggers intact.
        const secondInstance = new ComposerDrafts(store);
        await secondInstance.ready;
        expect(
          await store.db
            .prepare(
              "SELECT name, sql FROM sqlite_master WHERE type='trigger' AND name IN ('composer_draft_insert','composer_draft_update') ORDER BY name",
            )
            .all(),
        ).toEqual(triggers);

        // Normal set with undefined attachments, plain attachments, and custom toJSON.
        await drafts.set("undef", { text: "plain", attachments: undefined });
        expect((await inventory()).find((row) => row.sessionId === "undef")?.draft).toEqual({
          attachments: [],
        });
        await drafts.set("custom-json", {
          toJSON: () => ({ attachments: [{ id: "from-tojson" }] }),
        } as unknown as Record<string, unknown>);
        expect((await inventory()).find((row) => row.sessionId === "custom-json")?.draft).toEqual({
          attachments: [{ id: "from-tojson" }],
        });
        // Non-enumerable and inherited attachments are omitted by JSON.stringify.
        const inherited = Object.create({ attachments: [{ id: "proto" }] }) as Record<
          string,
          unknown
        >;
        Object.defineProperty(inherited, "hidden", { value: 1, enumerable: false });
        await drafts.set("inherited", inherited);
        expect((await inventory()).find((row) => row.sessionId === "inherited")?.draft).toEqual({
          attachments: [],
        });

        // Atomic rollback when index update fails leaves draft, index, and guard clean.
        await drafts.set("atomic", { text: "v1", attachments: [{ id: "a1" }] });
        await store.db
          .exec(`CREATE TRIGGER forbid_atomic_update BEFORE UPDATE ON composer_draft_files
          WHEN OLD.session_id='atomic'
          BEGIN SELECT RAISE(ABORT,'blocked index update'); END;`);
        await expect(
          drafts.set("atomic", { text: "v2", attachments: [{ id: "a2" }] }),
        ).rejects.toThrow("blocked index update");
        await store.db.exec("DROP TRIGGER forbid_atomic_update");
        expect(
          (await drafts.list()).drafts.find((row) => row.sessionId === "atomic")?.draft,
        ).toEqual({ text: "v1", attachments: [{ id: "a1" }] });
        expect((await inventory()).find((row) => row.sessionId === "atomic")?.draft).toEqual({
          attachments: [{ id: "a1" }],
        });
        expect(
          await store.db.prepare("SELECT COUNT(*) AS count FROM composer_draft_index_guard").get(),
        ).toEqual({ count: 0 });

        // Simulate an older Host after downgrade writing directly to composer_drafts without
        // touching composer_draft_files or composer_draft_index_guard.
        await store.db
          .prepare(
            "INSERT INTO composer_drafts(session_id,draft_json,updated_at) VALUES(?,?,?) ON CONFLICT(session_id) DO UPDATE SET draft_json=excluded.draft_json, updated_at=excluded.updated_at",
          )
          .run(
            "atomic",
            JSON.stringify({ text: "downgraded", attachments: [{ id: "old-host" }] }),
            99,
          );
        expect((await inventory()).find((row) => row.sessionId === "atomic")?.draft).toEqual({
          attachments: [{ id: "old-host" }],
        });
        await store.db.prepare("DELETE FROM composer_drafts WHERE session_id='atomic'").run();
        expect((await inventory()).find((row) => row.sessionId === "atomic")).toBeUndefined();

        // Corrupt or unknown attachment shapes written via drafts.set() must block claim release.
        const sparse: unknown[] = [];
        sparse[1] = { id: "after-hole" };
        for (const badDraft of [
          { attachments: null },
          { attachments: "invalid" },
          { attachments: [null] },
          { attachments: [{}] },
          { attachments: [{ id: "" }] },
          { attachments: [{ id: 123 }] },
          { attachments: sparse },
        ]) {
          await drafts.set("bad-shape", badDraft as Record<string, unknown>);
          await expect(inventory()).rejects.toThrow("Invalid saved attachment inventory");
        }
        await drafts.clear("bad-shape");
        expect(await inventory()).not.toHaveLength(0);
      } finally {
        await store.close();
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("indexes existing and imported attachment references and fails closed on corrupt inventory", async () => {
    const store = memoryStore();
    await store.ready;
    await store.db
      .exec(`CREATE TABLE composer_drafts(session_id TEXT PRIMARY KEY,draft_json TEXT NOT NULL,updated_at INTEGER NOT NULL);
      INSERT INTO composer_drafts VALUES ('old','{"attachments":[{"id":"kept"}]}',1)`);
    const drafts = new ComposerDrafts(store);
    await drafts.ready;
    const inventory = async () => (await drafts.list({ scope: "attachments" })).drafts;
    expect(await inventory()).toEqual([
      { sessionId: "old", draft: { attachments: [{ id: "kept" }] } },
    ]);
    await store.db
      .exec(`INSERT OR IGNORE INTO composer_drafts VALUES ('imported','{"attachments":[{"id":"extra"}]}',2);
      UPDATE composer_drafts SET draft_json='{"attachments":[]}' WHERE session_id='old'`);
    expect(await inventory()).toHaveLength(2);
    expect((await inventory()).find((row) => row.sessionId === "old")?.draft.attachments).toEqual(
      [],
    );
    await drafts.clear("old");
    expect(await inventory()).toEqual([
      { sessionId: "imported", draft: { attachments: [{ id: "extra" }] } },
    ]);
    await store.db.exec("DELETE FROM composer_draft_files");
    await expect(inventory()).rejects.toThrow("Invalid saved attachment inventory");
    await store.db.exec("UPDATE composer_drafts SET draft_json='{'");
    await expect(inventory()).rejects.toThrow("Invalid saved attachment inventory");
  });
  it("keeps unrelated draft bytes out of relay, presence and attachment reads", async () => {
    const store = memoryStore();
    const drafts = new ComposerDrafts(store);
    const file = { id: "image", data: "x".repeat(200000) };
    await drafts.set("other", { attachments: [file] });
    await drafts.set("shell", { text: "saved", attachments: [{ id: "pdf" }] });
    await drafts.set("unsent:relay-a:shell", { relay: { text: "held" } });
    expect((await drafts.list({ scope: "unsent" })).drafts).toEqual([
      { sessionId: "unsent:relay-a:shell", draft: { relay: { text: "held" } } },
    ]);
    expect((await drafts.list({ scope: "ids" })).drafts.map((r) => r.draft)).toEqual([{}, {}, {}]);
    const scoped = await drafts.list({ scope: "attachments", sessionId: "shell" });
    expect(scoped.drafts.map((r) => r.sessionId).sort()).toEqual(["shell", "unsent:relay-a:shell"]);
    expect(scoped.drafts.find((r) => r.sessionId === "shell")?.draft).toEqual({
      attachments: [{ id: "pdf" }],
    });
    const global = await drafts.list({ scope: "attachments" });
    expect(global.drafts.find((r) => r.sessionId === "other")?.draft).toEqual({
      attachments: [{ id: "image" }],
    });
    await drafts.set("other", { attachments: "invalid" });
    await expect(drafts.list({ scope: "attachments" })).rejects.toThrow();
    const plan = await store.db
      .prepare(
        "EXPLAIN QUERY PLAN SELECT session_id,draft_json FROM composer_drafts ORDER BY updated_at DESC",
      )
      .all();
    expect(plan.some((row) => String(row.detail).includes("TEMP B-TREE"))).toBe(false);
  });
  it("lists newest first, replaces per conversation, clears and moves the revision", async () => {
    let clock = 100;
    const drafts = new ComposerDrafts(memoryStore(), () => clock);
    const start = drafts.revision;
    expect((await drafts.set("a", { text: "one" })).revision).toBe(start + 1);
    clock = 200;
    await drafts.set("b", { text: "two" });
    clock = 300;
    await drafts.set("a", { text: "again" });
    const listed = await drafts.list();
    expect(listed.drafts).toEqual([
      { sessionId: "a", draft: { text: "again" } },
      { sessionId: "b", draft: { text: "two" } },
    ]);
    expect(listed.revision).toBe(start + 3);
    expect((await drafts.clear("a")).revision).toBe(start + 4);
    expect((await drafts.list()).drafts.map((entry) => entry.sessionId)).toEqual(["b"]);
  });

  it("refuses an oversized draft and skips an unreadable row", async () => {
    const store = memoryStore();
    const drafts = new ComposerDrafts(store);
    await expect(drafts.set("big", { text: "x".repeat(8_000_001) })).rejects.toThrow(
      "draft is too large",
    );
    await drafts.set("ok", { text: "fine" });
    await store.db
      .prepare("INSERT INTO composer_drafts(session_id,draft_json,updated_at) VALUES('bad','{',?)")
      .run(Date.now() + 1000);
    expect((await drafts.list()).drafts.map((entry) => entry.sessionId)).toEqual(["ok"]);
  });

  it("reads the full draft list without a SQLite temp B-tree sort and keeps narrow scopes narrow", async () => {
    const store = memoryStore();
    let clock = 100;
    const drafts = new ComposerDrafts(store, () => clock);
    await drafts.set("older", {
      text: "first",
      attachments: [{ id: "a", data: "x".repeat(4096) }],
    });
    clock = 200;
    await drafts.set("newer", { text: "second" });
    clock = 150;
    await drafts.set("unsent:relay-1", { text: "held" });

    // Remove the updated_at index so any SQL ORDER BY updated_at would spill to a temp B-tree.
    await store.db.exec("DROP INDEX IF EXISTS composer_drafts_updated");

    const captureSql = async (run: () => Promise<unknown>): Promise<string[]> => {
      const prepared: string[] = [];
      const originalPrepare = store.db.prepare.bind(store.db);
      const spy = vi.spyOn(store.db, "prepare").mockImplementation((sql: string) => {
        prepared.push(sql);
        return originalPrepare(sql);
      });
      try {
        await run();
      } finally {
        spy.mockRestore();
      }
      return prepared;
    };

    const explain = async (sql: string) =>
      (await store.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all()).map((row) => String(row.detail));

    const fullQueries = await captureSql(() => drafts.list());
    expect(fullQueries).toHaveLength(1);
    const fullPlan = await explain(fullQueries[0]!);
    expect(fullPlan.some((detail) => detail.includes("TEMP B-TREE"))).toBe(false);
    expect((await drafts.list()).drafts.map((entry) => entry.sessionId)).toEqual([
      "newer",
      "unsent:relay-1",
      "older",
    ]);

    const unsentQueries = await captureSql(() => drafts.list({ scope: "unsent" }));
    expect(unsentQueries).toHaveLength(1);
    const unsentPlan = await explain(unsentQueries[0]!);
    expect(unsentPlan.some((detail) => detail.includes("TEMP B-TREE"))).toBe(false);
    expect(unsentPlan.some((detail) => detail.includes("SEARCH composer_drafts"))).toBe(true);

    const idsQueries = await captureSql(() => drafts.list({ scope: "ids" }));
    expect(idsQueries).toHaveLength(1);
    expect(idsQueries[0]).not.toContain("draft_json");
    const idsPlan = await explain(idsQueries[0]!);
    expect(idsPlan.some((detail) => detail.includes("TEMP B-TREE"))).toBe(false);
    expect(idsPlan.some((detail) => detail.includes("COVERING INDEX"))).toBe(true);

    const attachmentQueries = await captureSql(() => drafts.list({ scope: "attachments" }));
    expect(attachmentQueries).toHaveLength(1);
    expect(attachmentQueries[0]).not.toContain("draft_json");
    const attachmentPlan = await explain(attachmentQueries[0]!);
    expect(attachmentPlan.some((detail) => detail.includes("TEMP B-TREE"))).toBe(false);
  });

  it("sorts full and unsent drafts stably by timestamp and handles ties and malformed rows", async () => {
    const store = memoryStore();
    const drafts = new ComposerDrafts(store);
    await drafts.ready;
    const insertRaw = (sessionId: string, draftJson: string, updatedAt: number | string) =>
      store.db
        .prepare("INSERT INTO composer_drafts(session_id,draft_json,updated_at) VALUES(?,?,?)")
        .run(sessionId, draftJson, updatedAt);

    // Place malformed timestamps between older and newer rows so a NaN comparator breaks order.
    await insertRaw("old-1", JSON.stringify({ text: "old-1" }), 100);
    await insertRaw("bad-ts-text", JSON.stringify({ text: "bad-ts-text" }), "not-a-timestamp");
    await insertRaw("tie-first", JSON.stringify({ text: "tie-first" }), 200);
    await insertRaw("bad-ts-empty", JSON.stringify({ text: "bad-ts-empty" }), "");
    await insertRaw("tie-second", JSON.stringify({ text: "tie-second" }), 200);
    await insertRaw("old-2", JSON.stringify({ text: "old-2" }), 100);
    await insertRaw("bad-json", "{", 999);
    await insertRaw("array-json", "[1,2]", 998);
    await insertRaw("null-json", "null", 997);
    await insertRaw("newest", JSON.stringify({ text: "newest" }), 300);
    await store.db.exec(
      `INSERT INTO composer_drafts(session_id,draft_json,updated_at) VALUES('bad-ts-inf','{"text":"inf"}',9e999)`,
    );

    expect((await drafts.list()).drafts.map((entry) => entry.sessionId)).toEqual([
      "newest",
      "tie-first",
      "tie-second",
      "old-1",
      "old-2",
      "bad-ts-text",
      "bad-ts-empty",
      "bad-ts-inf",
    ]);

    // Exercise unsent scope with ties, malformed timestamps in PK order, and malformed bodies.
    await insertRaw("unsent:a", JSON.stringify({ text: "u-old" }), 100);
    await insertRaw("unsent:b", JSON.stringify({ text: "u-bad-ts" }), "not-a-timestamp");
    await insertRaw("unsent:c", JSON.stringify({ text: "u-tie-1" }), 200);
    await insertRaw("unsent:d", JSON.stringify({ text: "u-tie-2" }), 200);
    await insertRaw("unsent:e", "[1]", 999);
    await insertRaw("unsent:f", "{", 998);
    await insertRaw("unsent:z", JSON.stringify({ text: "u-newest" }), 300);

    expect((await drafts.list({ scope: "unsent" })).drafts.map((entry) => entry.sessionId)).toEqual(
      ["unsent:z", "unsent:c", "unsent:d", "unsent:a", "unsent:b"],
    );
  });
});

describe("editor drafts", () => {
  const payload = (revision: number, text = "body") => ({
    documentId: "doc-1",
    path: "/work/a.ts",
    text,
    eol: "lf" as const,
    diskBaseline: "base",
    revision,
  });

  it("reads committed editor drafts beside unrelated writers and preserves draft write order", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bycoda-editor-reads-"));
    const store = new HostStore(join(dir, "host.db"));
    try {
      await store.ready;
      const drafts = new EditorDrafts(store);
      await drafts.put({ ...payload(1), expectedRevision: null });
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const held = store.db.scope(() => {
        entered.resolve();
        return release.promise;
      });
      await entered.promise;
      const writer = vi.spyOn(store.db, "scope").mockRejectedValue(new Error("Unexpected writer"));
      try {
        expect(await drafts.read("doc-1")).toEqual(payload(1));
        expect((await drafts.inventory()).drafts).toMatchObject([{ revision: 1 }]);
        expect(writer).not.toHaveBeenCalled();
        for (const read of [() => drafts.read("doc-1"), () => drafts.inventory()]) {
          await expect(
            store.db.withAuthorization(
              async () => false,
              async () => {
                await read();
              },
            ),
          ).rejects.toMatchObject({ name: "RequestAuthorizationError" });
        }
      } finally {
        writer.mockRestore();
        release.resolve();
        await held;
      }
      const [, saved, inventory] = await Promise.all([
        drafts.put({ ...payload(2, "changed"), expectedRevision: 1 }),
        drafts.read("doc-1"),
        drafts.inventory(),
      ]);
      expect(saved).toEqual(payload(2, "changed"));
      expect(inventory.drafts).toMatchObject([{ revision: 2 }]);
    } finally {
      await store.close();
      await rm(dir, { recursive: true, force: true, maxRetries: 3 });
    }
  });

  it("writes with an expected revision, reads back and refuses a stale writer", async () => {
    const drafts = new EditorDrafts(memoryStore());
    const receipt = await drafts.put({ ...payload(1), expectedRevision: null });
    expect(receipt).toMatchObject({ documentId: "doc-1", revision: 1 });
    expect(await drafts.read("doc-1")).toEqual(payload(1));
    await expect(drafts.put({ ...payload(2), expectedRevision: null })).rejects.toThrow(
      EDITOR_DRAFT_CONFLICT,
    );
    await expect(drafts.put({ ...payload(1, "other"), expectedRevision: 1 })).rejects.toThrow(
      "revision must increase",
    );
    await drafts.put({ ...payload(2, "next"), expectedRevision: 1 });
    expect((await drafts.read("doc-1"))?.text).toBe("next");
  });

  it("hides a recovery offer from the inventory until the next write and clears by revision", async () => {
    const drafts = new EditorDrafts(memoryStore());
    const { payloadDigest } = await drafts.put({ ...payload(3), expectedRevision: null });
    expect((await drafts.inventory()).drafts).toHaveLength(1);
    expect(await drafts.hide("doc-1", 2, payloadDigest)).toEqual({ hidden: false });
    // The same revision number with other text is another draft.
    expect(await drafts.hide("doc-1", 3, "0".repeat(64))).toEqual({ hidden: false });
    expect(await drafts.hide("doc-1", 3, payloadDigest)).toEqual({ hidden: true });
    expect((await drafts.inventory()).drafts).toHaveLength(0);
    const saved = await drafts.put({ ...payload(4), expectedRevision: 3 });
    expect((await drafts.inventory()).drafts).toHaveLength(1);
    // A save of an older revision must not drop newer unsaved text.
    expect(await drafts.clear("doc-1", 3, payloadDigest)).toEqual({ cleared: false });
    // Nor text whose revisions started again after another window saved.
    expect(await drafts.clear("doc-1", 4, payloadDigest)).toEqual({ cleared: false });
    expect(await drafts.clear("doc-1", 5, saved.payloadDigest)).toEqual({ cleared: false });
    expect(await drafts.clear("doc-1", 4, saved.payloadDigest)).toEqual({ cleared: true });
    expect(await drafts.read("doc-1")).toBeNull();
  });

  it("lists which drafts differ from their file, and an unreadable one as unsaved", async () => {
    const store = memoryStore();
    const drafts = new EditorDrafts(store);
    const unsaved = async () =>
      (await drafts.inventory()).drafts.map(
        (row) => row.serializedTextDigest !== row.baselineDigest,
      );
    await drafts.put({ ...payload(1, "base"), expectedRevision: null });
    expect(await unsaved()).toEqual([false]);
    await drafts.put({ ...payload(2), expectedRevision: 1 });
    expect(await unsaved()).toEqual([true]);
    await store.db.prepare("UPDATE editor_drafts SET payload_json='{'").run();
    expect(await unsaved()).toEqual([true]);
  });

  it("lists hidden drafts separately, enforces count and byte caps, refuses stale clear and reclaims capacity on confirmed clear", async () => {
    const store = memoryStore();
    const drafts = new EditorDrafts(store);
    const visible = await drafts.put({ ...payload(1, "visible draft"), expectedRevision: null });

    // Fill the remaining 1023 record slots with hidden drafts to reach EDITOR_DRAFT_MAX_RECORDS (1024).
    const hiddenDigest = "a".repeat(64);
    await store.transaction(async () => {
      const insert = store.db.prepare(
        "INSERT INTO editor_drafts(document_id,path,payload_json,revision,payload_digest,bytes,hidden,updated_at) VALUES(?,?,?,?,?,?,1,?)",
      );
      for (let i = 0; i < 1023; i++) {
        const docId = `hidden-count-${i}`;
        const raw = JSON.stringify({ ...payload(1, `hidden ${i}`), documentId: docId });
        await insert.run(docId, `/work/${docId}.ts`, raw, 1, hiddenDigest, 128, 1000 + i);
      }
    });

    // Ordinary inventory keeps only visible rows; hidden inventory lists hidden rows separately.
    expect((await drafts.inventory()).drafts.map((entry) => entry.documentId)).toEqual(["doc-1"]);
    const hiddenList = (await drafts.inventory({ hidden: true })).drafts;
    expect(hiddenList).toHaveLength(1023);
    expect(hiddenList.some((entry) => entry.documentId === "doc-1")).toBe(false);

    // Count cap blocks a new document without silently evicting hidden drafts.
    await expect(
      drafts.put({ ...payload(1, "overflow"), documentId: "doc-new", expectedRevision: null }),
    ).rejects.toThrow("too many editor drafts");
    expect((await drafts.inventory({ hidden: true })).drafts).toHaveLength(1023);

    // Stale revision or digest is refused and leaves the hidden draft untouched.
    const victim = hiddenList[0]!;
    expect(
      await drafts.clear(victim.documentId, victim.revision + 1, victim.payloadDigest),
    ).toEqual({ cleared: false });
    expect(await drafts.clear(victim.documentId, victim.revision, "0".repeat(64))).toEqual({
      cleared: false,
    });
    expect(await drafts.read(victim.documentId)).not.toBeNull();

    // Confirmed exact clear reclaims a slot so a new draft succeeds while the visible row stays intact.
    expect(await drafts.clear(victim.documentId, victim.revision, victim.payloadDigest)).toEqual({
      cleared: true,
    });
    await drafts.put({
      ...payload(1, "after-reclaim"),
      documentId: "doc-new",
      expectedRevision: null,
    });
    expect((await drafts.read("doc-new"))?.text).toBe("after-reclaim");
    expect((await drafts.read("doc-1"))?.text).toBe("visible draft");
    expect(
      (await drafts.inventory()).drafts.map((entry) => ({
        id: entry.documentId,
        digest: entry.payloadDigest,
      })),
    ).toContainEqual({ id: "doc-1", digest: visible.payloadDigest });

    // Byte cap (64 MiB) held by a hidden draft blocks a new put until explicitly cleared.
    const byteStore = memoryStore();
    const byteDrafts = new EditorDrafts(byteStore);
    await byteDrafts.put({ ...payload(1, "keep visible"), expectedRevision: null });
    const bigRaw = JSON.stringify({ ...payload(1, "big hidden"), documentId: "hidden-bytes" });
    await byteStore.db
      .prepare(
        "INSERT INTO editor_drafts(document_id,path,payload_json,revision,payload_digest,bytes,hidden,updated_at) VALUES(?,?,?,?,?,?,1,?)",
      )
      .run("hidden-bytes", "/work/big.ts", bigRaw, 2, "b".repeat(64), 64 * 1024 * 1024, 2000);
    await expect(
      byteDrafts.put({
        ...payload(1, "needs space"),
        documentId: "doc-byte-new",
        expectedRevision: null,
      }),
    ).rejects.toThrow("editor drafts are too large");
    expect(await byteDrafts.clear("hidden-bytes", 2, "b".repeat(64))).toEqual({ cleared: true });
    await byteDrafts.put({
      ...payload(1, "fits now"),
      documentId: "doc-byte-new",
      expectedRevision: null,
    });
    expect((await byteDrafts.read("doc-byte-new"))?.text).toBe("fits now");
    expect((await byteDrafts.read("doc-1"))?.text).toBe("keep visible");
  });
});

describe("reminders and their delivery timer", () => {
  it("reports a due reminder once, and setting it again re-arms it", async () => {
    let clock = 1_000;
    const reminders = new SessionReminders(memoryStore(), () => clock);
    await reminders.set(["a", "b"], 2_000);
    expect((await reminders.takeDue()).due).toEqual([]);
    clock = 2_000;
    const taken = await reminders.takeDue();
    expect(taken.due.map((entry) => entry.sessionId)).toEqual(["a", "b"]);
    expect(taken.due[0]).toMatchObject({ dueAt: 2_000, firedAt: 2_000 });
    expect((await reminders.takeDue()).due).toEqual([]);
    const before = reminders.revision;
    await reminders.set(["a"], 3_000);
    expect(reminders.revision).toBeGreaterThan(before);
    clock = 3_000;
    expect((await reminders.takeDue()).due.map((entry) => entry.sessionId)).toEqual(["a"]);
    await reminders.clear(["b"], 9);
    expect((await reminders.list()).reminders.map((entry) => entry.sessionId)).toEqual(["b", "a"]);
    await reminders.clear(["b"], 2_000);
    expect((await reminders.list()).reminders.map((entry) => entry.sessionId)).toEqual(["a"]);
  });

  it("scans beside the writer queue and begins no transaction while nothing is due", async () => {
    const root = await mkdtemp(join(tmpdir(), "reminder-scan-"));
    const store = new HostStore(join(root, "host.db"));
    try {
      let clock = 1_000;
      const reminders = new SessionReminders(store, () => clock);
      await reminders.set(["later"], 2_000);
      const exec = vi.spyOn(store.db, "exec");
      expect((await reminders.takeDue()).due).toEqual([]);
      expect(exec).not.toHaveBeenCalledWith("BEGIN IMMEDIATE");
      // The timer's idle pass must answer while another writer still holds the queue.
      let entered!: () => void;
      let release!: () => void;
      const holding = new Promise<void>((resolve) => (entered = resolve));
      const held = new Promise<void>((resolve) => (release = resolve));
      const writer = store.db.scope(async () => {
        entered();
        await held;
      });
      await holding;
      expect((await reminders.takeDue()).due).toEqual([]);
      release();
      await writer;
      clock = 2_000;
      expect((await reminders.takeDue()).due.map((entry) => entry.sessionId)).toEqual(["later"]);
      expect(exec).toHaveBeenCalledWith("BEGIN IMMEDIATE");
    } finally {
      await store.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  it("delivers due reminders from the timer, skips stale ones and stops on close", async () => {
    vi.useFakeTimers();
    try {
      const day = 24 * 60 * 60_000;
      let clock = 10 * day;
      const reminders = new SessionReminders(memoryStore(), () => clock);
      await reminders.set(["stale"], 1_000);
      await reminders.set(["fresh"], clock - 1_000);
      const deliver = vi.fn(async (_due: { sessionId: string }[]) => undefined);
      const delivery = new ReminderDelivery(reminders, deliver, () => clock);
      delivery.start();
      await vi.advanceTimersByTimeAsync(0);
      await delivery.tick();
      expect(deliver).toHaveBeenCalledTimes(1);
      expect(deliver.mock.calls[0]![0].map((entry) => entry.sessionId)).toEqual(["fresh"]);
      // The stale one is fired without a push and nothing is delivered twice.
      clock += 10_000;
      await vi.advanceTimersByTimeAsync(5_000);
      await delivery.tick();
      expect(deliver).toHaveBeenCalledTimes(1);
      await reminders.set(["later"], clock);
      await vi.advanceTimersByTimeAsync(5_000);
      await vi.waitFor(() => expect(deliver).toHaveBeenCalledTimes(2));
      await delivery.close();
      await reminders.set(["after-close"], clock);
      await vi.advanceTimersByTimeAsync(20_000);
      const left = (await reminders.list()).reminders.find(
        (entry) => entry.sessionId === "after-close",
      );
      expect(left?.firedAt).toBeUndefined();
      expect(deliver).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("drains five fresh reminders at three per tick, retries bounded unattempted rows and expires stale ones", async () => {
    const day = 24 * 60 * 60_000;
    let clock = 10 * day;
    const reminders = new SessionReminders(memoryStore(), () => clock);
    await reminders.set(["r1", "r2", "r3", "r4", "r5"], clock - 1_000);
    const takeDueSpy = vi.spyOn(reminders, "takeDue");
    let failR2 = true;
    const batches: string[][] = [];
    const delivery = new ReminderDelivery(
      reminders,
      async (due) => {
        batches.push(due.map((entry) => entry.sessionId));
        if (failR2) {
          const transient = due.find((entry) => entry.sessionId === "r2");
          if (transient) {
            failR2 = false;
            return [transient];
          }
        }
        return [];
      },
      () => clock,
    );
    await delivery.tick();
    await delivery.tick();
    await delivery.tick();

    expect(batches).toEqual([
      ["r1", "r2", "r3"],
      ["r4", "r5", "r2"],
    ]);
    // Every row was claimed once on the first tick; later ticks drain the in-memory queue only.
    const claimed = await Promise.all(takeDueSpy.mock.results.map((result) => result.value));
    expect(claimed.map((entry) => entry.due.length)).toEqual([5, 0, 0]);
    expect((await reminders.list()).reminders.every((entry) => entry.firedAt === clock)).toBe(true);

    // Bounded retries stop after repeated transient failures, and stale queued rows expire.
    await reminders.set(["always-transient", "will-expire"], clock);
    let alwaysAttempts = 0;
    const failingDelivery = new ReminderDelivery(
      reminders,
      async (due) => {
        if (due.some((entry) => entry.sessionId === "always-transient")) alwaysAttempts++;
        return due;
      },
      () => clock,
    );
    for (let i = 0; i < 8; i++) await failingDelivery.tick();
    expect(alwaysAttempts).toBe(5);

    await reminders.set(["s1", "s2", "s3", "s4"], clock);
    const deliveredAfterStale: string[] = [];
    const staleDelivery = new ReminderDelivery(
      reminders,
      async (due) => {
        deliveredAfterStale.push(...due.map((entry) => entry.sessionId));
        return [];
      },
      () => clock,
    );
    await staleDelivery.tick();
    expect(deliveredAfterStale).toEqual(["s1", "s2", "s3"]);
    clock += day + 1_000;
    await staleDelivery.tick();
    expect(deliveredAfterStale).toEqual(["s1", "s2", "s3"]);
  });

  it("delivers all 101 fresh due reminders at most three per tick without dropping any", async () => {
    const day = 24 * 60 * 60_000;
    const clock = 10 * day;
    const reminders = new SessionReminders(memoryStore(), () => clock);
    const ids = Array.from({ length: 101 }, (_, index) => `rem-${String(index).padStart(3, "0")}`);
    await reminders.set(ids, clock - 1_000);
    const batches: string[][] = [];
    const delivery = new ReminderDelivery(
      reminders,
      async (due) => {
        batches.push(due.map((entry) => entry.sessionId));
        return [];
      },
      () => clock,
    );
    // 101 items at 3 per tick = 34 ticks (33 * 3 + 2).
    for (let i = 0; i < 36; i++) await delivery.tick();

    expect(batches).toHaveLength(34);
    expect(batches.every((batch) => batch.length <= 3)).toBe(true);
    expect(batches.flat()).toEqual(ids);
  });
});

describe("orchestration runs", () => {
  it("saves and loads a run state, replaces it and answers null for an unknown run", async () => {
    const store = memoryStore();
    const runs = new OrchestrationRuns(store);
    expect(await runs.load("missing")).toBeNull();
    await runs.save("run-1", { phase: "plan", workers: [1] });
    await runs.save("run-1", { phase: "build" });
    expect(await runs.load("run-1")).toEqual({ phase: "build" });
    await store.db.prepare("UPDATE orchestration_runs SET state='[1]' WHERE run_id='run-1'").run();
    expect(await runs.load("run-1")).toBeNull();
  });
});
