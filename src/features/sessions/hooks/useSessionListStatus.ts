import { useMemo } from "react";

/** Keep list status inputs stable until their source changes. */
export function useSessionListStatus(
  remote: boolean,
  sessions: readonly { id: string; status: string; needsInput?: boolean }[],
  busyIds: Set<string>,
  approvalIds: Set<string>,
) {
  const remoteStatus = useMemo(() => {
    if (!remote) return undefined;
    const listedBusySessionIds = new Set<string>();
    const listedApprovalSessionIds = new Set<string>();
    for (const session of sessions) {
      if (session.needsInput) listedApprovalSessionIds.add(session.id);
      else if (session.status === "running") listedBusySessionIds.add(session.id);
    }
    return { listedBusySessionIds, listedApprovalSessionIds };
  }, [remote, sessions]);
  return useMemo(
    () => remoteStatus ?? { listedBusySessionIds: busyIds, listedApprovalSessionIds: approvalIds },
    [remoteStatus, busyIds, approvalIds],
  );
}
