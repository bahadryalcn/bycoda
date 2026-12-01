/**
 * The one-time import of the desktop app's old database (`bycoda.db`) into the Host's own
 * database. The receipt is durable; once it exists only sessions it lists as failed are retried.
 */
export const DESKTOP_IMPORT_STATUS_METHOD = "import.desktop.status";
export const DESKTOP_IMPORT_CAPABILITY = "import.desktop.v1";

export type DesktopImportCounts = {
  /** Desktop conversations the Host did not have, now imported. */
  sessions: number;
  /** Host conversations replaced by a newer desktop copy that continued them. */
  sessionsUpdated: number;
  /** Conversations whose Host copy already holds every desktop block. */
  sessionsKeptHost: number;
  /** The desktop copy has blocks the kept Host copy lacks. */
  sessionsDiverged: number;
  /** Drafts, ask-only and blank chats, remote folders, deleted ids. */
  sessionsSkipped: number;
  sessionsFailed: number;
  divergedSessionIds: string[];
  /** Retried at each Host start until none is left. */
  failedSessionIds: string[];
  notes: number;
  noteImages: number;
  composerDrafts: number;
  /** Assistant Room drafts, kept as backups. Absent in a receipt older than this import. */
  assistantDrafts?: number;
  /** Unsaved editor text the old desktop store retained; text already saved is skipped. */
  editorDrafts: number;
  reminders: number;
  queues: number;
  automationsPending: number;
  /** Notes, drafts, editor text, reminders and queues that could not be copied; the log names each. */
  recordsFailed: number;
};

export type DesktopImportState =
  /** No desktop database was found; nothing to import. */
  | { state: "absent" }
  /** The desktop app still runs a turn; the Host retries later. */
  | { state: "waiting"; reason: string; sinceMs: number }
  | { state: "imported"; source: string; importedAt: number; counts: DesktopImportCounts }
  | { state: "failed"; error: string; atMs: number };
