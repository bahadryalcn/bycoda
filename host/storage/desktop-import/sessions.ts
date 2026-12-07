import { basename } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { parseRemotePath } from "../../../src/features/connections/model/remoteProjects";
import type { HostSession } from "../../../src/features/connections/model/protocol";
import type { Block, Session } from "../../../src/features/sessions/model/session";
import { assistantSessionManagement } from "../../../src/features/sessions/model/sessionProvenance";
import {
  isOwnerStoppedTurn,
  isTurnInterruptionNotice,
} from "../../../src/features/sessions/model/turnInterruption";
import { ingestRecordedAttachments } from "../../attachments/attachment-ingest";
import type { HostStore } from "../../store";
import type { SessionQueues } from "../../sessions/session-queue";
import { projectlessSessionCwd } from "../../sessions/projectless-scope";
import { hasTable, parseJson } from "./source";

export type ImportLog = (message: string, detail?: unknown) => void;
export type SessionImportCounts = {
  /** Desktop sessions the Host did not have. */
  created: number;
  /** Host sessions replaced by a newer desktop copy. */
  updated: number;
  /** Sessions whose Host copy already holds every desktop block. */
  keptHost: number;
  /** The desktop copy has blocks the kept Host copy lacks. */
  diverged: number;
  /** Drafts, ask-only chats, blank chats, remote folders, deleted ids. */
  skipped: number;
  failed: number;
  divergedIds: string[];
  /** Unreadable or unwritable sessions; a later run retries exactly these. */
  failedIds: string[];
};

type Row = Record<string, unknown>;
const COLUMNS = [
  "id",
  "cwd",
  "harness",
  "model",
  "model_settings",
  "runtime_mode",
  "title",
  "provider_session_id",
  "blocks_json",
  "created_at",
  "updated_at",
  "last_activity_at",
  "branch",
  "context_used",
  "context_window",
  "archived",
  "worktree_cwd",
  "pinned",
  "linked_work_item_json",
  "provider_account_id",
  "worktree_removed",
  "automation_id",
  "rewind_history_json",
  "pending_context_replay",
  "assistant_management_json",
];
const HEAD_COLUMNS = ["is_draft", "inbox_ask", "has_user_message"];

/** A select list that tolerates a desktop schema older than the columns this reads. */
function selectList(db: DatabaseSync, table: string, wanted: readonly string[]): string {
  const present = new Set(
    db
      .prepare(`SELECT name FROM pragma_table_info('${table}')`)
      .all()
      .map((row) => String(row.name)),
  );
  return wanted.map((name) => (present.has(name) ? name : `NULL AS ${name}`)).join(",");
}

const finiteOrUndefined = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;
const text = (value: unknown) => (typeof value === "string" && value ? value : undefined);

/** Every field of a desktop row as a Host session, without the project it belongs to. */
function sessionFromRow(row: Row, blocks: Block[]): Session {
  const managedBy = assistantSessionManagement(parseJson(row.assistant_management_json));
  const contextUsed = finiteOrUndefined(row.context_used);
  const contextWindow = finiteOrUndefined(row.context_window);
  const linked = parseJson(row.linked_work_item_json);
  const rewind = parseJson(row.rewind_history_json);
  const worktreeCwd = text(row.worktree_cwd);
  return {
    ...(managedBy ? { managedBy } : {}),
    id: String(row.id),
    harness: String(row.harness) as Session["harness"],
    model: String(row.model ?? ""),
    modelSettings: (parseJson(row.model_settings) as Record<string, string> | undefined) ?? {},
    runtimeMode: row.runtime_mode as Session["runtimeMode"],
    title: String(row.title ?? ""),
    // Where the provider ran: the selected worktree, else the project folder.
    cwd: worktreeCwd ?? String(row.cwd),
    ...(text(row.provider_session_id)
      ? { providerSessionId: String(row.provider_session_id) }
      : {}),
    ...(text(row.provider_account_id)
      ? { providerAccountId: String(row.provider_account_id) }
      : {}),
    ...(text(row.pending_context_replay)
      ? { pendingContextReplay: String(row.pending_context_replay) }
      : {}),
    ...(text(row.branch) ? { branch: String(row.branch) } : {}),
    ...(worktreeCwd ? { worktreeCwd } : {}),
    ...(linked && typeof linked === "object" ? { linkedWorkItem: linked as never } : {}),
    ...(text(row.automation_id) ? { automationId: String(row.automation_id) } : {}),
    ...(Number(row.worktree_removed) ? { worktreeRemoved: true } : {}),
    ...(Array.isArray(rewind) && rewind.length ? { rewindHistory: rewind as never } : {}),
    ...(contextUsed !== undefined
      ? {
          context: {
            used: contextUsed,
            ...(contextWindow !== undefined ? { window: contextWindow } : {}),
          },
        }
      : {}),
    blocks,
  };
}

/** Whether `desktop` holds every block of `host`, in order: the desktop copy only continued it. */
function continues(host: readonly Block[], desktop: readonly Block[]): boolean {
  return (
    desktop.length >= host.length && host.every((block, index) => desktop[index]?.id === block.id)
  );
}

/**
 * Follow-up marks written by 0.7.32: a refused (`undelivered`) or never written (`pending`)
 * follow-up is now a plain draft, the way the owner left it; only `uncertain` stays marked.
 */
function withoutLegacyFollowUpMarks(blocks: Block[]): Block[] {
  return blocks.map((block) => {
    const mark = block.followUpDelivery as string | undefined;
    if (mark !== "undelivered" && mark !== "pending") return block;
    const { followUpDelivery: _legacy, ...plain } = block;
    return plain;
  });
}

const yieldToEventLoop = () => new Promise<void>((resolve) => setImmediate(resolve));

/** The desktop kept pasted files in a temp folder the OS cleans; the Host keeps its own copy. */
async function keepRecordedFiles(
  store: HostStore,
  blocks: Block[],
  id: string,
  log: ImportLog,
): Promise<void> {
  await ingestRecordedAttachments(store, blocks).catch((error: unknown) =>
    log(`could not keep the attachments of session ${id}`, error),
  );
}

/**
 * An import from before conversations without a project went to the reserved scope filed them
 * under a project with cwd "~", where every turn fails and the bogus project shows on every
 * device. Moves those that are not running into the reserved scope with a scratch folder, then
 * drops the "~" project once nothing refers to it. Idempotent, so every Host start may run it.
 */
export async function repairDesktopHomeProject(store: HostStore, log: ImportLog): Promise<number> {
  const homes = await store.db.prepare("SELECT id FROM projects WHERE cwd='~'").all();
  let moved = 0;
  for (const home of homes) {
    const projectId = String(home.id);
    const rows = await store.db
      .prepare("SELECT id FROM session_state WHERE project_id=?")
      .all(projectId);
    for (const row of rows) {
      const id = String(row.id);
      const current = await store.session(id);
      if (current.status === "running") continue;
      const homeCwd = current.session.cwd === "~" && !current.session.worktreeCwd;
      // Computed outside the write: the authority callback is SQL-only.
      const cwd = homeCwd ? await projectlessSessionCwd(`desktop-import:${id}`) : undefined;
      const scope = (await store.ensureProjectlessScope()).id;
      await store.withAuthorityGeneration(id, undefined, async () => {
        const latest = await store.session(id);
        if (latest.status === "running" || latest.projectId !== projectId) return;
        await store.save(
          {
            ...latest,
            projectId: scope,
            revision: latest.revision + 1,
            session:
              cwd && latest.session.cwd === "~" ? { ...latest.session, cwd } : latest.session,
          },
          { type: "session.metadata", patch: {} },
        );
        moved++;
      });
    }
    if (await projectInUse(store, projectId)) {
      log(`project "~" (${projectId}) still has records; it is kept`);
      continue;
    }
    await store.db.prepare("DELETE FROM projects WHERE id=? AND cwd='~'").run(projectId);
  }
  return moved;
}

/** Whether any row of any table still names this project in its `project_id` column. */
async function projectInUse(store: HostStore, projectId: string): Promise<boolean> {
  const tables = await store.db
    .prepare(
      "SELECT m.name AS name FROM sqlite_master m JOIN pragma_table_info(m.name) p WHERE m.type='table' AND p.name='project_id'",
    )
    .all();
  for (const table of tables) {
    const name = String(table.name).replaceAll('"', '""');
    if (await store.db.prepare(`SELECT 1 FROM "${name}" WHERE project_id=? LIMIT 1`).get(projectId))
      return true;
  }
  return false;
}

/**
 * Copies every desktop conversation the Host lacks into host.db, keeping its id, and replaces a
 * Host copy only with a newer desktop copy that continues it. An older desktop copy never wins,
 * even with more blocks: the Host may have rewound the conversation. It is reported as diverged
 * so nothing is dropped unnoticed. Blocks are already in the Host
 * transcript format (the Host has always adopted them verbatim), so only the follow-up marks of 0.7.32 are converted.
 * Each session is its own transaction: a failure costs that session only, and a rerun skips
 * what is already imported.
 */
export async function importDesktopSessions(input: {
  store: HostStore;
  db: DatabaseSync;
  log: ImportLog;
  shouldStop?: () => boolean;
  /** Limits the run to these sessions: the failures of an earlier run. */
  only?: ReadonlySet<string>;
  /** The Host's own queues: what they hold for a session created here waits for the owner. */
  queues: Pick<SessionQueues, "get" | "hold">;
  /** Called with the ids of sessions written, e.g. to bind them to their provider. */
  onWritten?: (ids: string[]) => Promise<void> | void;
}): Promise<SessionImportCounts> {
  const { store, db, log } = input;
  const counts: SessionImportCounts = {
    created: 0,
    updated: 0,
    keptHost: 0,
    diverged: 0,
    skipped: 0,
    failed: 0,
    divergedIds: [],
    failedIds: [],
  };
  const source = hasTable(db, "session_transcripts") ? "session_transcripts" : "sessions";
  const deleted = new Set<string>();
  if (hasTable(db, "session_deletions"))
    for (const row of db.prepare("SELECT session_id FROM session_deletions").all())
      deleted.add(String(row.session_id));
  const heads = db
    .prepare(
      `SELECT ${selectList(db, "sessions", ["id", "cwd", "updated_at", ...HEAD_COLUMNS])} FROM sessions ORDER BY updated_at DESC`,
    )
    .all();
  const rowSql = `SELECT ${selectList(db, source, COLUMNS)} FROM ${source} WHERE id=?`;
  const projects = new Map<string, string>();
  const projectFor = async (cwd: string) => {
    let id = projects.get(cwd);
    if (!id) {
      id = (await store.addProject(cwd, basename(cwd) || cwd)).id;
      projects.set(cwd, id);
    }
    return id;
  };
  const written: string[] = [];
  for (const head of heads) {
    // A stopping Host leaves the rest for its next start; nothing is half-recorded.
    if (input.shouldStop?.()) break;
    const id = String(head.id);
    if (input.only && !input.only.has(id)) continue;
    try {
      if (
        deleted.has(id) ||
        Number(head.is_draft) ||
        head.inbox_ask ||
        // An older schema has no such column: every row there has a message.
        (head.has_user_message !== null && !Number(head.has_user_message)) ||
        parseRemotePath(String(head.cwd))
      ) {
        counts.skipped++;
        continue;
      }
      const desktopUpdatedAt = Number(head.updated_at);
      const existing = await store.db
        .prepare("SELECT revision, updated_at FROM session_state WHERE id=?")
        .get(id);
      if (
        !existing &&
        (await store.db.prepare("SELECT 1 FROM deleted_sessions WHERE id=?").get(id))
      ) {
        counts.skipped++;
        continue;
      }
      const row = db.prepare(rowSql).get(id) as Row | undefined;
      const parsed = row ? (parseJson(row.blocks_json) as Block[] | undefined) : undefined;
      if (!row || !Array.isArray(parsed)) {
        log(`desktop transcript ${id} is unreadable; not imported`);
        counts.failed++;
        counts.failedIds.push(id);
        continue;
      }
      const blocks = withoutLegacyFollowUpMarks(parsed);
      const session = sessionFromRow(row, blocks);
      const tail = blocks.slice(-2);
      const interrupted = !isOwnerStoppedTurn(tail) && isTurnInterruptionNotice(tail.at(-1));
      const updatedAt = Number(row.updated_at);
      const fields = {
        status: (interrupted ? "interrupted" : "idle") as HostSession["status"],
        lastActivityAt: Number(row.last_activity_at ?? updatedAt),
        createdAt: Number(row.created_at) || updatedAt,
        updatedAt,
        archived: !!Number(row.archived),
        pinned: !!Number(row.pinned),
      };
      if (!existing) {
        // The Host may hold messages it could not send while the desktop owned this conversation.
        // Creating the session lifts that, and the next Host start would run them. Held first,
        // so no failure in between leaves them ready to send.
        if ((await input.queues.get(id)).messages.length)
          await input.queues.hold(
            id,
            "This conversation was imported from the desktop app. Review its queued messages before sending them.",
          );
        // A conversation without a project had cwd "~" on the desktop. The Host keeps those in
        // its reserved scope with a scratch folder; "~" is no directory a turn can run in, and
        // no project. One in a worktree keeps running there.
        const projectless = String(row.cwd) === "~";
        await store.save(
          {
            session:
              projectless && !session.worktreeCwd
                ? { ...session, cwd: await projectlessSessionCwd(`desktop-import:${id}`) }
                : session,
            ...(session.managedBy ? { managedBy: session.managedBy } : {}),
            projectId: projectless
              ? (await store.ensureProjectlessScope()).id
              : await projectFor(String(row.cwd)),
            revision: 1,
            ...fields,
          },
          { type: "imported" },
        );
        counts.created++;
        written.push(id);
        await keepRecordedFiles(store, blocks, id, log);
      } else {
        const host = await store.session(id);
        if (
          desktopUpdatedAt <= Number(existing.updated_at ?? 0) ||
          host.status === "running" ||
          !continues(host.session.blocks, blocks)
        ) {
          // Never merge. The timestamp alone does not prove the Host copy is complete.
          const held = new Set(host.session.blocks.map((block) => block.id));
          if (blocks.every((block) => held.has(block.id))) counts.keptHost++;
          else {
            log(`session ${id} has desktop blocks the Host lacks; the Host copy was kept`);
            counts.diverged++;
            counts.divergedIds.push(id);
          }
          await yieldToEventLoop();
          continue;
        }
        await store.save(
          {
            ...host,
            ...fields,
            session: { ...host.session, ...session },
            projectId: host.projectId,
            revision: host.revision + 1,
          },
          { type: "imported" },
        );
        counts.updated++;
        written.push(id);
        await keepRecordedFiles(store, blocks, id, log);
      }
    } catch (error) {
      counts.failed++;
      counts.failedIds.push(id);
      log(`could not import session ${id}`, error);
    }
    await yieldToEventLoop();
  }
  if (written.length && input.onWritten)
    await Promise.resolve(input.onWritten(written)).catch((error: unknown) =>
      log("could not bind imported sessions to their providers", error),
    );
  return counts;
}
