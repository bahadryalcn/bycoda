import { useCallback, useMemo } from "react";
import type { Submit } from "../helpers/types";
import { type OrchestrationWorkerDetail } from "../../../features/orchestration/ui/OrchestrationActions";
import {
  type OrchestrationProposal,
  withOrchestrationProposal,
  validateOrchestrationSettings,
} from "../../../features/orchestration/model/orchestrationPlan";
import { sessionsRef, setSessions } from "../../../features/sessions/model/sessionsStore";
import { t } from "../../../shared/i18n";
import { showSubmitNotice } from "../sessions/submit/submitNotice";

/** Only the Host starts Orchestrator work now, and it has no record of an old card. */
const oldPlanRefusal = () =>
  t("This plan is from an older version and cannot start. Its request is kept in this chat.");

export interface OrchestrationActionsDeps {
  onOpenApprovalSession: (sessionId: string) => Promise<boolean>;
  queueWorkerPanes: (workers: OrchestrationWorkerDetail[]) => void;
  onSubmit: Submit;
}

export function useOrchestrationActions({
  onOpenApprovalSession,
  queueWorkerPanes,
}: OrchestrationActionsDeps) {
  const updateOrchestrationCard = useCallback(
    (leadId: string, blockId: string, proposal: OrchestrationProposal) => {
      const next = sessionsRef.current.map((session) =>
        session.id === leadId ? withOrchestrationProposal(session, blockId, proposal) : session,
      );
      sessionsRef.current = next;
      setSessions(next);
      return next.find((session) => session.id === leadId);
    },
    [],
  );
  const orchestrationActions = useMemo(
    () => ({
      open: onOpenApprovalSession,
      openAgents: queueWorkerPanes,
      update: (leadId: string, blockId: string, edited: OrchestrationProposal) => {
        const session = sessionsRef.current.find((entry) => entry.id === leadId);
        const proposal = session?.blocks.find((block) => block.id === blockId)?.orchestration;
        if (!session || session.busy || proposal?.status !== "ready") return;
        // Keep the discovered catalog authoritative while allowing task and parallelism edits.
        const settings = validateOrchestrationSettings({
          ...proposal.settings,
          maxWorkers: edited.settings.maxWorkers,
        });
        updateOrchestrationCard(leadId, blockId, {
          ...proposal,
          settings,
          tasks: edited.tasks,
        });
      },
      // Either would start the app's old engine or a turn that no longer plans.
      confirm: async () => {
        throw new Error(oldPlanRefusal());
      },
      retry: (leadId: string) => showSubmitNotice(leadId, oldPlanRefusal()),
    }),
    [onOpenApprovalSession, queueWorkerPanes, updateOrchestrationCard],
  );

  return { orchestrationActions, onSelectLiveAgent: onOpenApprovalSession };
}
