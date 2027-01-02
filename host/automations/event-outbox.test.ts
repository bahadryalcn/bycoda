import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { HostStore } from "../store";
import {
  AutomationEventOutbox,
  enqueueAutomationEvent,
  type AutomationTransitionEvent,
} from "./event-outbox";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), "automation-events-"));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  const store = new HostStore(join(directory, "host.db"));
  cleanups.push(() => store.close());
  await store.ready;
  await store.db.exec(`CREATE TABLE tasks(id TEXT PRIMARY KEY,value TEXT NOT NULL);
    CREATE TABLE automations(id TEXT PRIMARY KEY,value TEXT NOT NULL);
    CREATE TABLE automation_runs(id TEXT PRIMARY KEY,automation_id TEXT,value TEXT NOT NULL)`);
  const outbox = new AutomationEventOutbox(store);
  await outbox.prepare();
  await store.db
    .prepare("INSERT INTO tasks VALUES (?,?)")
    .run("task", JSON.stringify({ status: "running", projectId: "project" }));
  // Each test starts after its task exists.
  await store.db.exec("DELETE FROM automation_event_outbox");
  return { store, outbox };
}
it("emits immutable transition once and retains it across failed delivery and restart", async () => {
  const { store, outbox } = await fixture();
  await store.db
    .prepare("UPDATE tasks SET value=? WHERE id='task'")
    .run(JSON.stringify({ status: "done", projectId: "project" }));
  const attempts: AutomationTransitionEvent[] = [];
  await expect(
    outbox.drain(async (event) => {
      attempts.push(event);
      throw new Error("delivery unavailable");
    }),
  ).rejects.toThrow("delivery unavailable");
  const restarted = new AutomationEventOutbox(store);
  await restarted.drain(async (event) => {
    attempts.push(event);
  });
  expect(attempts).toHaveLength(2);
  expect(attempts[0]).toEqual(attempts[1]);
  expect(attempts[0]).toMatchObject({ kind: "task.finished", projectId: "project" });
  expect(attempts[0].at).toBeGreaterThan(0);
  expect(attempts[0].data).toMatchObject({ taskId: "task", status: "done" });
  await store.db
    .prepare("UPDATE tasks SET value=? WHERE id='task'")
    .run(JSON.stringify({ status: "done", projectId: "project", title: "Changed" }));
  await restarted.drain(async (event) => {
    attempts.push(event);
  });
  expect(attempts).toHaveLength(2);
});
it("replaces an earlier trigger and skips tasks an automation or steward opened", async () => {
  const { store } = await fixture();
  // The definition an earlier Host installed, which emitted every task transition.
  await store.db.exec(`DROP TRIGGER automation_task_transition;
    CREATE TRIGGER automation_task_transition AFTER UPDATE ON tasks
    WHEN json_extract(NEW.value,'$.status') IN ('done','blocked') BEGIN
      INSERT INTO automation_event_outbox(id,kind,project_id)
      VALUES ('transition:' || lower(hex(randomblob(16))),'task.finished','project');
    END`);
  const restarted = new AutomationEventOutbox(store);
  await restarted.prepare();
  for (const source of ["automation", "steward", "manual"]) {
    await store.db
      .prepare("INSERT INTO tasks VALUES (?,?)")
      .run(source, JSON.stringify({ status: "running", projectId: "project", source }));
    await store.db
      .prepare("UPDATE tasks SET value=json_set(value,'$.status','done') WHERE id=?")
      .run(source);
  }
  const events: AutomationTransitionEvent[] = [];
  await restarted.drain(async (event) => {
    events.push(event);
  });
  expect(events.map((event) => event.kind)).toEqual(["task.created", "task.finished"]);
});
it("rolls event back with source transition", async () => {
  const { store, outbox } = await fixture();
  await expect(
    store.transaction(async () => {
      await store.db
        .prepare("UPDATE tasks SET value=? WHERE id='task'")
        .run(JSON.stringify({ status: "blocked", projectId: "project" }));
      throw new Error("abort");
    }),
  ).rejects.toThrow("abort");
  const events: AutomationTransitionEvent[] = [];
  await outbox.drain(async (event) => {
    events.push(event);
  });
  expect(events).toEqual([]);
});
it("emits failed run once and prevents recursive failure events", async () => {
  const { store, outbox } = await fixture();
  await store.db
    .prepare("INSERT INTO automations VALUES ('automation',?)")
    .run(JSON.stringify({ projectId: "project" }));
  for (const trigger of ["manual", "event"]) {
    await store.db
      .prepare("INSERT INTO automation_runs VALUES (?, 'automation', ?)")
      .run(trigger, JSON.stringify({ trigger, status: "running" }));
    await store.db
      .prepare("UPDATE automation_runs SET value=? WHERE id=?")
      .run(JSON.stringify({ trigger, status: "failed" }), trigger);
  }
  const events: AutomationTransitionEvent[] = [];
  await outbox.drain(async (event) => {
    events.push(event);
  });
  expect(events).toHaveLength(1);
  expect(events[0]).toMatchObject({ kind: "automation.failed", projectId: "project" });
});
it("reports a created task and one ready for review with what the run needs to read it", async () => {
  const { store, outbox } = await fixture();
  for (const [id, source] of [
    ["own", "automation"],
    ["manual", "manual"],
  ])
    await store.db
      .prepare("INSERT INTO tasks VALUES (?,?)")
      .run(id, JSON.stringify({ status: "todo", projectId: "project", title: "Shop", source }));
  // An upsert that only edits the row creates nothing.
  await store.db
    .prepare("INSERT INTO tasks VALUES (?,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value")
    .run(
      "manual",
      JSON.stringify({ status: "review", projectId: "project", title: "Shop", source: "manual" }),
    );
  const events: AutomationTransitionEvent[] = [];
  await outbox.drain(async (event) => {
    events.push(event);
  });
  expect(events).toMatchObject([
    { kind: "task.created", data: { taskId: "manual", title: "Shop", status: "todo" } },
    { kind: "task.review", data: { taskId: "manual", status: "review" } },
  ]);
});
it("adds the event details to an outbox an earlier Host created and keeps its rows", async () => {
  const { store } = await fixture();
  await store.db.exec(`DROP TABLE automation_event_outbox;
    CREATE TABLE automation_event_outbox (sequence INTEGER PRIMARY KEY AUTOINCREMENT,
      id TEXT NOT NULL UNIQUE, kind TEXT NOT NULL, project_id TEXT);
    INSERT INTO automation_event_outbox(id,kind,project_id) VALUES ('kept','task.finished','project')`);
  const upgraded = new AutomationEventOutbox(store);
  await upgraded.prepare();
  const added = {
    id: "social:one",
    kind: "social.message_received" as const,
    projectId: "project",
    at: 5,
    data: { threadId: "thread" },
  };
  await enqueueAutomationEvent(store, added);
  await enqueueAutomationEvent(store, added);
  const events: AutomationTransitionEvent[] = [];
  await upgraded.drain(async (event) => {
    events.push(event);
  });
  expect(events).toEqual([{ id: "kept", kind: "task.finished", projectId: "project" }, added]);
});
it("keeps no event when no automation service shares the store", async () => {
  const { store } = await fixture();
  await store.db.exec("DROP TABLE automation_event_outbox");
  await enqueueAutomationEvent(store, { id: "social:one", kind: "social.comment_received" });
});
it("skips opening a critical write transaction when draining an empty outbox", async () => {
  const { store, outbox } = await fixture();
  const transaction = vi.spyOn(store, "transaction");
  const consume = vi.fn(async () => undefined);
  await outbox.drain(consume);
  expect(transaction).not.toHaveBeenCalled();
  expect(consume).not.toHaveBeenCalled();
});
