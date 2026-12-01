import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { HostTaskBudgets } from "../tasks/task-budgets";
import { HostStore } from "../store";
import { automationBranch, automationWorkedAt, startedByAutomation } from "./event-origin";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), "automation-origin-"));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  const store = new HostStore(join(directory, "host.db"));
  cleanups.push(() => store.close());
  await store.ready;
  await store.db.exec(`CREATE TABLE tasks(id TEXT PRIMARY KEY,value TEXT NOT NULL);
    CREATE TABLE goals(id TEXT PRIMARY KEY,value TEXT NOT NULL);
    CREATE TABLE work_queue(sequence INTEGER PRIMARY KEY,id TEXT,value TEXT NOT NULL);
    CREATE TABLE crew_runs_v2(ordinal INTEGER PRIMARY KEY,run_id TEXT,payload TEXT NOT NULL)`);
  const budgets = new HostTaskBudgets(store);
  await budgets.ready;
  const put = async (table: "tasks" | "goals", id: string, value: object) =>
    await store.db.prepare(`INSERT INTO ${table} VALUES (?,?)`).run(id, JSON.stringify(value));
  const crew = async (id: string, value: object) =>
    await store.db
      .prepare("INSERT INTO crew_runs_v2(run_id,payload) VALUES (?,?)")
      .run(id, JSON.stringify(value));
  const run = (sessionId: string, scope: { taskId?: string; epicId?: string }, startedAt = 1) =>
    budgets.register({ ...scope, role: "worker", sessionId, runId: `run-${sessionId}`, startedAt });
  await put("tasks", "root", { source: "automation", branch: "bycoda/root" });
  await run("root-chat", { taskId: "root" });
  return { store, put, crew, run };
}

it("follows an automation's work through epics, crews, helpers and follow-up tasks", async () => {
  const f = await fixture();
  await f.put("goals", "automation-run", { automationId: "nightly" });
  await f.put("goals", "chat-epic", { origin: { kind: "session", sessionId: "root-chat" } });
  await f.put("tasks", "of-epic", { epicId: "automation-run" });
  await f.put("tasks", "of-deleted-epic", { epicId: "automation-gone" });
  await f.put("tasks", "of-chat-epic", { epicId: "chat-epic" });
  await f.put("tasks", "follow-up", { origin: { kind: "session", sessionId: "root-chat" } });
  await f.run("second-chat", { taskId: "follow-up" });
  await f.put("tasks", "third", { origin: { kind: "session", sessionId: "second-chat" } });
  await f.put("tasks", "helper", {
    modelSettings: {
      delegationParent: JSON.stringify({
        parentSessionId: "root-chat",
        kind: "subagent",
        runId: "r",
        model: "claude:test",
        startedAt: 1,
      }),
    },
  });
  await f.put("tasks", "crew-task", { origin: { kind: "crew" } });
  await f.crew("crew", { sourceTaskId: "crew-task", requestedBySessionId: "second-chat" });
  await f.put("tasks", "assignment", { crewRunId: "crew" });
  await f.put("tasks", "conflict", { conflictParent: { id: "root" } });
  await f.put("tasks", "proposal", { source: "steward" });
  await f.store.db
    .prepare("INSERT INTO work_queue(id,value) VALUES (?,?)")
    .run(
      "room",
      JSON.stringify({ source: { kind: "automation" }, receipt: { sessionId: "room-chat" } }),
    );
  await f.put("tasks", "of-room", { origin: { kind: "room", sessionId: "room-chat" } });
  for (const taskId of [
    "root",
    "of-epic",
    "of-deleted-epic",
    "of-chat-epic",
    "follow-up",
    "third",
    "helper",
    "crew-task",
    "assignment",
    "conflict",
    "proposal",
    "of-room",
  ])
    expect(await startedByAutomation(f.store, { taskId }), taskId).toBe(true);
  expect(await startedByAutomation(f.store, { sessionId: "second-chat" })).toBe(true);
});

it("keeps the owner's work, also when its records point at each other", async () => {
  const f = await fixture();
  await f.put("goals", "owner-epic", { origin: { kind: "board" } });
  await f.put("tasks", "owner", { epicId: "owner-epic", crewRunId: "owner-crew", branch: "mine" });
  await f.crew("owner-crew", { sourceTaskId: "owner", coordinatorSessionId: "owner-chat" });
  await f.run("owner-chat", { taskId: "owner" });
  expect(await startedByAutomation(f.store, { taskId: "owner" })).toBe(false);
  expect(await startedByAutomation(f.store, { sessionId: "unknown" })).toBe(false);
  expect(await automationBranch(f.store, "bycoda/root")).toBe(true);
  expect(await automationBranch(f.store, "mine")).toBe(false);
});

it("stops counting a run whose end was never recorded, unless its chat still runs it", async () => {
  const f = await fixture();
  await f.store.db.exec("DELETE FROM task_run_budget_ledger");
  const now = 10 * DAY;
  // A room automation's helper the Host stopped in the middle of, days ago.
  await f.store.db
    .prepare("INSERT INTO work_queue(id,value) VALUES (?,?)")
    .run(
      "room",
      JSON.stringify({ source: { kind: "automation" }, receipt: { sessionId: "room-helper" } }),
    );
  await f.store.db
    .prepare(
      "INSERT INTO task_run_budget_ledger (session_id,run_id,value) VALUES ('room-helper','run',?)",
    )
    .run(JSON.stringify({ receiptKind: "helper", startedAt: now - 3 * DAY }));
  expect(await automationWorkedAt(f.store, now - 3 * DAY + MINUTE)).toBe(true);
  expect(await automationWorkedAt(f.store, now)).toBe(false);
  // A task that really works for days keeps counting.
  await f.run("root-chat", { taskId: "root" }, now - 3 * DAY);
  expect(await automationWorkedAt(f.store, now)).toBe(false);
  const running = vi.spyOn(f.store, "runningSessionRuns");
  running.mockResolvedValue([{ sessionId: "root-chat", projectId: "shop", runId: "a-later-run" }]);
  expect(await automationWorkedAt(f.store, now)).toBe(false);
  running.mockResolvedValue([
    { sessionId: "root-chat", projectId: "shop", runId: "run-root-chat" },
  ]);
  expect(await automationWorkedAt(f.store, now)).toBe(true);
});

it("knows when an automation's agent was working", async () => {
  const f = await fixture();
  await f.store.db.exec("DELETE FROM task_run_budget_ledger");
  const start = 100 * MINUTE;
  await f.run("owner-chat", { taskId: "owner" }, 0);
  expect(await automationWorkedAt(f.store, start)).toBe(false);
  await f.run("root-chat", { taskId: "root" }, start);
  expect(await automationWorkedAt(f.store, start - 5 * MINUTE)).toBe(false);
  // Not settled yet, so it may still be working.
  expect(await automationWorkedAt(f.store, start + 300 * MINUTE)).toBe(true);
  await f.store.db
    .prepare(
      "UPDATE task_run_budget_ledger SET value=json_set(value,'$.settledAt',?) WHERE session_id=?",
    )
    .run(start + 5 * MINUTE, "root-chat");
  expect(await automationWorkedAt(f.store, start + 10 * MINUTE)).toBe(true);
  expect(await automationWorkedAt(f.store, start + 20 * MINUTE)).toBe(false);
});
