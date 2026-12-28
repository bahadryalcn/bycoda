import { useEffect, useRef, useState } from "react";
import type { useRemoteRailProjects } from "../bridges/useRemoteRailProjects";
import { listenForWindowLiveAgent } from "../../model/useWindowLiveAgents";
import {
  endedTurnNames,
  type EndedTurn,
} from "../../../features/notifications/model/announcedIssues";
import {
  clearRequest,
  type AnnouncedRequest,
} from "../../../features/notifications/model/announcedRequests";
import {
  announceSessionFinished,
  announceSessionIssue,
  announceSessionRequest,
  isWindowFocused,
} from "../../../features/notifications/model/notifications";
import {
  listedNotificationSession,
  publishUnopenedAttention,
} from "../../../features/notifications/model/unopenedSessions";
import type { LiveAgent } from "../../../features/sessions/model/liveAgents";
import {
  isSessionDeleted,
  listDeletedSessionIds,
} from "../../../features/sessions/data/sessionStore";
import { remoteMachineFor, remoteRequest } from "../../../features/connections/model/connections";
import { parseRemotePath } from "../../../features/connections/model/remoteProjects";
import { SESSIONS_DELETED_IDS_METHOD } from "../../../shared/model/host-contracts/session-feed";
import { listedSessionTurnStatus } from "../../../features/sessions/model/sessionIssue";
import {
  hostActivityAt,
  isListedRailSession,
  listedTurnResult,
  type RemoteRailSession,
} from "../../../features/connections/model/remoteRailSessions";
import { usePrimaryWorkspaceWindow } from "./usePrimaryWorkspaceWindow";

export interface LiveAgentAnnouncementDeps {
  onFocusOwnedApprovalSession: (sessionId: string) => void;
  /** Every listed session of the rail's remote projects, opened here or not. */
  listedRemoteSessions: readonly RemoteRailSession[];
  unopenedRemote: ReturnType<typeof useRemoteRailProjects>["unopenedRemote"];
  /** Every listed session of this computer's Host. */
  listedLocalSessions: readonly RemoteRailSession[];
  /** Those of them this window has not loaded; another window can have. */
  unopenedLocal: readonly RemoteRailSession[];
  /** Activity's agents without a tab here, with the window that owns each, if one does. */
  otherWindowAgents: readonly LiveAgent[];
  /** Host ids of listed sessions that finished and nobody looked at. */
  unseenFinishedIds: ReadonlySet<string>;
}

/**
 * How long a list waits with what it noticed. A window that has the session loaded knows the reply
 * and whether the owner is looking at it, so it goes first, then the window the owner is in, which
 * shows no banner. Which one announces is settled by the record they share, never by this delay.
 */
const FOCUSED_DELAY_MS = 1_000;
const LISTED_DELAY_MS = 1_500;

/**
 * Listed sessions that started to wait for the owner since the last read, opened or not, and the
 * requests that were answered. `waiting` keeps what each session waited for, so an unchanged
 * request counts once. Only a fresh row that no longer asks for it shows an answer: a row that is
 * missing or cached keeps its entry.
 */
export function newListedRequests(
  listed: readonly RemoteRailSession[],
  waiting: Map<string, AnnouncedRequest>,
): {
  asking: { row: RemoteRailSession; request: AnnouncedRequest }[];
  answered: AnnouncedRequest[];
} {
  const asking: { row: RemoteRailSession; request: AnnouncedRequest }[] = [];
  const answered: AnnouncedRequest[] = [];
  for (const row of listed) {
    const { session } = row;
    // A worker asks its lead.
    if (!row.fresh || session.archived || session.draft || session.orchestrationLeadId) continue;
    const before = waiting.get(session.id);
    const kind = session.inputKind === "question" ? "question" : "approval";
    if (before && (!session.needsInput || before.kind !== kind)) {
      answered.push(before);
      waiting.delete(session.id);
    }
    if (!session.needsInput) continue;
    const request: AnnouncedRequest = {
      sessionId: session.id,
      kind,
      run: session.runId,
      prompt: session.widgetContext?.questionPrompt,
    };
    if (before?.kind === kind && before.run === request.run && before.prompt === request.prompt)
      continue;
    waiting.set(session.id, request);
    asking.push({ row, request });
  }
  return { asking, answered };
}

const listedTurn = (session: RemoteRailSession["session"]): EndedTurn => ({
  run: session.runId,
  endedAt: session.widgetContext?.completedAt,
  otherwise: String(hostActivityAt(session)),
});

/**
 * Listed sessions whose turn ended after `since`, or that began to retry. `followed` keeps the
 * last such event of each listed session, so a list that is read again says nothing new. One that
 * left the list and comes back is tried again, and refused by the shared record.
 */
export function newListedResults(
  listed: readonly RemoteRailSession[],
  followed: Map<string, string>,
  since: number,
): RemoteRailSession[] {
  const listedIds = new Set(listed.map(({ session }) => session.id));
  for (const id of followed.keys()) if (!listedIds.has(id)) followed.delete(id);
  return listed.filter((row) => {
    const { session } = row;
    if (!row.fresh) return false;
    const retrying = listedSessionTurnStatus(session) === "retrying";
    if (
      !retrying &&
      (row.delegatedRunning ||
        session.status === "running" ||
        session.needsInput ||
        session.waiting)
    )
      return false;
    const event = retrying
      ? `retry:${session.issueTurnId ?? session.runId}`
      : endedTurnNames(listedTurn(session))[0];
    if (followed.get(session.id) === event) return false;
    followed.set(session.id, event);
    // A discussion's answer belongs to its item.
    if (!isListedRailSession(session) || session.inboxAsk) return false;
    return (
      retrying || (hostActivityAt(session) >= since && listedTurnResult(session) !== undefined)
    );
  });
}

function announceIssue({ session: host, project }: RemoteRailSession): void {
  const issue = listedSessionTurnStatus(host);
  if (!issue || issue === "stopped") return;
  void announceSessionIssue(listedNotificationSession(host, project), issue, false, "summary");
}

/** What a list noticed and has not claimed yet, with the latest row known of the conversation. */
type PendingAnnouncement = { row: RemoteRailSession; listed: boolean };

function updatePending(
  pending: Set<PendingAnnouncement>,
  rows: readonly RemoteRailSession[],
): void {
  for (const entry of pending) {
    const row = rows.find(({ session }) => session.id === entry.row.session.id);
    entry.listed = !!row;
    if (row) entry.row = row;
  }
}

/** Whether the conversation is gone. A row that left the list proves nothing: its Host is asked. */
async function wasDeleted({ row, listed }: PendingAnnouncement): Promise<boolean> {
  const { id } = row.session;
  if (listed || isSessionDeleted(id)) return isSessionDeleted(id);
  try {
    const environmentId = parseRemotePath(row.project)?.environmentId;
    if (!environmentId) return (await listDeletedSessionIds([id])).includes(id);
    const machine = await remoteMachineFor(environmentId);
    if (!machine) return false;
    const deleted = await remoteRequest<unknown>(machine.id, SESSIONS_DELETED_IDS_METHOD, {
      sessionIds: [id],
    });
    return Array.isArray(deleted) && deleted.includes(id);
  } catch {
    return false; // Unknown: announced.
  }
}

/**
 * Claims after the delay, whether or not a list or a tab shows the conversation by then: a
 * transcript that spoke first has the claim, and one that did not may never do so. Nothing is
 * announced of a conversation that was deleted or archived meanwhile, or that `hides` tells the
 * lists stopped showing.
 */
function announceLater(
  pending: Set<PendingAnnouncement>,
  row: RemoteRailSession,
  hides: (session: RemoteRailSession["session"]) => boolean,
  announce: () => void,
): void {
  const entry: PendingAnnouncement = { row, listed: true };
  pending.add(entry);
  setTimeout(
    () => {
      pending.delete(entry);
      const { session } = entry.row;
      if (session.archived || hides(session)) return;
      void wasDeleted(entry).then((deleted) => {
        if (!deleted) announce();
      });
    },
    isWindowFocused() ? FOCUSED_DELAY_MS : LISTED_DELAY_MS,
  );
}

/**
 * Window live-agent listener, and announcements for what the lists show. Every window tries; the
 * record of announced events lets one of them through.
 */
export function useLiveAgentAnnouncements({
  onFocusOwnedApprovalSession,
  listedRemoteSessions,
  unopenedRemote,
  listedLocalSessions,
  unopenedLocal,
  otherWindowAgents,
  unseenFinishedIds,
}: LiveAgentAnnouncementDeps): void {
  useEffect(() => {
    let disposed = false;
    let release: (() => void) | undefined;
    void listenForWindowLiveAgent(onFocusOwnedApprovalSession)
      .then((unlisten) => {
        if (disposed) unlisten();
        else release = unlisten;
      })
      .catch((error) => {
        console.warn("App operation failed", error);
      });
    return () => {
      disposed = true;
      release?.();
    };
  }, [onFocusOwnedApprovalSession]);

  // Sessions for the rail's "Last sessions". Kept referentially stable so the
  // rail only refetches when a title or status really changed.
  useEffect(() => {
    for (const row of unopenedRemote)
      if (row.fresh && isListedRailSession(row.session)) announceIssue(row);
  }, [unopenedRemote]);

  const [startedAt] = useState(() => Date.now());
  const pending = useRef(new Set<PendingAnnouncement>());
  const followed = useRef(new Map<string, string>());
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Announces how a turn of this computer's Host ended, or that it retries, when no transcript did.
  useEffect(() => {
    for (const row of newListedResults(listedLocalSessions, followed.current, startedAt))
      announceLater(
        pending.current,
        row,
        (session) => !isListedRailSession(session),
        () => {
          if (listedSessionTurnStatus(row.session)) announceIssue(row);
          else
            void announceSessionFinished(
              listedNotificationSession(row.session, row.project),
              false,
              listedTurn(row.session),
            );
        },
      );
  }, [listedLocalSessions, startedAt]);

  const primary = usePrimaryWorkspaceWindow();
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Hands the native counters of the primary window the sessions of this computer's Host that want the owner and that no window counts itself.
  useEffect(() => {
    const unowned = new Set(
      otherWindowAgents.filter((agent) => !agent.ownerWindowLabel).map((agent) => agent.id),
    );
    publishUnopenedAttention(
      primary
        ? unopenedLocal
            .filter(
              ({ session }) =>
                unowned.has(session.id) &&
                (session.needsInput || unseenFinishedIds.has(session.id)),
            )
            .map(({ session, project }) => listedNotificationSession(session, project))
        : [],
    );
  }, [primary, otherWindowAgents, unopenedLocal, unseenFinishedIds]);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Clears the native counters' list with the workspace.
  useEffect(() => () => publishUnopenedAttention([]), []);

  const waiting = useRef(new Map<string, AnnouncedRequest>());
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Sends the OS notification for a listed request that no transcript announced, clears the claims of answered ones, and tells the delayed announcements what the lists say by now.
  useEffect(() => {
    const rows = [...listedRemoteSessions, ...listedLocalSessions];
    updatePending(pending.current, rows);
    const { asking, answered } = newListedRequests(rows, waiting.current);
    for (const request of answered) void clearRequest(request);
    for (const { row, request } of asking)
      // Background work asks the owner too, listed or not.
      announceLater(
        pending.current,
        row,
        () => false,
        () => {
          // Answered meanwhile.
          if (waiting.current.get(row.session.id) !== request) return;
          void announceSessionRequest(
            listedNotificationSession(row.session, row.project),
            { kind: request.kind, requestId: 0 },
            false,
            request,
          );
        },
      );
  }, [listedRemoteSessions, listedLocalSessions]);
}
