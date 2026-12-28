import { useShellSessions } from "../../../features/sessions/model/sessionsStore";
import { useKeepAwake } from "../../../features/settings/model/keepAwake";
import { useInputNotifications } from "../../../features/notifications/hooks/useInputNotifications";
import {
  useAttentionNotifications,
  type ListedSessionRun,
} from "../../../features/notifications/hooks/useAttentionNotifications";
import { usePullRequestWakeNotifications } from "../../../features/notifications/hooks/usePullRequestWakeNotifications";

/**
 * Effect-only bridges that read every session (keep-awake, input, attention and pull request
 * watch notifications). They render nothing, so owning the shell subscription here
 * keeps a status, tool or approval change from re-rendering the root `App`.
 */
export function SessionNotificationBridges({
  activeSessionId,
  listedSessions,
}: {
  activeSessionId: string | undefined;
  /** Every session the Hosts list, opened here or not. */
  listedSessions: readonly ListedSessionRun[];
}) {
  const sessions = useShellSessions();
  useKeepAwake(sessions);
  useInputNotifications(sessions, activeSessionId);
  useAttentionNotifications(sessions, activeSessionId, listedSessions);
  usePullRequestWakeNotifications(sessions, activeSessionId);
  return null;
}
