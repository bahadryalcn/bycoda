import { useSyncExternalStore } from "react";
import {
  ownerApprovalsSnapshot,
  presentOwnerApproval,
  subscribeOwnerApprovals,
} from "../../../notifications";
import type { VoiceToolActivityEntry } from "../../model/voiceToolActivity";
import { setVoiceApprovalPort } from "../../model/voiceRuntimeDeadline";

/** Suspends voice tool deadlines while an owner approval is waiting for the owner. */
export function installVoiceApprovalPort(): () => void {
  const port = {
    pending: (requestId: string) =>
      ownerApprovalsSnapshot().some((approval) => approval.operationId === requestId),
    subscribe: subscribeOwnerApprovals,
  };
  setVoiceApprovalPort(port);
  return () => setVoiceApprovalPort(undefined);
}

/** Matches approvals to this call's visible operation receipts. */
export function useVoiceApprovals(activities: readonly VoiceToolActivityEntry[]) {
  const approvals = useSyncExternalStore(
    subscribeOwnerApprovals,
    ownerApprovalsSnapshot,
    ownerApprovalsSnapshot,
  );
  function belongsToCall(approval: (typeof approvals)[number]) {
    return Boolean(
      approval.operationId && activities.some((entry) => entry.requestId === approval.operationId),
    );
  }
  return {
    waiting: approvals.find(belongsToCall)?.id,
    present(id: string) {
      if (
        !ownerApprovalsSnapshot().some((approval) => approval.id === id && belongsToCall(approval))
      )
        return false;
      presentOwnerApproval(id);
      return true;
    },
  };
}
