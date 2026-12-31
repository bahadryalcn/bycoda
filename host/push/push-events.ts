import type { HostSessionSummary } from "../../src/features/connections/model/protocol";
import { truncateGraphemes } from "../../src/shared/lib/text/truncate";

/** The moments that reach a phone; the desktop uses the same three. */
export type PushEventKind = "finished" | "input" | "failed";

export const PUSH_EVENT_KINDS: readonly PushEventKind[] = ["finished", "input", "failed"];

const PROJECT_NAME_MAX = 60;
const SESSION_TITLE_MAX = 100;

/** One line of a banner: a stray line break would split it, and phones cut long text anyway. */
function pushLabel(value: string | undefined, max: number): string | undefined {
  const clean = value?.replace(/[\s\p{Cc}]+/gu, " ").trim();
  return clean ? truncateGraphemes(clean, max) : undefined;
}

type InputKind = HostSessionSummary["inputKind"];
export type PushEvent = {
  kind: PushEventKind;
  sessionId: string;
  projectId: string;
  /** Names the owner gave; a push carries them only for a project known to be visible. */
  projectName?: string;
  sessionTitle?: string;
  inputKind?: InputKind;
};

export type SessionPushState = {
  status: HostSessionSummary["status"];
  needsInput: boolean;
  inputKind?: InputKind;
  failedTurn?: string;
  delegatedWaiting?: boolean;
};

export type PushSnapshot = Map<string, SessionPushState>;

/** Drafts, archived rows and delegated children have no banner of their own, as on the desktop. */
export function notifies(session: HostSessionSummary): boolean {
  return !session.delegationParent && !session.draft && !session.archived;
}

/** Identifies the failed turn of a session; undefined while its last turn did not fail. */
export function failedTurnOf(session: HostSessionSummary): string | undefined {
  return session.issue === "failed"
    ? (session.issueTurnId ?? `updated:${session.updatedAt}`)
    : undefined;
}

function stateOf(session: HostSessionSummary): SessionPushState {
  const delegatedWaiting = session.waiting?.kind === "delegated";
  return {
    status: session.status,
    needsInput: session.needsInput === true,
    inputKind: session.needsInput ? session.inputKind : undefined,
    ...(session.issue === "failed" ? { failedTurn: failedTurnOf(session) } : {}),
    ...(delegatedWaiting ? { delegatedWaiting: true } : {}),
  };
}

const IDLE: SessionPushState = { status: "idle", needsInput: false };

/**
 * Compares two list reads. Without a previous read the result is only a
 * baseline, so a Host restart or a new registration does not replay old state.
 * A session that appears between reads starts from idle. One read yields at
 * most one event per session: input outranks failure, failure outranks finish,
 * a turn yielding to running delegated children is not finished yet, and a turn
 * the user interrupted is neither.
 */
export function detectPushEvents(
  previous: PushSnapshot | undefined,
  sessions: readonly HostSessionSummary[],
): { events: PushEvent[]; next: PushSnapshot } {
  const next: PushSnapshot = new Map();
  const events: PushEvent[] = [];
  for (const session of sessions) {
    // A delegated child tells its owner only that it waits: nobody else can answer it.
    const child = !!session.delegationParent;
    if (child ? session.draft || session.archived : !notifies(session)) continue;
    const current = stateOf(session);
    next.set(session.id, current);
    if (!previous) continue;
    const before = previous.get(session.id) ?? IDLE;
    const wasActive = before.status === "running" || before.delegatedWaiting === true;
    const nowFinished =
      current.status === "idle" && !current.delegatedWaiting && !current.needsInput;
    const kind: PushEventKind | undefined =
      current.needsInput &&
      (!before.needsInput ||
        (current.inputKind && before.inputKind && current.inputKind !== before.inputKind))
        ? "input"
        : current.failedTurn && current.failedTurn !== before.failedTurn
          ? "failed"
          : wasActive && nowFinished
            ? "finished"
            : undefined;
    if (!kind || (child && kind !== "input")) continue;
    const projectName = pushLabel(session.repo, PROJECT_NAME_MAX);
    const sessionTitle = pushLabel(session.title, SESSION_TITLE_MAX);
    events.push({
      kind,
      sessionId: session.id,
      projectId: session.projectId,
      ...(projectName ? { projectName } : {}),
      ...(sessionTitle ? { sessionTitle } : {}),
      ...(kind === "input" && current.inputKind ? { inputKind: current.inputKind } : {}),
    });
  }
  return { events, next };
}
