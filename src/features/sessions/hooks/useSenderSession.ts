import { useSyncExternalStore } from "react";
import {
  localHostIdentity,
  localHostSessionRows,
  subscribeLocalHost,
} from "../../connections/public/localHost";
import { presentRemoteError } from "../../connections/public/remoteFailure";
import { parseRemotePath } from "../../connections/public/remoteProjects";
import { useHostSessionBinding } from "../../connections/public/useHostSessionBinding";
import { useT } from "../../../shared/i18n";
import { toast } from "../../../shared/ui/ToastRegion";
import { isSessionDeleted, subscribeDeletedSessions } from "../data/sessionStore";
import { selectSessionById, useSessionsSelector } from "../model/sessionsStore";
import { useLocalSessionReferenceNavigation } from "../ui/LocalSessionReferenceContext";

const readEnvironmentId = () => localHostIdentity()?.environmentId;

/**
 * The session that sent a message to `receiverId`. The Host only lets a session write to a
 * session of its own, so the sender is looked up and opened on the receiver's Host.
 */
export function useSenderSession(senderId: string, receiverId: string | undefined) {
  const t = useT();
  const navigation = useLocalSessionReferenceNavigation();
  // Only owner fields decide this; a streaming receiver must not re-render the label.
  const receiver = useSessionsSelector(
    (sessions) => selectSessionById(sessions, receiverId),
    (a, b) =>
      a?.id === b?.id &&
      a?.cwd === b?.cwd &&
      a?.hostBinding === b?.hostBinding &&
      a?.remoteExecutionEnvironmentId === b?.remoteExecutionEnvironmentId,
  );
  const binding = useHostSessionBinding(receiver);
  const localEnvironmentId = useSyncExternalStore(subscribeLocalHost, readEnvironmentId);
  const environmentId =
    binding?.environmentId ??
    parseRemotePath(receiver?.cwd ?? "")?.environmentId ??
    localEnvironmentId;
  const loaded = useSessionsSelector((sessions) =>
    sessions.some((session) => session.id === senderId),
  );
  const deleted = useSyncExternalStore(subscribeDeletedSessions, () => isSessionDeleted(senderId));
  // shortcut: only this computer's Host keeps a full session list here, and an empty one proves
  // nothing; a gone sender on another computer is reported when opening it fails.
  const unlisted = useSyncExternalStore(subscribeLocalHost, () => {
    const rows = localHostSessionRows();
    return rows.size > 0 && !rows.has(senderId);
  });
  const missing = deleted || (environmentId === localEnvironmentId && !loaded && unlisted);
  const open =
    navigation && environmentId
      ? () =>
          void navigation
            .open({ locator: { kind: "host", environmentId, sessionId: senderId } })
            .catch((cause: unknown) =>
              toast.show({
                tone: "warning",
                title: t("Could not open this session."),
                message: presentRemoteError(cause, { explicit: true }),
              }),
            )
      : undefined;
  return { open, missing };
}
