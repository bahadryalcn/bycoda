import { failureCode } from "./diagnosis/failures";

/** Most failing tools kept; the oldest entry leaves first. */
const MAX_ENTRIES = 200;

// shortcut: in-memory only, so it resets on Host restart; persist it if the owner needs
// failure history across restarts.
const lastFailures = new Map<string, string>();

/** Keyed by project too, so one project's failure never shows up for another project or none. */
const key = (family: string, action: string, projectId: string | null | undefined) =>
  `${family}:${action}:${projectId ?? ""}`;

/** The last failure code of a voice tool call; a later success clears it. */
export function recordVoiceToolOutcome(
  family: string,
  action: string,
  projectId: string | null | undefined,
  code: string | undefined,
) {
  const id = key(family, action, projectId);
  lastFailures.delete(id);
  if (code === undefined) return;
  lastFailures.set(id, code.slice(0, 64));
  if (lastFailures.size > MAX_ENTRIES) lastFailures.delete(lastFailures.keys().next().value!);
}

/** Records the finished voice tool log: an error keeps its code, a completed response clears it. */
export function recordVoiceToolLog(
  log: {
    family?: string | null;
    action: string | null;
    projectId?: string | null;
    outcome: string;
  },
  failure: { code?: unknown; error?: unknown } | undefined,
  disconnected: boolean,
) {
  if (!log.action) return;
  recordVoiceToolOutcome(
    log.family ?? "conversation",
    log.action,
    log.projectId,
    disconnected
      ? "CONNECTION_LOST"
      : log.outcome === "error"
        ? failureCode(
            typeof failure?.code === "string" ? failure.code : "",
            typeof failure?.error === "string" ? failure.error.slice(0, 4096) : "",
            log.action,
          )
        : undefined,
  );
}

export function lastVoiceToolFailure(
  family: string,
  action: string,
  projectId?: string | null,
): string | undefined {
  return lastFailures.get(key(family, action, projectId));
}

export function resetVoiceToolFailures() {
  lastFailures.clear();
}
