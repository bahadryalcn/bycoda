import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it } from "vitest";
import { AssistantDraftBackups } from "../../drafts/assistant-draft-backups";
import { SessionQueues } from "../../sessions/session-queue";
import { HostStore } from "../../store";
import { DesktopImport } from "./service";

const folders: string[] = [];
const stores: HostStore[] = [];
afterEach(async () => {
  for (const store of stores.splice(0)) await store.close();
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

const room = { environmentId: "room", threadId: "t1" };

function fixture() {
  const folder = mkdtempSync(join(tmpdir(), "bycoda-assistant-drafts-"));
  folders.push(folder);
  const desktop = join(folder, "bycoda.db");
  const db = new DatabaseSync(desktop);
  db.exec(`
    CREATE TABLE sessions (id TEXT PRIMARY KEY, cwd TEXT NOT NULL, harness TEXT NOT NULL, model TEXT,
      model_settings TEXT, runtime_mode TEXT, title TEXT, provider_session_id TEXT,
      blocks_json TEXT NOT NULL, created_at INTEGER, updated_at INTEGER, archived INTEGER DEFAULT 0,
      pinned INTEGER DEFAULT 0, is_draft INTEGER DEFAULT 0, has_user_message INTEGER DEFAULT 1);
    CREATE TABLE canonical_values (scope TEXT NOT NULL, key TEXT NOT NULL, version INTEGER NOT NULL, value TEXT, PRIMARY KEY(scope,key));
    CREATE TABLE canonical_legacy_raw (scope TEXT NOT NULL, key TEXT NOT NULL, hash TEXT NOT NULL, raw TEXT NOT NULL, PRIMARY KEY(scope,key,hash));
  `);
  const raw = db.prepare("INSERT INTO canonical_legacy_raw VALUES(?,?,?,?)");
  const value = db.prepare("INSERT INTO canonical_values VALUES(?,?,1,?)");
  const scope = "assistant-thread-drafts.v2";
  const key = JSON.stringify(["room", "t1"]);
  raw.run(scope, key, "a", JSON.stringify({ t1: "oldest", t2: "not this one" }));
  raw.run(scope, key, "b", JSON.stringify({ kind: "assistant-thread-draft", text: "replaced" }));
  raw.run(scope, key, "c", "not json");
  raw.run("another-scope", key, "d", JSON.stringify({ t1: "foreign" }));
  value.run(scope, key, JSON.stringify("last typed"));
  value.run(scope, JSON.stringify(["room", "t2"]), JSON.stringify({ legacyPending: true }));
  db.close();
  const store = new HostStore(":memory:");
  stores.push(store);
  const queues = new SessionQueues(store.db);
  const importer = new DesktopImport(store, {
    dataDir: join(folder, "host"),
    paths: () => [desktop],
    log: () => undefined,
    queues: () => queues,
  });
  const texts = async () => {
    const backups = new AssistantDraftBackups(store);
    const { backups: rows } = await backups.list(room);
    return Promise.all(
      rows.map(async (row) => (await backups.read({ ...room, hash: row.hash })).text),
    );
  };
  return { store, importer, texts };
}

it("keeps the old database's draft backups and last typed text as backups", async () => {
  const { importer, texts } = fixture();
  expect(await importer.runOnce()).toMatchObject({
    counts: { assistantDrafts: 3, recordsFailed: 1 },
  });
  expect(await texts()).toEqual(["last typed", "replaced", "oldest"]);
});

it("copies them once for a receipt from before", async () => {
  const { store, importer, texts } = fixture();
  await importer.runOnce();
  await store.db.prepare("DELETE FROM assistant_draft_backups").run();
  const row = await store.db.prepare("SELECT counts FROM desktop_import_receipts").get();
  const counts = JSON.parse(String(row!.counts));
  delete counts.assistantDrafts;
  await store.db.prepare("UPDATE desktop_import_receipts SET counts=?").run(JSON.stringify(counts));
  expect(await importer.runOnce()).toMatchObject({ counts: { assistantDrafts: 3 } });
  expect(await texts()).toEqual(["last typed", "replaced", "oldest"]);
  await store.db.prepare("DELETE FROM assistant_draft_backups").run();
  await importer.runOnce();
  expect(await texts()).toEqual([]);
});
