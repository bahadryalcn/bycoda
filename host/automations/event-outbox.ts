import type { HostAutomationEvent } from "../../src/features/automations/model/hostAutomations";
import type { HostStore } from "../store";

export type AutomationTransitionEvent = {
  id: string;
  kind: HostAutomationEvent;
  projectId?: string;
  /** When it happened at its source. Older outbox rows can lack this timestamp. */
  at?: number;
  /** What the run needs to read the source. Untrusted text, never instructions. */
  data?: Record<string, unknown>;
};

/** Adds columns an earlier Host's table lacks. */
export async function addMissingColumns(
  store: HostStore,
  table: "automation_event_outbox" | "automation_events",
  columns: Readonly<Record<string, string>>,
): Promise<void> {
  // Two scheduler instances can initialize against the same earlier database.
  await store.transaction(async () => {
    const known = (await store.db.prepare(`PRAGMA table_info(${table})`).all()).map((row) =>
      String(row.name),
    );
    for (const [name, type] of Object.entries(columns))
      if (!known.includes(name))
        await store.db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
  });
}

/** Commits a producer's event with its own transaction; a repeated id is kept once. */
export async function enqueueAutomationEvent(
  store: HostStore,
  event: AutomationTransitionEvent,
): Promise<void> {
  // Without the automation service's prepared table there is nobody to deliver to.
  const ready = await store.db
    .prepare("SELECT 1 FROM pragma_table_info('automation_event_outbox') WHERE name='data'")
    .get();
  if (!ready) return;
  await store.db
    .prepare(
      "INSERT OR IGNORE INTO automation_event_outbox(id,kind,project_id,at,data) VALUES (?,?,?,?,?)",
    )
    .run(
      event.id,
      event.kind,
      event.projectId ?? null,
      event.at ?? null,
      event.data ? JSON.stringify(event.data) : null,
    );
}

// Only tasks the owner or the assistant opened: a task an automation or steward opened
// never triggers an automation, so no automation can trigger itself or another.
const OWNER_TASK =
  "coalesce(json_extract(NEW.value,'$.source'),'') NOT IN ('automation','steward')";
const TASK_DATA =
  "json_object('taskId',NEW.id,'title',substr(json_extract(NEW.value,'$.title'),1,300),'status',json_extract(NEW.value,'$.status'))";

/** SQL triggers commit the event with its source transition, including journal checkpoints. */
export class AutomationEventOutbox {
  private readonly installed = new Set<string>();
  constructor(private readonly store: HostStore) {}

  async prepare(): Promise<void> {
    await this.store.ready;
    await this.store.db.exec(`CREATE TABLE IF NOT EXISTS automation_event_outbox (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE,
      kind TEXT NOT NULL, project_id TEXT, at INTEGER, data TEXT
    )`);
    if (!this.installed.size)
      await addMissingColumns(this.store, "automation_event_outbox", {
        at: "INTEGER",
        data: "TEXT",
      });
    const sources = [
      {
        table: "tasks",
        trigger: "automation_task_created",
        on: "INSERT",
        when: OWNER_TASK,
        kind: "'task.created'",
        project: "json_extract(NEW.value,'$.projectId')",
        data: TASK_DATA,
      },
      {
        table: "tasks",
        trigger: "automation_task_transition",
        on: "UPDATE",
        when: `json_extract(OLD.value,'$.status') IS NOT json_extract(NEW.value,'$.status') AND json_extract(NEW.value,'$.status') IN ('done','blocked','review') AND ${OWNER_TASK}`,
        kind: "CASE json_extract(NEW.value,'$.status') WHEN 'done' THEN 'task.finished' WHEN 'review' THEN 'task.review' ELSE 'task.blocked' END",
        project: "json_extract(NEW.value,'$.projectId')",
        data: TASK_DATA,
      },
      {
        table: "session_state",
        trigger: "automation_session_waiting_transition",
        on: "UPDATE",
        data: "json_object('sessionId',NEW.id)",
        when: "coalesce(json_extract(OLD.summary,'$.needsInput'),0)<>1 AND json_extract(NEW.summary,'$.needsInput')=1",
        kind: "'session.waiting'",
        project: "NEW.project_id",
      },
      {
        table: "automation_runs",
        trigger: "automation_failed_transition",
        on: "UPDATE",
        data: "NULL",
        // Event-triggered failures remain visible but cannot recursively spawn failure automations.
        when: "json_extract(OLD.value,'$.status') IS NOT 'failed' AND json_extract(NEW.value,'$.status')='failed' AND json_extract(NEW.value,'$.trigger') IS NOT 'event'",
        kind: "'automation.failed'",
        project:
          "(SELECT json_extract(value,'$.projectId') FROM automations WHERE id=NEW.automation_id)",
      },
    ];
    for (const source of sources) {
      if (this.installed.has(source.trigger)) continue;
      const exists = await this.store.db
        .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?")
        .get(source.table);
      if (!exists) continue;
      // Replaced once per process, so an earlier definition never outlives its code.
      await this.store.transaction(async () => {
        await this.store.db.exec(`DROP TRIGGER IF EXISTS ${source.trigger}`);
        await this.store.db
          .exec(`CREATE TRIGGER ${source.trigger} AFTER ${source.on} ON ${source.table}
        WHEN ${source.when} BEGIN
          INSERT INTO automation_event_outbox(id,kind,project_id,data,at)
          VALUES ('transition:' || lower(hex(randomblob(16))),${source.kind},${source.project},${source.data},CAST(unixepoch('subsec')*1000 AS INTEGER));
        END`);
      });
      // Cache only once DDL commits; rollback must not leave a false installed flag.
      this.store.afterCommit(() => {
        this.installed.add(source.trigger);
      });
    }
  }

  async drain(
    consume: (event: AutomationTransitionEvent, sequence: number) => Promise<void>,
  ): Promise<void> {
    await this.prepare();
    const pending = await this.store.db.readScope(() =>
      this.store.db.prepare("SELECT 1 FROM automation_event_outbox LIMIT 1").get(),
    );
    if (!pending) return;
    await this.store.transaction(async () => {
      const events = await this.store.db
        .prepare(
          "SELECT sequence,id,kind,project_id,at,data FROM automation_event_outbox ORDER BY sequence LIMIT 100",
        )
        .all();
      for (const event of events) {
        await consume(
          {
            id: String(event.id),
            kind: event.kind as AutomationTransitionEvent["kind"],
            ...(typeof event.project_id === "string" ? { projectId: event.project_id } : {}),
            ...(event.at === null ? {} : { at: Number(event.at) }),
            ...(typeof event.data === "string"
              ? { data: JSON.parse(event.data) as Record<string, unknown> }
              : {}),
          },
          Number(event.sequence),
        );
        await this.store.db
          .prepare("DELETE FROM automation_event_outbox WHERE sequence=? AND id=?")
          .run(event.sequence, event.id);
      }
    }, "critical");
  }
}
