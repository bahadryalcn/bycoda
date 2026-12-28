import { useEffect, useRef } from "react";
import type { useRemoteRailProjects } from "../bridges/useRemoteRailProjects";
import { listenForWindowLiveAgent } from "../../model/useWindowLiveAgents";
import {
  announceSessionIssue,
  notifySession,
} from "../../../features/notifications/model/notifications";
import { newSession, type Session } from "../../../features/sessions/model/session";
import { listedSessionTurnStatus } from "../../../features/sessions/model/sessionIssue";
import type { RemoteRailSession } from "../../../features/connections/model/remoteRailSessions";

export interface LiveAgentAnnouncementDeps {
  onFocusOwnedApprovalSession: (sessionId: string) => void;
  unopenedRemote: ReturnType<typeof useRemoteRailProjects>["unopenedRemote"];
  listedLocalSessions: readonly RemoteRailSession[];
  sessions: readonly Session[];
}

/**
 * Listed sessions that started to wait for the owner since the last read. `waiting` keeps what
 * each one waited for, so an unchanged request is announced once; an answered one is dropped, and
 * one whose list is only cached keeps its entry, so a reconnect does not repeat it.
 */
export function newListedRequests(
  listed: readonly RemoteRailSession[],
  waiting: Map<string, string>,
): RemoteRailSession[] {
  const asking: RemoteRailSession[] = [];
  const listedIds = new Set<string>();
  for (const row of listed) {
    const { session } = row;
    listedIds.add(session.id);
    if (!row.fresh) continue;
    if (!session.needsInput || session.archived || session.draft) {
      waiting.delete(session.id);
      continue;
    }
    const request = JSON.stringify([
      session.runId,
      session.inputKind,
      session.widgetContext?.questionPrompt,
    ]);
    if (waiting.get(session.id) === request) continue;
    waiting.set(session.id, request);
    asking.push(row);
  }
  for (const id of waiting.keys()) if (!listedIds.has(id)) waiting.delete(id);
  return asking;
}

/** Window live-agent listener, and announcements for remote sessions that are not open in this window. */
export function useLiveAgentAnnouncements({
  onFocusOwnedApprovalSession,
  unopenedRemote,
  listedLocalSessions,
  sessions,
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
    for (const { session: host, project, fresh } of unopenedRemote) {
      const issue = listedSessionTurnStatus(host);
      if (!fresh || !issue || issue === "stopped") continue;
      const session = {
        ...newSession(host.harness, project),
        id: host.id,
        title: host.title,
        busy: host.status === "running",
        retryMessage: issue === "retrying" ? host.issueMessage || "Retrying" : undefined,
        usageLimit: issue === "usage-limited" ? {} : undefined,
      };
      // An old failure keeps its own time in the notification center.
      const endedAt = issue === "retrying" ? undefined : host.widgetContext?.completedAt;
      session.blocks = [
        {
          id: host.issueTurnId || host.runId || host.id,
          role: "user",
          text: "",
          ...(endedAt === undefined ? {} : { startedAt: endedAt, durationMs: 0 }),
        },
      ];
      if (issue !== "retrying" && host.issueMessage)
        session.blocks.push({
          id: "issue",
          role: "system",
          notice: "error",
          text: host.issueMessage,
        });
      void announceSessionIssue(session, issue, false, "summary");
    }
  }, [unopenedRemote]);

  const waiting = useRef(new Map<string, string>());
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Sends the OS notification for a request in a session with no open tab, which no transcript here can announce.
  useEffect(() => {
    const open = new Set(sessions.map((session) => session.id));
    const unopenedLocal = listedLocalSessions.filter(
      ({ session }) => !session.orchestrationLeadId && !open.has(session.id),
    );
    for (const { session: host, project } of newListedRequests(
      [...unopenedRemote, ...unopenedLocal],
      waiting.current,
    )) {
      const session: Session = {
        ...newSession(host.harness, project),
        id: host.id,
        title: host.title,
        blocks: [],
      };
      const prompt = host.widgetContext?.questionPrompt;
      // Text only: the summary has no request to answer, so the id is never sent anywhere.
      if (host.inputKind === "question")
        session.pendingQuestion = { requestId: 0, title: prompt, questions: [] };
      void notifySession(
        session,
        { kind: host.inputKind === "question" ? "question" : "approval", requestId: 0 },
        false,
      );
    }
  }, [unopenedRemote, listedLocalSessions, sessions]);
}
