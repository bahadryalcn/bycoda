import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyHarnessEvent } from "../../src/integrations/harness/core/apply";
import type { HarnessEvent } from "../../src/integrations/harness/core/types";
import { HostStore } from "../store";
import { emptyReplaySession } from "./event-compaction";

export const output = (detail: string, patch: Record<string, unknown> = {}) =>
  ({ type: "tool.updated", callId: "cmd", detail, ...patch }) as HarnessEvent;
export const started = (callId = "cmd"): HarnessEvent => ({
  type: "tool.started",
  callId,
  title: "pnpm test",
  kind: "execute",
});
export const delta = (text: string): HarnessEvent => ({ type: "message.delta", text });
export const context = (used: number): HarnessEvent => ({ type: "context", used, window: 1000 });
export const approval = (callId?: string) =>
  ({
    type: "approval.requested",
    requestId: 1,
    title: "Run",
    ...(callId ? { callId } : {}),
  }) as unknown as HarnessEvent;
export const batch = (...events: HarnessEvent[]) => ({ type: "events", events });

const fixturePaths = new WeakMap<HostStore, string>();

/** Closes the store and opens its file again, as a Host restart would. */
export async function reopenFixture(store: HostStore, cleanups: Array<() => Promise<void>>) {
  const path = fixturePaths.get(store)!;
  await store.close();
  const reopened = new HostStore(path);
  await reopened.ready;
  fixturePaths.set(reopened, path);
  cleanups.push(() => reopened.close());
  return reopened;
}

/** A temporary store whose sessions hold these payload rows, by revision from 1. */
export async function compactionFixture(
  logs: Record<string, unknown[]>,
  cleanups: Array<() => Promise<void>>,
  running: string[] = [],
) {
  const directory = mkdtempSync(join(tmpdir(), "bycoda-event-compaction-"));
  const store = new HostStore(join(directory, "host.db"));
  await store.ready;
  fixturePaths.set(store, join(directory, "host.db"));
  cleanups.push(async () => {
    await store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const project = await store.addProject(directory, "fixture");
  for (const [id, rows] of Object.entries(logs)) {
    const status = running.includes(id) ? "running" : "idle";
    await store.db
      .prepare(
        "INSERT INTO sessions (id, project_id, snapshot, revision, updated_at, status) VALUES (?, ?, ?, ?, 1, ?)",
      )
      .run(
        id,
        project.id,
        JSON.stringify({
          projectId: project.id,
          revision: rows.length,
          status,
          updatedAt: 1,
          session: { ...emptyReplaySession(), id },
        }),
        rows.length,
        status,
      );
    await store.db.runMany(
      "INSERT INTO events VALUES (?, ?, ?)",
      rows.map((row, index) => [id, index + 1, JSON.stringify(row)]),
    );
  }
  return store;
}

export const logOf = async (store: HostStore, id: string) =>
  (
    await store.db
      .prepare("SELECT revision, payload FROM events WHERE session_id=? ORDER BY revision")
      .all(id)
  ).map((row) => ({ revision: Number(row.revision), row: JSON.parse(String(row.payload)) }));

export const expectedLog = (rows: unknown[]) =>
  rows.map((row, index) => ({ revision: index + 1, row: JSON.parse(JSON.stringify(row)) }));

export const replay = async (store: HostStore, id: string) =>
  (await logOf(store, id))
    .flatMap(({ row }) => (row.type === "events" ? (row.events as HarnessEvent[]) : []))
    .reduce((session, event) => applyHarnessEvent(session, event), emptyReplaySession());
