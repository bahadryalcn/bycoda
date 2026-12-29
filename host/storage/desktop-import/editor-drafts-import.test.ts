import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { EditorDrafts } from "../../editor-drafts/editor-drafts";
import { assertSessionReference } from "../../sessions/session-reference";
import { SessionQueues } from "../../sessions/session-queue";
import { HostStore } from "../../store";
import { isImportedNativeIdentity } from "./identity";
import { DesktopImport } from "./service";

const folders: string[] = [];
const stores: HostStore[] = [];
afterEach(async () => {
  for (const store of stores.splice(0)) await store.close();
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

const sha = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");
const payload = (documentId: string, revision: number, text = `text of ${documentId}`) => ({
  documentId,
  path: `C:/work/${documentId}.ts`,
  text,
  eol: "lf",
  diskBaseline: "baseline",
  revision,
});

function fixture() {
  const folder = mkdtempSync(join(tmpdir(), "bycoda-import-editors-"));
  folders.push(folder);
  mkdirSync(join(folder, "desktop"));
  const desktop = join(folder, "desktop", "bycoda.db");
  const db = new DatabaseSync(desktop);
  db.exec(`
    CREATE TABLE sessions (id TEXT PRIMARY KEY, cwd TEXT NOT NULL, harness TEXT NOT NULL, model TEXT,
      model_settings TEXT, runtime_mode TEXT, title TEXT, provider_session_id TEXT,
      blocks_json TEXT NOT NULL, created_at INTEGER, updated_at INTEGER, archived INTEGER DEFAULT 0,
      pinned INTEGER DEFAULT 0, is_draft INTEGER DEFAULT 0, has_user_message INTEGER DEFAULT 1);
    CREATE TABLE native_editor_drafts (
      owner_id TEXT NOT NULL, document_id TEXT NOT NULL, store_instance TEXT NOT NULL,
      window_incarnation TEXT NOT NULL, window_label TEXT NOT NULL, path TEXT NOT NULL,
      revision INTEGER NOT NULL, payload_json TEXT NOT NULL, payload_digest TEXT NOT NULL,
      text_digest TEXT NOT NULL, serialized_text_digest TEXT NOT NULL, baseline_digest TEXT NOT NULL,
      retained_bytes INTEGER NOT NULL, state TEXT NOT NULL, save_ack_id TEXT, updated_at INTEGER NOT NULL,
      PRIMARY KEY(owner_id,document_id));
    CREATE TABLE native_editor_draft_visibility (
      owner_id TEXT NOT NULL, document_id TEXT NOT NULL, hidden_revision INTEGER NOT NULL,
      hidden_digest TEXT NOT NULL, PRIMARY KEY(owner_id,document_id));
  `);
  const draft = (
    owner: string,
    documentId: string,
    revision: number,
    updatedAt: number,
    options: { state?: string; raw?: string; digest?: string } = {},
  ) => {
    const raw = options.raw ?? JSON.stringify(payload(documentId, revision));
    const digest = options.digest ?? sha(raw);
    db.prepare(
      "INSERT INTO native_editor_drafts VALUES(?,?,'s','w','main','p',?,?,?,'t','t','b',10,?,NULL,?)",
    ).run(owner, documentId, revision, raw, digest, options.state ?? "retained", updatedAt);
    return digest;
  };
  const store = new HostStore(":memory:");
  stores.push(store);
  const queues = new SessionQueues(store.db);
  const importer = new DesktopImport(store, {
    dataDir: join(folder, "host"),
    paths: () => [desktop],
    log: () => undefined,
    queues: () => queues,
  });
  return { db, desktop, draft, store, importer };
}

it("imports retained editor text with the Host's digest, hidden state and newest copy", async () => {
  const { db, draft, store, importer } = fixture();
  draft("o1", "doc-a", 1, 100);
  const newest = draft("o2", "doc-a", 2, 200);
  db.prepare("INSERT INTO native_editor_draft_visibility VALUES('o2','doc-a',2,?)").run(newest);
  draft("o1", "doc-saved", 1, 100, { state: "save-reported" });
  const stale = draft("o1", "doc-stale-dismissal", 3, 100);
  db.prepare(
    "INSERT INTO native_editor_draft_visibility VALUES('o1','doc-stale-dismissal',2,?)",
  ).run(stale);
  draft("o1", "doc-broken", 1, 100, { digest: "0".repeat(64) });
  draft("o1", "doc-invalid", 1, 100, { raw: JSON.stringify({ documentId: "doc-invalid" }) });
  draft("o1", "doc-host", 1, 100);
  db.close();
  const existing = new EditorDrafts(store);
  await existing.put({
    ...payload("doc-host", 5, "newer on the Host"),
    eol: "lf",
    expectedRevision: null,
  });

  const state = await importer.runOnce();
  expect(state).toMatchObject({
    state: "imported",
    counts: { editorDrafts: 2, recordsFailed: 2 },
  });
  expect(await existing.read("doc-a")).toEqual(payload("doc-a", 2));
  expect(await existing.read("doc-saved")).toBeNull();
  expect(await existing.read("doc-broken")).toBeNull();
  expect((await existing.read("doc-host"))?.text).toBe("newer on the Host");
  const stored = await store.db
    .prepare("SELECT payload_digest, bytes, hidden FROM editor_drafts WHERE document_id='doc-a'")
    .get();
  expect(stored).toMatchObject({
    payload_digest: sha(JSON.stringify(payload("doc-a", 2))),
    hidden: 1,
  });
  // A dismissal of another revision does not hide the text; the inventory still offers it.
  expect((await existing.inventory()).drafts.map((entry) => entry.documentId).sort()).toEqual([
    "doc-host",
    "doc-stale-dismissal",
  ]);

  // Records run once: a second run changes nothing.
  await importer.runOnce();
  expect((await store.db.prepare("SELECT COUNT(*) AS n FROM editor_drafts").get())?.n).toBe(3);
});

it("keeps the old store identity so its links open, including for an import made before", async () => {
  const { db, desktop, store, importer } = fixture();
  db.close();
  await importer.runOnce();
  expect(await isImportedNativeIdentity(store.db, "store-1", "profile-1")).toBe(false);

  const later = new DatabaseSync(desktop);
  later.exec(`CREATE TABLE native_authority_identity (id INTEGER PRIMARY KEY CHECK(id=1),
    source_store_id TEXT NOT NULL, source_profile_id TEXT NOT NULL, raw_capture_version INTEGER NOT NULL DEFAULT 0);
    INSERT INTO native_authority_identity VALUES(1,'store-1','profile-1',1)`);
  later.close();
  await importer.runOnce();
  expect(await isImportedNativeIdentity(store.db, "store-1", "profile-1")).toBe(true);
  expect(await isImportedNativeIdentity(store.db, "store-1", "other")).toBe(false);
  expect(await isImportedNativeIdentity(store.db, "other", "profile-1")).toBe(false);

  const exists = (id: string) => async () =>
    id === "session"
      ? ({ kind: "host", environmentId: store.environmentId, sessionId: id } as const)
      : undefined;
  const open = (reference: Record<string, string>, id = "session") =>
    assertSessionReference(
      { environmentId: store.environmentId, database: store.db, localReference: exists(id) },
      id,
      { kind: "native", sessionId: id, ...reference },
    );
  await expect(
    open({ sourceStoreId: "store-1", sourceProfileId: "profile-1" }),
  ).resolves.toBeUndefined();
  await expect(open({ sourceStoreId: "store-1", sourceProfileId: "x" })).rejects.toThrow(
    "unavailable",
  );
  await expect(open({ sourceStoreId: "x", sourceProfileId: "profile-1" })).rejects.toThrow(
    "unavailable",
  );
  await expect(
    open({ sourceStoreId: "store-1", sourceProfileId: "profile-1" }, "missing"),
  ).rejects.toThrow("unavailable");
});

it("keeps hard caps on adopt when hidden drafts fill quota until explicitly cleared", async () => {
  const store = new HostStore(":memory:");
  stores.push(store);
  const drafts = new EditorDrafts(store);
  await drafts.put({
    ...payload("visible-1", 1, "stay visible"),
    eol: "lf",
    expectedRevision: null,
  });
  const hiddenPayload = payload("hidden-big", 1, "hidden text");
  await store.db
    .prepare(
      "INSERT INTO editor_drafts(document_id,path,payload_json,revision,payload_digest,bytes,hidden,updated_at) VALUES(?,?,?,?,?,?,1,?)",
    )
    .run(
      "hidden-big",
      hiddenPayload.path,
      JSON.stringify(hiddenPayload),
      1,
      "c".repeat(64),
      64 * 1024 * 1024,
      100,
    );

  // Hard cap refuses adopt without silently evicting the hidden draft.
  await expect(
    drafts.adopt(
      { ...payload("imported-1", 1, "from desktop"), eol: "lf" },
      { updatedAt: 200, hidden: false },
    ),
  ).rejects.toThrow("editor drafts are too large");
  expect((await drafts.inventory({ hidden: true })).drafts.map((d) => d.documentId)).toEqual([
    "hidden-big",
  ]);

  // Explicit revision+digest clear reclaims capacity so adopt succeeds and visible rows remain intact.
  expect(await drafts.clear("hidden-big", 1, "0".repeat(64))).toEqual({ cleared: false });
  expect(await drafts.clear("hidden-big", 1, "c".repeat(64))).toEqual({ cleared: true });
  expect(
    await drafts.adopt(
      { ...payload("imported-1", 1, "from desktop"), eol: "lf" },
      { updatedAt: 200, hidden: false },
    ),
  ).toBe(true);
  expect((await drafts.inventory()).drafts.map((d) => d.documentId).sort()).toEqual([
    "imported-1",
    "visible-1",
  ]);
});
