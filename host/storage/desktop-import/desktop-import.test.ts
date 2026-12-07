import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SessionQueues } from "../../sessions/session-queue";
import { HostStore } from "../../store";
import { DesktopImport } from "./service";

// The scratch folder of a conversation without a project lives under the real home otherwise.
vi.mock("../../sessions/projectless-scope", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../sessions/projectless-scope")>()),
  projectlessSessionCwd: async (commandId: string) => join(tmpdir(), `scratch-${commandId}`),
}));

const folders: string[] = [];
const stores: HostStore[] = [];
afterEach(async () => {
  for (const store of stores.splice(0)) await store.close();
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

const blocks = (...ids: string[]) =>
  JSON.stringify(
    ids.map((id) => ({ id, role: id.startsWith("u") ? "user" : "assistant", text: id })),
  );

function fixture(options: { inFlight?: boolean; projectless?: boolean } = {}) {
  const folder = mkdtempSync(join(tmpdir(), "bycoda-import-"));
  folders.push(folder);
  const project = join(folder, "project");
  mkdirSync(project);
  const desktop = join(folder, "desktop", "bycoda.db");
  mkdirSync(join(folder, "desktop"));
  const db = new DatabaseSync(desktop);
  db.exec(`
    CREATE TABLE sessions (id TEXT PRIMARY KEY, cwd TEXT NOT NULL, harness TEXT NOT NULL, model TEXT,
      model_settings TEXT, runtime_mode TEXT, title TEXT, provider_session_id TEXT,
      blocks_json TEXT NOT NULL, created_at INTEGER, updated_at INTEGER, archived INTEGER DEFAULT 0,
      pinned INTEGER DEFAULT 0, is_draft INTEGER DEFAULT 0, has_user_message INTEGER DEFAULT 1);
    CREATE TABLE in_flight_sessions (session_id TEXT PRIMARY KEY, cwd TEXT NOT NULL, sort_index INTEGER NOT NULL);
    CREATE TABLE notes (id TEXT PRIMARY KEY, slug TEXT NOT NULL UNIQUE, title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '',
      tags_json TEXT NOT NULL DEFAULT '[]', source_session_id TEXT, source_cwd TEXT, created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL, slug_pending INTEGER NOT NULL DEFAULT 0, content_updated_at INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE composer_drafts (session_id TEXT PRIMARY KEY, draft_json TEXT NOT NULL, updated_at INTEGER NOT NULL);
    CREATE TABLE session_queues (session_id TEXT PRIMARY KEY, queue_json TEXT NOT NULL, updated_at INTEGER NOT NULL);
    CREATE TABLE session_reminders (session_id TEXT PRIMARY KEY, due_at INTEGER NOT NULL, fired_at INTEGER);
  `);
  const insert = db.prepare(
    "INSERT INTO sessions(id,cwd,harness,model,model_settings,runtime_mode,title,provider_session_id,blocks_json,created_at,updated_at,is_draft) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
  );
  const session = (id: string, updated: number, ids = ["u1", "a1"], draft = 0, cwd = project) =>
    insert.run(
      id,
      cwd,
      "codex",
      "codex:test",
      "{}",
      "supervised",
      `Title ${id}`,
      `p-${id}`,
      blocks(...ids),
      1,
      updated,
      draft,
    );
  session("fresh", 500);
  session("draft", 500, ["u1"], 1);
  session("both", 900, ["u1", "a1", "u2"]);
  if (options.projectless) session("projectless", 600, ["u1", "a1"], 0, "~");
  db.prepare(
    "INSERT INTO notes(id,slug,title,body,created_at,updated_at,content_updated_at) VALUES('n1','plan','Plan','body',1,2,2)",
  ).run();
  mkdirSync(join(folder, "desktop", "note-assets", "n1"), { recursive: true });
  writeFileSync(join(folder, "desktop", "note-assets", "n1", "x-pic.png"), "png");
  db.prepare("INSERT INTO composer_drafts VALUES('fresh','{\"text\":\"hi\"}',7)").run();
  db.prepare(
    'INSERT INTO session_queues VALUES(\'fresh\',\'[{"id":"q1","text":"later"}]\',7)',
  ).run();
  db.prepare("INSERT INTO session_reminders VALUES('fresh',5000,NULL)").run();
  if (options.inFlight)
    db.prepare("INSERT INTO in_flight_sessions VALUES('fresh',?,0)").run(project);
  db.close();
  const store = new HostStore(":memory:");
  stores.push(store);
  const dataDir = join(folder, "host");
  const written: string[][] = [];
  const queues = new SessionQueues(store.db);
  const importer = new DesktopImport(store, {
    dataDir,
    paths: () => [desktop],
    log: () => undefined,
    queues: () => queues,
    onSessionsWritten: (ids) => void written.push(ids),
  });
  return { desktop, dataDir, store, importer, written, project, queues };
}
const digest = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");

describe("desktop import", () => {
  it("imports what the Host lacks, never touches the desktop file and is idempotent", async () => {
    const { desktop, dataDir, store, importer, written, project } = fixture();
    const before = digest(desktop);
    const { id: projectId } = await store.addProject(project, "project");
    // The Host already holds `both`, behind the desktop copy and as a prefix of it.
    await store.save(
      {
        session: {
          id: "both",
          harness: "codex",
          model: "codex:test",
          modelSettings: {},
          runtimeMode: "supervised",
          title: "Host copy",
          cwd: project,
          blocks: JSON.parse(blocks("u1", "a1")),
        },
        projectId,
        revision: 1,
        status: "idle",
        updatedAt: 800,
      },
      { type: "seed" },
    );
    const state = await importer.runOnce();
    expect(state).toMatchObject({
      state: "imported",
      counts: { sessions: 1, sessionsUpdated: 1, sessionsSkipped: 1, notes: 1, noteImages: 1 },
    });
    expect(state.state === "imported" && state.counts).toMatchObject({
      composerDrafts: 1,
      reminders: 1,
      queues: 1,
    });
    expect((await store.session("fresh")).session.providerSessionId).toBe("p-fresh");
    expect((await store.session("both")).session.blocks.map((block) => block.id)).toEqual([
      "u1",
      "a1",
      "u2",
    ]);
    expect(await store.db.prepare("SELECT slug FROM notes WHERE id='n1'").get()).toEqual({
      slug: "plan",
    });
    expect(readFileSync(join(dataDir, "note-assets", "n1", "x-pic.png"), "utf8")).toBe("png");
    expect(written.flat().sort()).toEqual(["both", "fresh"]);
    expect(digest(desktop)).toBe(before);
    // A second run stops at the receipt and writes nothing.
    expect(await importer.runOnce()).toEqual(state);
    expect(written).toHaveLength(1);
  });
  it("turns follow-up marks from 0.7.32 into plain drafts and keeps an uncertain one", async () => {
    const { desktop, store, importer } = fixture();
    const legacy = new DatabaseSync(desktop);
    legacy.prepare("UPDATE sessions SET blocks_json=? WHERE id='fresh'").run(
      JSON.stringify([
        { id: "u1", role: "user", text: "first" },
        { id: "u2", role: "user", text: "refused", draft: true, followUpDelivery: "undelivered" },
        { id: "u3", role: "user", text: "queued", draft: true, followUpDelivery: "pending" },
        { id: "u4", role: "user", text: "sent?", followUpDelivery: "uncertain" },
      ]),
    );
    legacy.close();
    await importer.runOnce();
    const imported = (await store.session("fresh")).session.blocks;
    expect(imported.map((block) => [block.id, block.draft, block.followUpDelivery])).toEqual([
      ["u1", undefined, undefined],
      ["u2", true, undefined],
      ["u3", true, undefined],
      ["u4", undefined, "uncertain"],
    ]);
  });
  it("reports desktop blocks missing from a newer Host copy and keeps that copy", async () => {
    const { store, importer, project, written } = fixture();
    const { id: projectId } = await store.addProject(project, "project");
    await store.save(
      {
        session: {
          id: "both",
          harness: "codex",
          model: "codex:test",
          modelSettings: {},
          runtimeMode: "supervised",
          title: "Host copy",
          cwd: project,
          blocks: JSON.parse(blocks("u1", "a1")),
        },
        projectId,
        revision: 1,
        status: "idle",
        updatedAt: 1000,
      },
      { type: "seed" },
    );
    expect(await importer.runOnce()).toMatchObject({
      counts: { sessionsKeptHost: 0, sessionsDiverged: 1, divergedSessionIds: ["both"] },
    });
    expect((await store.session("both")).session.blocks).toHaveLength(2);
    expect(written.flat()).toEqual(["fresh"]);
  });
  it("retries only failed sessions and does not bring back records deleted since", async () => {
    const { desktop, store, importer, written } = fixture();
    const setBlocks = (value: string) => {
      const db = new DatabaseSync(desktop);
      db.prepare("UPDATE sessions SET blocks_json=? WHERE id='fresh'").run(value);
      db.close();
    };
    setBlocks("not json");
    expect(await importer.runOnce()).toMatchObject({
      counts: { sessions: 1, sessionsFailed: 1, failedSessionIds: ["fresh"], notes: 1 },
    });
    await store.db.prepare("DELETE FROM notes WHERE id='n1'").run();
    await store.db.prepare("DELETE FROM composer_drafts").run();
    setBlocks(blocks("u1", "a1"));
    expect(await importer.runOnce()).toMatchObject({
      counts: { sessions: 2, sessionsFailed: 0, failedSessionIds: [], notes: 1 },
    });
    expect(written).toEqual([["both"], ["fresh"]]);
    expect(await store.db.prepare("SELECT 1 FROM notes").get()).toBeUndefined();
    expect(await store.db.prepare("SELECT 1 FROM composer_drafts").get()).toBeUndefined();
  });
  it("files a conversation without a project in the reserved scope with a scratch folder", async () => {
    const { store, importer } = fixture({ projectless: true });
    await importer.runOnce();
    const imported = await store.session("projectless");
    expect(imported.projectId).toBe("bycoda-projectless-sessions");
    expect(imported.session.cwd).not.toBe("~");
    expect(imported.session.cwd).toContain("scratch-desktop-import:projectless");
    expect((await store.projects()).map((project) => project.name)).not.toContain("~");
  });
  it('moves conversations an earlier import filed under a "~" project and drops that project', async () => {
    const { store, importer } = fixture();
    await store.ready;
    await expect(store.addProject("~", "~")).rejects.toThrow("absolute path");
    await expect(store.addProject("relative/folder", "relative")).rejects.toThrow("absolute path");
    // The state an import before the fix left behind.
    await store.db.prepare("INSERT INTO projects VALUES ('home', '~', '~')").run();
    await store.save(
      {
        session: {
          id: "old-home",
          harness: "codex",
          model: "codex:test",
          modelSettings: {},
          runtimeMode: "supervised",
          title: "Imported earlier",
          cwd: "~",
          blocks: JSON.parse(blocks("u1", "a1")),
        },
        projectId: "home",
        revision: 1,
        status: "idle",
        updatedAt: 100,
      },
      { type: "imported" },
    );
    await importer.runOnce();
    const repaired = await store.session("old-home");
    expect(repaired.projectId).toBe("bycoda-projectless-sessions");
    expect(repaired.session.cwd).toContain("scratch-desktop-import:old-home");
    expect((await store.projects()).map((project) => project.cwd)).not.toContain("~");
    // A second start finds nothing left to repair.
    await importer.runOnce();
    expect((await store.session("old-home")).revision).toBe(repaired.revision);
  });
  it("waits while the desktop still runs a turn", async () => {
    const { store, importer } = fixture({ inFlight: true });
    expect(await importer.runOnce()).toMatchObject({ state: "waiting" });
    expect(await store.db.prepare("SELECT count(*) AS count FROM sessions").get()).toEqual({
      count: 0,
    });
  });
  it("holds messages the Host already queued for a session it creates", async () => {
    const { store, importer, queues } = fixture();
    await queues.ready;
    // Left behind while the desktop owned the conversation: the Host could not send it then.
    const notice = {
      id: "agent_message_1",
      text: "done",
      attachments: [],
      author: { kind: "delegation" },
    };
    const insert = store.db.prepare("INSERT INTO session_queues(session_id,payload) VALUES(?,?)");
    for (const id of ["fresh", "elsewhere"])
      await insert.run(id, JSON.stringify({ messages: [notice], status: "active", revision: 1 }));
    expect((await queues.pending()).sort()).toEqual(["elsewhere", "fresh"]);
    await importer.runOnce();
    expect(await queues.get("fresh")).toMatchObject({
      status: "paused",
      messages: [{ id: "agent_message_1" }],
    });
    // The drainer has nothing of it to send at the next start; other queues are untouched.
    expect(await queues.pending()).toEqual(["elsewhere"]);
  });
  it("reports an absent desktop database", async () => {
    const store = new HostStore(":memory:");
    stores.push(store);
    const queues = new SessionQueues(store.db);
    const importer = new DesktopImport(store, {
      dataDir: tmpdir(),
      paths: () => [],
      queues: () => queues,
    });
    expect(await importer.runOnce()).toEqual({ state: "absent" });
  });
});
