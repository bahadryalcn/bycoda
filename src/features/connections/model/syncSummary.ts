import { t } from "../../../shared/i18n";
import { formatRelativeTime } from "../../../shared/i18n/format";
import { localizeConnectionReason, sanitizeConnectionError } from "./remoteConnection";
import { classifyFailureLifetime } from "./transientFailure";

/** The parts of the sync status this summary reads (structurally the sync feature's status). */
export type SyncSummaryInput = {
  state: "idle" | "syncing" | "ok" | "error" | "unsupported" | "unlinked";
  lastSyncAt?: number;
  lastError?: string;
  pendingOps: number;
  /** Why the machine refuses some of the pending changes, while everything else syncs. */
  refused?: string;
  /** Some changes wait for longer than usual until the machine confirms what protects them. */
  held?: boolean;
};

export type SyncSummary = { tone: "muted" | "warning" | "danger"; text: string };

/** Prefix of a sync error caused by held room privacy protection, not by the machine. */
export const ROOM_PRIVACY_NOT_CONFIRMED = "Room privacy protection is not confirmed";

/** Translates app-owned sync causes and known connection reasons at presentation. */
export function localizeSyncError(message: string): string {
  switch (message) {
    case "Library sync progress could not be saved in this app. Retry sync.":
      return t("Library sync progress could not be saved in this app. Retry sync.");
    case "Library sync stopped because this app cannot read the password of the app lock.":
      return t("Library sync stopped because this app cannot read the password of the app lock.");
    case "Library sync stopped because saved group details could not be read.":
      return t("Library sync stopped because saved group details could not be read.");
    case "Library sync timed out. It will retry later.":
      return t("Library sync timed out. It will retry later.");
    case "Sync ownership is unavailable in this window.":
      return t("Sync ownership is unavailable in this window.");
    case "Sync op exceeds the batch transfer limit":
      return t("Sync op exceeds the batch transfer limit");
    default:
      return localizeConnectionReason(message);
  }
}

function core(status: SyncSummaryInput, now: number): SyncSummary {
  if (status.refused && (status.state === "ok" || status.state === "syncing"))
    return {
      tone: "warning",
      text: t("Some changes did not sync: {p0}", {
        p0: localizeSyncError(sanitizeConnectionError(status.refused)),
      }),
    };
  if (status.held && (status.state === "ok" || status.state === "syncing"))
    return {
      tone: "warning",
      text: t("Some changes wait until this computer confirms their privacy protection"),
    };
  switch (status.state) {
    case "ok":
      return {
        tone: "muted",
        text: status.lastSyncAt
          ? t("Synced {p0}", { p0: formatRelativeTime(status.lastSyncAt, { now }) })
          : t("Synced"),
      };
    case "syncing":
      return { tone: "muted", text: t("Syncing…") };
    case "unsupported":
      return { tone: "warning", text: t("Sync is unavailable. Update the host on this machine.") };
    // "unlinked" (capabilities not read yet: a cold start, a Host still starting) falls to the
    // quiet default; the machine's own connection status explains a lasting outage.
    case "error": {
      if (status.lastError?.startsWith(ROOM_PRIVACY_NOT_CONFIRMED))
        return {
          tone: "warning",
          text: t(
            "Sync is paused until room privacy protection is confirmed. It retries automatically.",
          ),
        };
      if (classifyFailureLifetime(status.lastError) === "transient") {
        return {
          tone: "warning",
          text: t("Sync is paused because this machine did not answer. It retries automatically."),
        };
      }
      const detail = status.lastError
        ? localizeSyncError(sanitizeConnectionError(status.lastError))
        : "";
      return {
        tone: "danger",
        text: t("Sync failed: {p0}", { p0: detail || t("unknown error") }),
      };
    }
    default:
      return { tone: "muted", text: t("Sync has not run yet") };
  }
}

/** One calm line for a machine's sync state; only a real failure is danger. */
export function summarizeSync(status: SyncSummaryInput, now: number, waiting = false): SyncSummary {
  const summary = waiting ? core({ ...status, state: "syncing" }, now) : core(status, now);
  if (status.pendingOps <= 0) return summary;
  return {
    ...summary,
    text: `${summary.text} · ${t("{p0} pending changes", { p0: status.pendingOps })}`,
  };
}
