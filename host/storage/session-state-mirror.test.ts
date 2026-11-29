import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HostStore } from "../store";

// Regression for #365: a session write must not need its own session_state upsert. The update
// trigger has to carry project_id, and a database that still has the retired has_desktop
// columns and triggers must lose them on reopen with its session_state rows kept.
const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});
function databasePath() {
  const directory = mkdtempSync(join(tmpdir(), "bycoda-session-state-mirror-"));
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
  return join(directory, "host.db");
}
const snapshot = (projectId: string) =>
  JSON.stringify({
    projectId,
    revision: 2,
    status: "idle",
    updatedAt: 200,
    session: { id: "s", title: "s", harness: "codex", blocks: [] },
  });
const columns = async (store: HostStore, table: string) =>
  (await store.db.prepare(`SELECT name FROM pragma_table_info('${table}')`).all()).map((column) =>
    String(column.name),
  );

describe("session_state mirror of sessions", () => {
  it("mirrors project_id and the revision on a sessions update", async () => {
    const path = databasePath();
    const store = new HostStore(path);
    cleanups.push(async () => await store.close());
    const source = await store.addProject("/mirror-source", "Source");
    const target = await store.addProject("/mirror-target", "Target");
    await store.db
      .prepare(
        "INSERT INTO sessions (id, project_id, snapshot, summary, revision, updated_at, status) VALUES ('s', ?, ?, '{}', 1, 100, 'idle')",
      )
      .run(source.id, snapshot(source.id));
    await store.db
      .prepare(
        "UPDATE sessions SET project_id=?, snapshot=?, summary='{}', revision=2, updated_at=200, status='idle' WHERE id='s'",
      )
      .run(target.id, snapshot(target.id));
    const state = await store.db
      .prepare("SELECT project_id, revision FROM session_state WHERE id='s'")
      .get();
    expect(state).toMatchObject({ project_id: target.id, revision: 2 });
  });

  it("drops the retired has_desktop columns and triggers on reopen and keeps the mirror rows", async () => {
    const path = databasePath();
    const first = new HostStore(path);
    let projectId: string;
    try {
      projectId = (await first.addProject("/mirror-source", "Source")).id;
      await first.db
        .prepare(
          "INSERT INTO sessions (id, project_id, snapshot, summary, revision, updated_at, status) VALUES ('s', ?, ?, '{}', 1, 100, 'idle')",
        )
        .run(projectId, snapshot(projectId));
      // Simulate the schema before the desktop database was removed.
      await first.db.exec(`ALTER TABLE sessions ADD COLUMN has_desktop INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE session_state ADD COLUMN has_desktop INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE session_state ADD COLUMN desktop_updated_at INTEGER;
      CREATE INDEX sessions_adopted ON sessions(project_id) WHERE has_desktop=1;
      CREATE INDEX session_state_adopted ON session_state(project_id) WHERE has_desktop=1;
      DROP TRIGGER session_state_update;
      CREATE TRIGGER session_state_update AFTER UPDATE OF summary, revision, has_desktop ON sessions BEGIN
        UPDATE session_state SET summary=NEW.summary, revision=NEW.revision,
          has_desktop=COALESCE(NEW.has_desktop, 0)
        WHERE id=NEW.id;
      END;`);
    } finally {
      await first.close();
    }

    const store = new HostStore(path);
    cleanups.push(async () => await store.close());
    expect(await columns(store, "sessions")).not.toContain("has_desktop");
    expect(await columns(store, "session_state")).not.toContain("has_desktop");
    expect(await columns(store, "session_state")).not.toContain("desktop_updated_at");
    const trigger = await store.db
      .prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name='session_state_update'")
      .get();
    expect(String(trigger!.sql)).not.toContain("has_desktop");
    expect(
      await store.db.prepare("SELECT project_id FROM session_state WHERE id='s'").get(),
    ).toEqual({ project_id: projectId });
    // The recreated trigger still mirrors an update.
    await store.db.prepare("UPDATE sessions SET revision=5 WHERE id='s'").run();
    expect(await store.db.prepare("SELECT revision FROM session_state WHERE id='s'").get()).toEqual(
      {
        revision: 5,
      },
    );
  });

  it("leaves an up-to-date trigger alone on reopen", async () => {
    const path = databasePath();
    const readTrigger = async (store: HostStore) =>
      (await store.db
        .prepare(
          "SELECT sql FROM sqlite_master WHERE type='trigger' AND name='session_state_update'",
        )
        .get())!.sql;
    const first = new HostStore(path);
    const before = await readTrigger(first).finally(() => first.close());
    const reopened = new HostStore(path);
    cleanups.push(async () => await reopened.close());
    expect(await readTrigger(reopened)).toBe(before);
  });
});
