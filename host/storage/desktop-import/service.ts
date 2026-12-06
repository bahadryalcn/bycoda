import type {
  DesktopImportCounts,
  DesktopImportState,
} from "../../../src/shared/model/host-contracts/desktop-import";
import { elapsedSince, monotonicNow } from "../../../src/shared/lib/time/timestamps";
import type { HostStore } from "../../store";
import type { SessionQueues } from "../../sessions/session-queue";
import { importAssistantDrafts } from "./assistant-drafts";
import { hasNativeIdentityFor, readNativeIdentity, saveNativeIdentity } from "./identity";
import { importDesktopRecords } from "./records";
import { importDesktopSessions, repairDesktopHomeProject, type ImportLog } from "./sessions";
import {
  desktopImportPaths,
  inFlightSessions,
  lastDesktopWrite,
  openDesktopDatabase,
} from "./source";

/** An in-flight row whose database has been silent this long belongs to a dead desktop run. */
const STALE_IN_FLIGHT_MS = 30 * 60_000;
const RETRY_WAITING_MS = 60_000;
const RETRY_FAILED_MS = 10 * 60_000;

export type DesktopImportOptions = {
  /** Host data directory: note images are copied below `note-assets/` here. */
  dataDir: string;
  /** Databases to import; defaults to the desktop app's own location on this machine. */
  paths?: () => string[];
  log?: ImportLog;
  now?: () => number;
  /** The live Host queues, read when the import runs. */
  queues: () => Pick<SessionQueues, "get" | "hold">;
  /** Called with ids of sessions the import wrote, e.g. to bind them to their providers. */
  onSessionsWritten?: (ids: string[]) => Promise<void> | void;
};

const emptyCounts = (): DesktopImportCounts => ({
  sessions: 0,
  sessionsUpdated: 0,
  sessionsKeptHost: 0,
  sessionsDiverged: 0,
  sessionsSkipped: 0,
  sessionsFailed: 0,
  divergedSessionIds: [],
  failedSessionIds: [],
  notes: 0,
  noteImages: 0,
  composerDrafts: 0,
  assistantDrafts: 0,
  editorDrafts: 0,
  reminders: 0,
  queues: 0,
  automationsPending: 0,
  recordsFailed: 0,
});

/**
 * One-time copy of the desktop app's old database into host.db. A durable receipt row per
 * source file ends it; until then every Host start repeats it (the work is idempotent). A
 * receipt that lists failed sessions retries only those at the next start: repeating the
 * records would bring back notes deleted and drafts sent since. It
 * never writes to the desktop database and waits while the desktop still runs a turn.
 */
export class DesktopImport {
  declare private readonly store: HostStore;
  declare private readonly options: DesktopImportOptions;
  private current: DesktopImportState = { state: "absent" };
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<DesktopImportState> | undefined;
  private closed = false;
  declare private readonly log: ImportLog;
  declare private readonly now: () => number;

  constructor(store: HostStore, options: DesktopImportOptions) {
    this.store = store;
    this.options = options;
    this.now = options.now ?? Date.now;
    this.log =
      options.log ??
      ((message, detail) =>
        detail === undefined
          ? console.warn(`[bycoda] desktop import: ${message}`)
          : console.warn(`[bycoda] desktop import: ${message}`, detail));
  }

  status(): DesktopImportState {
    return this.current;
  }

  /** Runs in the background: now, and again later while the desktop still runs a turn. */
  start(): void {
    this.schedule(0);
  }

  close(): Promise<void> {
    this.closed = true;
    clearTimeout(this.timer);
    return (
      this.running?.then(
        () => undefined,
        () => undefined,
      ) ?? Promise.resolve()
    );
  }

  private schedule(delayMs: number): void {
    if (this.closed) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      void this.runOnce()
        .then((state) => {
          if (state.state === "waiting") this.schedule(RETRY_WAITING_MS);
          else if (state.state === "failed") this.schedule(RETRY_FAILED_MS);
        })
        .catch((error: unknown) => this.log("unexpected failure", error));
    }, delayMs);
    this.timer.unref();
  }

  runOnce(): Promise<DesktopImportState> {
    return (this.running ??= this.importAll().finally(() => {
      this.running = undefined;
    }));
  }

  private async importAll(): Promise<DesktopImportState> {
    await this.store.ready;
    await this.store.db.scope(() =>
      this.store.db.exec(`CREATE TABLE IF NOT EXISTS desktop_import_receipts (
        source TEXT PRIMARY KEY, imported_at INTEGER NOT NULL, counts TEXT NOT NULL)`),
    );
    // Repairs what an earlier import filed under "~", even once the desktop database is gone.
    await repairDesktopHomeProject(this.store, this.log).catch((error: unknown) =>
      this.log('could not move conversations out of the "~" project', error),
    );
    const sources = (this.options.paths ?? desktopImportPaths)();
    if (!sources.length) return (this.current = { state: "absent" });
    let latest: DesktopImportState = { state: "absent" };
    for (const source of sources) {
      latest = await this.importSource(source).catch((error: unknown): DesktopImportState => {
        this.log(`import of ${source} failed`, error);
        return {
          state: "failed",
          error: error instanceof Error ? error.message : String(error),
          atMs: this.now(),
        };
      });
      this.current = latest;
      if (latest.state === "waiting" || latest.state === "failed") break;
    }
    return latest;
  }

  /** Best effort: a missing or unreadable old database only means old links stay unresolved. */
  private async keepNativeIdentity(source: string): Promise<void> {
    try {
      if (await hasNativeIdentityFor(this.store.db, source)) return;
      const db = openDesktopDatabase(source);
      try {
        const identity = readNativeIdentity(db);
        if (identity) await saveNativeIdentity(this.store.db, identity, source);
      } finally {
        db.close();
      }
    } catch (error) {
      this.log(`could not read the store identity of ${source}`, error);
    }
  }

  /**
   * An import from before assistant drafts were copied learns them now. They only become
   * backups, so this cannot bring back anything the owner sent or removed.
   */
  private async keepAssistantDrafts(
    source: string,
    importedAt: number,
    counts: DesktopImportCounts,
  ): Promise<DesktopImportCounts> {
    if (counts.assistantDrafts !== undefined) return counts;
    try {
      const db = openDesktopDatabase(source);
      try {
        const assistantDrafts = await importAssistantDrafts(this.store, db, this.log);
        const next = { ...counts, assistantDrafts };
        await this.saveReceipt(source, importedAt, next);
        return next;
      } finally {
        db.close();
      }
    } catch (error) {
      this.log(`could not read the assistant drafts of ${source}`, error);
      return counts;
    }
  }

  private async saveReceipt(
    source: string,
    importedAt: number,
    counts: DesktopImportCounts,
  ): Promise<void> {
    await this.store.transaction(async () => {
      await this.store.db
        .prepare(
          "INSERT OR REPLACE INTO desktop_import_receipts(source,imported_at,counts) VALUES(?,?,?)",
        )
        .run(source, importedAt, JSON.stringify(counts));
    }, "critical");
  }

  private async importSource(source: string): Promise<DesktopImportState> {
    const receipt = await this.store.db
      .prepare("SELECT imported_at, counts FROM desktop_import_receipts WHERE source=?")
      .get(source);
    const previous = receipt && (JSON.parse(String(receipt.counts)) as DesktopImportCounts);
    if (receipt && previous && !previous.failedSessionIds.length) {
      // An import from before the identity was kept learns it now, without repeating any record.
      await this.keepNativeIdentity(source);
      const importedAt = Number(receipt.imported_at);
      return {
        state: "imported",
        source,
        importedAt,
        counts: await this.keepAssistantDrafts(source, importedAt, previous),
      };
    }
    const startedAt = monotonicNow();
    const db = openDesktopDatabase(source);
    try {
      const live = inFlightSessions(db);
      if (live.length && this.now() - lastDesktopWrite(source) < STALE_IN_FLIGHT_MS) {
        this.log(`the desktop still runs ${live.length} turn(s); the import waits`);
        return {
          state: "waiting",
          reason: `The desktop app is still running ${live.length} conversation turn(s).`,
          sinceMs: this.now(),
        };
      }
      if (live.length)
        this.log(
          `ignoring ${live.length} in-flight row(s) of a desktop database idle for a long time`,
        );
      const identity = readNativeIdentity(db);
      if (identity) await saveNativeIdentity(this.store.db, identity, source);
      const counts = previous ?? emptyCounts();
      const sessions = await importDesktopSessions({
        store: this.store,
        db,
        log: this.log,
        shouldStop: () => this.closed,
        queues: this.options.queues(),
        ...(previous ? { only: new Set(previous.failedSessionIds) } : {}),
        onWritten: this.options.onSessionsWritten,
      });
      // Stopped midway: no receipt, so the next start finishes the job.
      if (this.closed) return this.current;
      counts.sessions += sessions.created;
      counts.sessionsUpdated += sessions.updated;
      counts.sessionsKeptHost += sessions.keptHost;
      counts.sessionsDiverged += sessions.diverged;
      counts.sessionsSkipped += sessions.skipped;
      counts.sessionsFailed = sessions.failed;
      counts.divergedSessionIds.push(...sessions.divergedIds);
      counts.failedSessionIds = sessions.failedIds;
      if (!previous)
        Object.assign(
          counts,
          await importDesktopRecords({
            store: this.store,
            db,
            desktopPath: source,
            hostDataDir: this.options.dataDir,
            log: this.log,
          }),
        );
      else if (counts.assistantDrafts === undefined)
        counts.assistantDrafts = await importAssistantDrafts(this.store, db, this.log);
      const importedAt = this.now();
      await this.saveReceipt(source, importedAt, counts);
      this.log(
        `imported ${source} in ${Math.round(elapsedSince(startedAt))} ms: ${JSON.stringify(counts)}`,
      );
      return { state: "imported", source, importedAt, counts };
    } finally {
      db.close();
    }
  }
}
