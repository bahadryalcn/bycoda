import {
  HARNESS_TITLE,
  sessionDisplayTitle,
  sessionNeedsInput,
  type Block,
  type Session,
} from "../../sessions/public/session";
import { isHiddenDiscussion } from "../../sessions/public/discussionVisibility";
import { t } from "../../../shared/i18n";
import { truncateGraphemes } from "../../../shared/lib/text/truncate";
import { deriveActivityDock, dockTurnOpen } from "../../sessions/model/activityDock";
import { executionUserIndex } from "../../sessions/model/executionTurn";
import { sessionTurnStatus } from "../../sessions/model/sessionIssue";
import type { NotificationPermission } from "./notifications";

/** The three moments that reach the user outside the window. */
export type AttentionKind = "finished" | "failed" | "input";

export type NotificationPayload = {
  /** Session a click opens. */
  sessionId: string;
  kind: AttentionKind;
  usageLimited?: boolean;
  title: string;
  subtitle: string;
  body: string;
  /** Kept so a burst can name its projects and sessions. */
  projectName: string;
  sessionTitle: string;
};

const SUMMARY_MAX = 140;

/** Blocks since the user's latest prompt: the turn that just ended. */
function latestTurn(blocks: Block[]): Block[] {
  for (let i = blocks.length - 1; i >= 0; i--) {
    if (blocks[i].role === "user" && !blocks[i].draft) {
      return blocks.slice(i + 1);
    }
  }
  return blocks;
}

/** The latest message sent, which can steer a running turn. */
export function latestMessage({ blocks }: Pick<Session, "blocks">): Block | undefined {
  for (let i = blocks.length - 1; i >= 0; i--) {
    if (blocks[i].role === "user" && !blocks[i].draft) return blocks[i];
  }
  return undefined;
}

/** Identifies the turn, so a finish announced early is not announced twice. */
export function turnKey(session: Pick<Session, "blocks">): string {
  return latestMessage(session)?.id ?? "";
}

/** The message that started the latest turn, however often it was steered since. */
export function turnPrompt({ blocks }: Pick<Session, "blocks">): Block | undefined {
  return blocks[executionUserIndex(blocks, (user) => !user.draft)];
}

/**
 * When the latest turn ended, when the session knows it (start plus work time). Absent for a
 * turn without timing: the caller then uses the moment it noticed the end. A message that steers
 * a turn has no time of its own; the Host's list gives the same end as `completedAt`.
 */
export function turnEndedAt(session: Pick<Session, "blocks">): number | undefined {
  const block = turnPrompt(session);
  const end = (block?.startedAt ?? NaN) + (block?.durationMs ?? NaN);
  return Number.isFinite(end) && end > 0 ? end : undefined;
}

/** The block id of the latest error of the turn: two error events are two blocks, whatever
 * their text, and the same error block is one event however its text is summarized. */
export function turnErrorId(session: Pick<Session, "blocks">): string {
  const turn = latestTurn(session.blocks as Block[]);
  for (let i = turn.length - 1; i >= 0; i--) {
    if (turn[i].notice === "error") return turn[i].id;
  }
  return "";
}

export type TurnOutcome = "finished" | "failed" | "interrupted" | "usage-limited";

/**
 * How the turn that just ended went. An error notice, a provider usage-limit
 * flag, or a reply that is only a limit/auth refusal is a failure; a stop the
 * user asked for is neither failure nor finish.
 */
export function turnOutcome(session: Session): TurnOutcome {
  const turn = latestTurn(session.blocks);
  const status = sessionTurnStatus({ ...session, busy: false, continuingElsewhere: false });
  if (status === "stopped") return "interrupted";
  if (status === "failed" || status === "usage-limited") return status;
  return turn.some((block) => block.notice === "interrupt") ? "interrupted" : "finished";
}

function lastAssistantText(turn: Block[]): string {
  for (let i = turn.length - 1; i >= 0; i--) {
    const block = turn[i];
    if (block.role === "assistant" && block.text.trim()) return block.text;
  }
  return "";
}

/** The last non-empty line, with list/heading markers and fences removed. */
export function lastLine(text: string, max = SUMMARY_MAX): string {
  const line =
    text
      .split(/\r?\n/)
      .map((part) =>
        part
          .replace(/^[\s>#*+-]+/, "")
          .replace(/\s+/g, " ")
          .trim(),
      )
      .filter((part) => part && !part.startsWith("```"))
      .pop() ?? "";
  return truncateGraphemes(line, max);
}

function firstLine(text: string, max = SUMMARY_MAX): string {
  const line =
    text
      .split(/\r?\n/)
      .map((part) => part.replace(/\s+/g, " ").trim())
      .find(Boolean) ?? "";
  return truncateGraphemes(line, max);
}

export type SessionPhase = "idle" | "working" | "waiting" | "background" | "needs-input";

type PhaseInputs = {
  busy: boolean;
  pendingQuestion: boolean;
  pendingOwnerApproval: boolean | undefined;
  backgroundTasks: string[] | undefined;
  backgroundAgents: number | undefined;
  delegatedRunning: boolean;
};

// The dock walks every block, so the phase rides on the immutable block array's
// identity plus the other dock inputs: a flush that changed another session
// (or only this one's title) does not rescan this transcript.
const phaseScans = new WeakMap<Block[], { inputs: PhaseInputs; phase: SessionPhase }>();

function samePhaseInputs(a: PhaseInputs, b: PhaseInputs): boolean {
  return (
    a.busy === b.busy &&
    a.pendingQuestion === b.pendingQuestion &&
    a.pendingOwnerApproval === b.pendingOwnerApproval &&
    a.backgroundAgents === b.backgroundAgents &&
    a.delegatedRunning === b.delegatedRunning &&
    (a.backgroundTasks === b.backgroundTasks ||
      (a.backgroundTasks?.length === b.backgroundTasks?.length &&
        (a.backgroundTasks ?? []).every((task, i) => task === b.backgroundTasks?.[i])))
  );
}

/** The composer dock's state for a session, without the "done" afterglow. */
export function sessionPhase(session: Session, delegatedRunning = false): SessionPhase {
  const inputs: PhaseInputs = {
    busy: dockTurnOpen(session),
    pendingQuestion: session.pendingQuestion != null,
    pendingOwnerApproval: session.pendingOwnerApproval,
    backgroundTasks: session.backgroundTasks,
    backgroundAgents: session.backgroundAgents,
    delegatedRunning,
  };
  const cached = phaseScans.get(session.blocks);
  if (cached && samePhaseInputs(cached.inputs, inputs)) return cached.phase;
  const { state } = deriveActivityDock({ blocks: session.blocks, ...inputs, unseenDone: false });
  // Yielding while delegated child sessions still run is waiting, never idle or finished.
  const phase: SessionPhase =
    state === "done" || state === "idle" ? (delegatedRunning ? "waiting" : "idle") : state;
  phaseScans.set(session.blocks, {
    // Copy the task list: a later in-place edit must not make a stale entry look equal.
    inputs: { ...inputs, backgroundTasks: inputs.backgroundTasks?.slice() },
    phase,
  });
  return phase;
}

/** What the OS banner says for one session and moment. */
export function attentionText(
  session: Session,
  kind: AttentionKind,
  detail: { requestId?: number; projectName: string },
): Pick<NotificationPayload, "title" | "subtitle" | "body"> {
  const harness = HARNESS_TITLE[session.harness];
  const subtitle = sessionDisplayTitle(session.title, session.harness);
  const where = (label: string) => `${label}, ${detail.projectName}`;
  const turn = latestTurn(session.blocks);
  if (kind === "finished") {
    return {
      title: where(t("Finished")),
      subtitle,
      body: lastLine(lastAssistantText(turn)) || t("{p0} finished", { p0: harness }),
    };
  }
  if (kind === "failed") {
    const error = [...turn].reverse().find((b) => b.notice === "error");
    return {
      title: where(
        session.retryMessage && (session.busy || session.continuingElsewhere)
          ? t("Retrying")
          : sessionTurnStatus(session) === "usage-limited"
            ? t("Usage limit reached")
            : t("Failed"),
      ),
      subtitle,
      body:
        firstLine(
          session.retryMessage && (session.busy || session.continuingElsewhere)
            ? session.retryMessage
            : (error?.text ?? ""),
        ) ||
        lastLine(lastAssistantText(turn)) ||
        t("{p0} could not finish", { p0: harness }),
    };
  }
  const question =
    session.pendingQuestion &&
    (detail.requestId === undefined || session.pendingQuestion.requestId === detail.requestId)
      ? session.pendingQuestion
      : undefined;
  if (question) {
    return {
      title: where(t("Has a question")),
      subtitle,
      body:
        firstLine(question.title || question.questions[0]?.prompt || "") ||
        t("{p0} has a question for you", { p0: harness }),
    };
  }
  const pending = session.blocks.find(
    (block) =>
      block.approval &&
      !block.approval.decided &&
      (detail.requestId === undefined || block.approval.requestId === detail.requestId),
  );
  const what = pending?.tool?.title || pending?.text;
  return {
    title: where(t("Needs approval")),
    subtitle,
    body: what
      ? t("Approve: {p0}", { p0: firstLine(what, SUMMARY_MAX - 9) })
      : t("{p0} needs your approval", { p0: harness }),
  };
}

export type NotificationContext = {
  /** Master switch in Settings. */
  enabled: boolean;
  permission: NotificationPermission;
  /** Per-event toggle in Settings. */
  eventEnabled: boolean;
  /** False for a muted project or a category switched off for it. */
  projectAllowed: boolean;
  windowFocused: boolean;
  /** The session is the one on screen. */
  sessionVisible: boolean;
};

/**
 * Whether to notify at all. A banner only earns its place while the user is
 * looking elsewhere: another app (window unfocused) or another session.
 */
export function shouldNotifyFor(context: NotificationContext): boolean {
  if (!context.enabled || !context.eventEnabled || !context.projectAllowed) {
    return false;
  }
  if (context.windowFocused && context.sessionVisible) return false;
  return context.permission === "granted" || context.permission === "prompt";
}

export const lockedNotificationText = () => t("A session in a locked group needs attention");

/** The same notification with nothing that names the project or the session. */
export function maskLockedNotification(payload: NotificationPayload): NotificationPayload {
  return {
    ...payload,
    title: lockedNotificationText(),
    subtitle: "",
    body: "",
    projectName: t("Locked group"),
    sessionTitle: t("Locked session"),
  };
}

/** Decision and text in one: null means stay quiet. */
export function decideNotification(
  session: Session,
  kind: AttentionKind,
  detail: { requestId?: number; projectName: string },
  context: NotificationContext,
): NotificationPayload | null {
  if (!shouldNotifyFor(context)) return null;
  return {
    sessionId: session.id,
    kind,
    ...(kind === "failed" && sessionTurnStatus(session) === "usage-limited"
      ? { usageLimited: true }
      : {}),
    ...attentionText(session, kind, detail),
    projectName: detail.projectName,
    sessionTitle: sessionDisplayTitle(session.title, session.harness),
  };
}

const URGENCY: Record<AttentionKind, number> = {
  input: 3,
  failed: 2,
  finished: 1,
};

/** One entry per session: the more urgent wins, the later one on a tie. */
export function dedupeBySession(items: NotificationPayload[]): NotificationPayload[] {
  const bySession = new Map<string, NotificationPayload>();
  for (const item of items) {
    const kept = bySession.get(item.sessionId);
    if (!kept || URGENCY[item.kind] >= URGENCY[kept.kind]) {
      bySession.set(item.sessionId, item);
    }
  }
  return [...bySession.values()];
}

/** A burst becomes one notification that counts what happened. */
export function coalesceNotifications(items: NotificationPayload[]): NotificationPayload {
  const unique = dedupeBySession(items);
  const urgent = unique.reduce((best, item) =>
    URGENCY[item.kind] > URGENCY[best.kind] ? item : best,
  );
  if (unique.length === 1) return urgent;
  const kinds = new Set(unique.map((item) => item.kind));
  const count = unique.length;
  const title =
    kinds.size > 1 || unique.some((item) => item.usageLimited)
      ? t("{p0} sessions need attention", { p0: count })
      : urgent.kind === "finished"
        ? t("{p0} sessions finished", { p0: count })
        : urgent.kind === "failed"
          ? t("{p0} sessions failed", { p0: count })
          : t("{p0} sessions need you", { p0: count });
  const projects = [...new Set(unique.map((item) => item.projectName))];
  const shown = unique.slice(0, 3).map((item) => item.sessionTitle);
  const more = unique.length - shown.length;
  return {
    sessionId: urgent.sessionId,
    kind: urgent.kind,
    title,
    subtitle:
      projects.slice(0, 3).join(", ") + (projects.length > 3 ? `, +${projects.length - 3}` : ""),
    body: shown.join(", ") + (more > 0 ? `, ${t("+{p0} more", { p0: more })}` : ""),
    projectName: urgent.projectName,
    sessionTitle: urgent.sessionTitle,
  };
}

export type NotificationBatcher = {
  /** Revalidates each entry before coalescing; suppressed entries resolve false. */
  enqueue(
    payload: NotificationPayload,
    prepare?: (payload: NotificationPayload) => NotificationPayload | null,
  ): Promise<boolean>;
};

/**
 * Holds notifications for `delay()` ms after the first, then delivers them as
 * one. Every caller learns whether its notification went out.
 */
export function createNotificationBatcher(
  deliver: (payload: NotificationPayload) => Promise<boolean>,
  delay: () => number,
): NotificationBatcher {
  let items: Array<{
    payload: NotificationPayload;
    prepare?: (payload: NotificationPayload) => NotificationPayload | null;
    resolve: (sent: boolean) => void;
  }> = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  const flush = () => {
    const batch = items;
    items = [];
    timer = undefined;
    const ready: NotificationPayload[] = [];
    const done: Array<(sent: boolean) => void> = [];
    for (const entry of batch) {
      let payload: NotificationPayload | null;
      try {
        payload = entry.prepare ? entry.prepare(entry.payload) : entry.payload;
      } catch {
        entry.resolve(false);
        continue;
      }
      if (!payload) entry.resolve(false);
      else {
        ready.push(payload);
        done.push(entry.resolve);
      }
    }
    if (!ready.length) return;
    try {
      deliver(coalesceNotifications(ready)).then(
        (sent) => done.forEach((resolve) => resolve(sent)),
        () => done.forEach((resolve) => resolve(false)),
      );
    } catch {
      done.forEach((resolve) => resolve(false));
    }
  };
  return {
    enqueue(payload, prepare) {
      const result = new Promise<boolean>((resolve) => items.push({ payload, prepare, resolve }));
      timer ??= setTimeout(flush, delay());
      return result;
    },
  };
}

export type TaskbarAttention = {
  count: number;
  /** At least one session is waiting on an approval or question. */
  hasInput: boolean;
};

/** What a counter may show; each surface builds this from the owner's preferences. */
export type AttentionRules = {
  /** Show sessions waiting on an approval or question. */
  input: boolean;
  /** Show sessions with an unseen finished or failed turn. */
  unseen: boolean;
  /** Project rule for input (`agentInput`); everything is allowed when absent. */
  inputAllowed?: (session: Session) => boolean;
  /** Sessions no counter may reveal, such as those in a locked group. */
  hidden?: (session: Session) => boolean;
};

export type SessionAttention = {
  /** Sessions waiting on the owner, each once. */
  input: Session[];
  /** Sessions finished or failed and not looked at yet, minus the ones in `input`. */
  unseen: Session[];
};

/**
 * The one definition of "needs the owner's attention", shared by the taskbar,
 * the Dock badge and the request center. An inbox discussion counts only while
 * it works or asks; the session in view in a focused window never counts, so
 * looking at it clears it.
 */
export function sessionsNeedingAttention(
  sessions: readonly Session[],
  unseenIds: ReadonlySet<string>,
  rules: AttentionRules,
  viewedSessionId?: string,
): SessionAttention {
  const result: SessionAttention = { input: [], unseen: [] };
  for (const session of sessions) {
    if (isHiddenDiscussion(session) || session.id === viewedSessionId || rules.hidden?.(session))
      continue;
    if (rules.input && sessionNeedsInput(session) && (rules.inputAllowed?.(session) ?? true)) {
      result.input.push(session);
    } else if (rules.unseen && unseenIds.has(session.id)) {
      result.unseen.push(session);
    }
  }
  return result;
}

/** Taskbar overlay: input plus unseen finishes, nothing for the viewed session. */
export function taskbarAttention(
  sessions: readonly Session[],
  unseen: ReadonlySet<string>,
  activeSessionId: string | undefined,
  windowFocused: boolean,
  rules: AttentionRules,
): TaskbarAttention {
  const found = sessionsNeedingAttention(
    sessions,
    unseen,
    rules,
    windowFocused ? activeSessionId : undefined,
  );
  return {
    count: found.input.length + found.unseen.length,
    hasInput: found.input.length > 0,
  };
}

export type FlashRequest = "none" | "info" | "critical";

/** Flash only when the count grew while the user was elsewhere. */
export function flashFor(
  previousCount: number,
  next: TaskbarAttention,
  windowFocused: boolean,
): FlashRequest {
  if (windowFocused || next.count <= previousCount) return "none";
  return next.hasInput ? "critical" : "info";
}
