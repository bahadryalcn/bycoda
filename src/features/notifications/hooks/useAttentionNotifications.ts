import { invoke } from "@tauri-apps/api/core";
import { useEffect, useEffectEvent, useRef } from "react";
import { remoteSessionFor } from "../../connections/public/connections";
import { sessionTurnStatus } from "../../sessions/model/sessionIssue";
import { sessionNeedsInput } from "../../sessions/public/session";
import type { Session } from "../../sessions";
import type { SessionWait } from "../../sessions/public/sessionWait";
import { delegationParentOf, isDelegatedChildOf } from "../../sessions/public/liveSubagents";
import {
  subscribeUnseenFinished,
  unseenFinishedSnapshot,
} from "../../sessions/public/unseenFinished";
import {
  flashFor,
  latestMessage,
  sessionPhase,
  taskbarAttention,
  turnEndedAt,
  turnKey,
  turnPrompt,
  type SessionPhase,
} from "../model/attention";
import { attentionRulesFor, subscribeAttentionRules } from "../model/attentionRules";
import { socialWaitingCount, subscribeSocialWaiting } from "../model/socialWaiting";
import { subscribeUnopenedAttention, unopenedAttention } from "../model/unopenedSessions";
import {
  announceSessionFinished,
  announceSessionIssue,
  isWindowFocused,
  subscribeAttention,
} from "../model/notifications";

const NOT_LISTED: readonly ListedSessionRun[] = [];

/** What a Host's session list says about one conversation. */
export type ListedSessionRun = {
  session: {
    id: string;
    status: string;
    runId?: string;
    /** What the row waits for; the Host lists no delegated children, only this. */
    waiting?: SessionWait;
    widgetContext?: { startedAt?: number; completedAt?: number };
  };
  /** False while only the cached list is known. */
  fresh?: boolean;
};

/**
 * Whether subagents of a conversation still run. The copies of the children held here are
 * refreshed only while their parent is on screen, and may be missing for another computer's
 * conversation, so a list that already knows the parent's turn ended decides alone. A row says
 * whether children run only once it is idle: a transcript that ends before its row waits for it.
 */
function delegatedChildrenRun(
  heldChildRuns: boolean,
  listed: ListedSessionRun | undefined,
  before: SessionPhase | undefined,
): boolean {
  // The machine stopped answering: what the conversation waited for is still unknown.
  if (listed && !listed.fresh) return heldChildRuns || before === "waiting";
  if (listed && listed.session.status !== "running")
    return listed.session.waiting?.kind === "delegated";
  return heldChildRuns || (!!listed && before !== undefined && before !== "idle");
}

/** The Host's run of a tab's latest turn. `before` is the run of the turn before it. */
type TurnRun = { turn: string | undefined; run?: string; before?: string };

/**
 * What the list says about the run of the turn a tab shows open, kept for when its row is missing
 * at the end. The row can be a turn behind the tab, so it still shows the run before, or a turn
 * ahead, so it knows a message that the tab does not have yet.
 */
function openTurnRun(
  session: Session,
  row: ListedSessionRun["session"] | undefined,
  known: TurnRun | undefined,
): TurnRun {
  const turn = turnPrompt(session)?.id;
  const current: TurnRun =
    known && known.turn === turn ? known : { turn, before: known?.run ?? known?.before };
  const message = latestMessage(session);
  const messageAt = message?.ownerSubmittedAt ?? message?.startedAt ?? Infinity;
  if (
    row?.status !== "running" ||
    row.runId === current.before ||
    (row.widgetContext?.startedAt ?? 0) > messageAt
  )
    return current;
  return { ...current, run: row.runId };
}

/**
 * Turn-end announcements for Host-owned sessions and the taskbar:
 * - a turn that ended normally (the finish banner, sound and notification-center row),
 * - the taskbar badge/flash for sessions that want the user.
 */
export function useAttentionNotifications(
  sessions: Session[],
  activeSessionId: string | undefined,
  listed: readonly ListedSessionRun[] = NOT_LISTED,
) {
  const phases = useRef(new Map<string, SessionPhase>());
  const turnRuns = useRef(new Map<string, TurnRun>());
  // The turn whose end was announced, so a repeated render of the same idle turn says nothing.
  const finishedTurns = useRef(new Map<string, string>());
  const shownCount = useRef(0);
  // The native call failed, so the next sync must resend even an unchanged count.
  const nativeRetry = useRef(false);
  const nativeSeq = useRef(0);

  useEffect(() => {
    const previous = phases.current;
    const next = new Map<string, SessionPhase>();
    const nextRuns = new Map<string, TurnRun>();
    const listedById = new Map(listed.map((row) => [row.session.id, row]));
    const runningChildrenByParent = new Map<string, Session[]>();
    for (const session of sessions) {
      if (!(session.busy || session.continuingElsewhere)) continue;
      const parentId = delegationParentOf(session)?.parentSessionId;
      if (!parentId) continue;
      const list = runningChildrenByParent.get(parentId);
      if (list) list.push(session);
      else runningChildrenByParent.set(parentId, [session]);
    }
    for (const session of sessions) {
      const issue = sessionTurnStatus(session);
      if (issue && issue !== "stopped")
        void announceSessionIssue(session, issue, session.id === activeSessionId);
      // Children and lists name a conversation by its Host id; a tab of another computer's
      // conversation has its own.
      const hostId = remoteSessionFor(session.id) ?? session.id;
      const before = previous.get(session.id);
      const childRuns = (runningChildrenByParent.get(hostId) ?? []).some((child) =>
        isDelegatedChildOf(child, session),
      );
      const phase = sessionPhase(
        session,
        delegatedChildrenRun(childRuns, listedById.get(hostId), before),
      );
      next.set(session.id, phase);
      const row = listedById.get(hostId)?.session;
      const wasOpen = before !== undefined && before !== "idle";
      let turnRun = turnRuns.current.get(session.id);
      if (wasOpen || phase !== "idle") turnRun = openTurnRun(session, row, turnRun);
      if (turnRun) nextRuns.set(session.id, turnRun);
      // A turn that was open in the previous render and is now idle ended normally here; issues
      // (failed, usage limit, retry, stop) are announced above.
      if (!issue && wasOpen && phase === "idle") {
        const turn = turnKey(session);
        if (finishedTurns.current.get(session.id) !== turn) {
          finishedTurns.current.set(session.id, turn);
          const endedAt = turnEndedAt(session);
          // A row that no longer runs is of this turn when it shows the same end.
          const sameEnd = row?.status !== "running" && row?.widgetContext?.completedAt === endedAt;
          void announceSessionFinished(session, session.id === activeSessionId, {
            run: turnRun?.run ?? (sameEnd ? row?.runId : undefined),
            endedAt,
            otherwise: turn,
          });
        }
      }
    }
    phases.current = next;
    turnRuns.current = nextRuns;
  }, [sessions, activeSessionId, listed]);

  const syncAttention = useEffectEvent(() => {
    const focused = isWindowFocused();
    const rules = attentionRulesFor("taskbar");
    // A session without a tab is published only while it asks or its finished turn is unseen.
    const unopened = unopenedAttention(sessions);
    const sessionsWaiting = taskbarAttention(
      [...sessions, ...unopened],
      new Set([
        ...unseenFinishedSnapshot(),
        ...unopened.filter((session) => !sessionNeedsInput(session)).map((session) => session.id),
      ]),
      activeSessionId,
      focused,
      rules,
    );
    // Social items that wait for the owner count like a session that needs input.
    const social = rules.input ? socialWaitingCount() : 0;
    const next = {
      count: sessionsWaiting.count + social,
      hasInput: sessionsWaiting.hasInput || social > 0,
    };
    const flash = flashFor(shownCount.current, next, focused);
    if (next.count === shownCount.current && flash === "none" && !nativeRetry.current) return;
    const previousCount = shownCount.current;
    const seq = ++nativeSeq.current;
    shownCount.current = next.count;
    nativeRetry.current = false;
    void invoke("set_taskbar_attention", { count: next.count, flash }).catch(() => {
      // Only the latest call may roll back; an older failure is already superseded.
      if (seq !== nativeSeq.current) return;
      shownCount.current = previousCount;
      nativeRetry.current = true;
    });
  });
  useEffect(() => {
    syncAttention();
  }, [sessions, activeSessionId]);
  useEffect(() => {
    // Badge, event and project preferences (including mute expiry) change what
    // the taskbar may show without any session changing.
    const sync = () => syncAttention();
    const unsubscribe = [
      subscribeAttention(sync),
      subscribeAttentionRules(sync),
      subscribeUnseenFinished(sync),
      subscribeSocialWaiting(sync),
      subscribeUnopenedAttention(sync),
    ];
    return () => unsubscribe.forEach((off) => off());
  }, []);
}
