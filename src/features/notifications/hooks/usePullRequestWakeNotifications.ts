import { useEffect, useEffectEvent } from "react";
import { isLeadWindow } from "../../../platform/tauri/workspaceWindows";
import { remoteSessionFor } from "../../connections/public/connections";
import { localHostSessionRow } from "../../connections/public/localHost";
import {
  noticesToNotify,
  subscribePullRequestNotices,
  wakeNoticeText,
  type RefreshNotice,
} from "../../pull-requests/public/transcript";
import { REVIEW_GUIDE_NOTICE_PREFIX } from "../../../shared/model/host-contracts/pull-requests";
import type { Session } from "../../sessions";
import { notifyPullRequestWake } from "../model/notifications";

/** The conversation a Host session id names: an open tab bound to it, else the Host's index. */
function wokenSession(
  hostSessionId: string,
  sessions: readonly Session[],
): { id: string; cwd: string } | undefined {
  const open = sessions.find(
    (session) => session.id === hostSessionId || remoteSessionFor(session.id) === hostSessionId,
  );
  if (open) return { id: open.id, cwd: open.cwd };
  const row = localHostSessionRow(hostSessionId);
  return row ? { id: hostSessionId, cwd: row.cwd } : undefined;
}

/**
 * Announces new pull request watch wakes from the refresh stream: a banner and a cue per woken
 * conversation, none for the one the owner has open. A finished review guide belongs to no
 * conversation and is announced for its project (the stream's first checkout, `cwds`). Only the
 * lead window announces, since every window reads the same stream. Each carries its pull
 * request's URL, so a click opens that pull request's panel.
 */
export async function announcePullRequestWakes(
  notices: readonly RefreshNotice[],
  sessions: readonly Session[],
  activeSessionId: string | undefined,
  cwds: readonly string[] = [],
): Promise<void> {
  if (!notices.length || !(await isLeadWindow())) return;
  const focused = activeSessionId
    ? (remoteSessionFor(activeSessionId) ?? activeSessionId)
    : undefined;
  for (const notice of noticesToNotify(notices, focused)) {
    const text = {
      ...wakeNoticeText(notice),
      url: notice.notification.url,
      failed: notice.notification.outcome === "failed",
      occurredAt: notice.at,
    };
    if (!notice.sessionId) {
      const project = cwds[0];
      if (project && notice.notification.linkId.startsWith(REVIEW_GUIDE_NOTICE_PREFIX))
        await notifyPullRequestWake({ cwd: project, ...text });
      continue;
    }
    const session = wokenSession(notice.sessionId, sessions);
    if (session) await notifyPullRequestWake({ session, ...text });
  }
}

export function usePullRequestWakeNotifications(
  sessions: Session[],
  activeSessionId: string | undefined,
) {
  const announce = useEffectEvent((notices: RefreshNotice[], cwds: readonly string[]) => {
    void announcePullRequestWakes(notices, sessions, activeSessionId, cwds).catch(
      (error: unknown) => console.warn("Pull request notification failed", error),
    );
  });
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Listens to the window's pull request refresh stream for wake notices while the bridges are mounted.
  useEffect(
    () => subscribePullRequestNotices((notices, _projectId, cwds) => announce(notices, cwds)),
    [],
  );
}
