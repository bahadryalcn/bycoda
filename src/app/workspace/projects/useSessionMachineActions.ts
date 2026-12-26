import { useRef, type MutableRefObject } from "react";
import { useStableCallback } from "../../../shared/hooks/useStableCallback";
import { t } from "../../../shared/i18n";
import { toast } from "../../../shared/ui/ToastRegion";
import { loadRemoteCapabilities } from "../../../features/connections/model/connections";
import {
  beginProjectMove,
  projectMoveHeld,
} from "../../../features/connections/model/projectClones";
import { PROJECTLESS_SESSIONS_CAPABILITY } from "../../../shared/model/host-contracts/projectless-sessions";
import { readDurableRemoteCommand } from "../../../features/connections/model/remoteOutbox";
import { parseRemotePath } from "../../../features/connections/model/remoteProjects";
import { hostSessionBinding } from "../../../features/connections/model/sessionExecutionBinding";
import {
  remoteExecutionEnvironment,
  remoteSessionProjectKey,
} from "../../../features/connections/model/sessionMachineTarget";
import { withRoomPrivacyMutation } from "../../../features/group-lock/model/roomPrivacyProjection";
import type { Session } from "../../../features/sessions/model/session";
import { setSessions } from "../../../features/sessions/model/sessionsStore";
import { canMoveDraft, leaveDraftPlace, moveDraft } from "./draftMove";
import type { useWorkspaceDirectoryActions } from "./useWorkspaceDirectoryActions";

export function useSessionMachineActions({
  sessionsRef,
  onCwdChange,
  chooseProject,
}: {
  sessionsRef: MutableRefObject<Session[]>;
  onCwdChange: ReturnType<typeof useWorkspaceDirectoryActions>["onCwdChange"];
  /** The folder to work in on that machine, given the folder the session is in now. */
  chooseProject?: (
    environmentId: string | undefined,
    cwd: string,
    sessionId: string,
  ) => Promise<string | undefined>;
}) {
  const pendingChoices = useRef(new Map<string, symbol>());
  return useStableCallback((sessionId: string, environmentId: string | undefined) => {
    const source = sessionsRef.current.find((session) => session.id === sessionId);
    if (!source || !canMoveDraft(source) || projectMoveHeld(sessionId)) return;
    pendingChoices.current.delete(sessionId);
    const originalEnvironment = remoteExecutionEnvironment(source);
    if (originalEnvironment === environmentId) return;
    const choice = Symbol();
    pendingChoices.current.set(sessionId, choice);
    const stillCurrent = () => {
      const current = sessionsRef.current.find((session) => session.id === sessionId);
      return (
        current &&
        pendingChoices.current.get(sessionId) === choice &&
        current.cwd === source.cwd &&
        remoteExecutionEnvironment(current) === originalEnvironment &&
        canMoveDraft(current)
      );
    };
    const change = async () => {
      if (source.cwd === "~" && environmentId) {
        const capabilities = await loadRemoteCapabilities(environmentId);
        if (!stillCurrent()) return;
        if (capabilities && !capabilities.includes(PROJECTLESS_SESSIONS_CAPABILITY)) {
          toast.show({
            tone: "warning",
            message: t(
              "This host cannot start sessions without a project. Update it and try again.",
            ),
          });
          return;
        }
      }
      const cwd =
        source.cwd === "~" ? "~" : await chooseProject?.(environmentId, source.cwd, sessionId);
      if (!cwd || !stillCurrent()) return;
      if (cwd !== "~" && parseRemotePath(cwd)?.environmentId !== environmentId)
        throw new Error("The folder belongs to a different machine");
      // This computer's Host keeps unfinished requests too.
      const owner = originalEnvironment ?? hostSessionBinding(source)?.environmentId;
      if (owner) {
        const pending = await readDurableRemoteCommand(
          remoteSessionProjectKey(source),
          owner,
          null,
          source.id,
        );
        if (pending.command)
          throw new Error("The original machine still owns an unfinished request");
      }
      await withRoomPrivacyMutation((token) => {
        if (!stillCurrent()) return;
        if (cwd !== "~") {
          onCwdChange(sessionId, cwd, token);
          return;
        }
        const current = sessionsRef.current.find((session) => session.id === sessionId);
        if (!current) return;
        const moved = moveDraft(current, "~", environmentId);
        leaveDraftPlace(current, moved);
        setSessions((sessions) =>
          sessions.map((session) => (session.id === sessionId ? moved : session)),
        );
      });
    };
    // Keep the old Host closed to sends through registration and the final ownership check.
    const release = source.cwd === "~" ? undefined : beginProjectMove(sessionId);
    void change()
      .finally(() => {
        release?.();
        if (pendingChoices.current.get(sessionId) === choice)
          pendingChoices.current.delete(sessionId);
      })
      .catch(() =>
        toast.show({ tone: "warning", message: t("Couldn’t change the session machine.") }),
      );
  });
}
