import { Text } from "../../../shared/ui/Text";
import { StatusText } from "../../../shared/ui/StatusText";
import { t } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { EPIC_FINAL_ACCEPTANCE_CRITERIA, epicPlanReviews } from "../model/hostEpics";
import type { BoardEpic } from "../model/epicClient";
import { TaskAcceptanceEvidence } from "./TaskAcceptanceEvidence";
import "./task-epics.css";

/** Final epic acceptance: its state, note, evidence and the owner's recovery actions. */
export function EpicFinalReview({
  epic,
  busy,
  displayedReason,
  onRecheckFinal,
  onOpenFinal,
}: {
  epic: BoardEpic;
  busy: boolean;
  displayedReason?: string;
  onRecheckFinal?: () => void;
  onOpenFinal?: () => void;
}) {
  if (!epic.finalReview) return null;
  if (
    epic.status === "cancelled" &&
    (!epic.finalAcceptance ||
      epic.finalAcceptance.status === "pending" ||
      epic.finalAcceptance.status === "running")
  )
    return null;
  // A single-task or simple plan runs no final review, so there is nothing to show.
  if (!epic.finalAcceptance && epic.plan && !epicPlanReviews(epic).final) return null;
  return (
    <div className="grid min-w-0 gap-2">
      <div className="flex min-w-0 flex-wrap items-center gap-x-2">
        <Text size="secondary" tone="secondary">
          {t("Final epic acceptance")}
        </Text>
        <StatusText
          tone={
            epic.finalAcceptance?.status === "passed"
              ? "done"
              : epic.finalAcceptance?.status === "failed"
                ? "failed"
                : epic.finalAcceptance?.status === "running"
                  ? "running"
                  : "idle"
          }
        >
          {epic.finalAcceptance?.status === "passed"
            ? t("Verified")
            : epic.finalAcceptance?.status === "failed"
              ? t("Failed")
              : epic.finalAcceptance?.status === "running"
                ? t("Running")
                : t("Queued")}
        </StatusText>
      </div>
      {epic.finalAcceptance?.note && epic.finalAcceptance.note !== displayedReason ? (
        <Text as="p" tone="secondary" size="inherit" className="break-words">
          {epic.finalAcceptance.note}
        </Text>
      ) : null}
      <div className="epic-card-buttons">
        {epic.finalAcceptance?.sessionId && onOpenFinal ? (
          <Button variant="secondary" size="sm" onClick={onOpenFinal}>
            {t("Open final review")}
          </Button>
        ) : null}
        {epic.status !== "cancelled" &&
        epic.finalAcceptance?.status === "failed" &&
        !epic.finalAcceptance.missingTask &&
        onRecheckFinal ? (
          <Button
            variant="secondary"
            size="sm"
            disabled={busy || epic.stale || !epic.finalReviewSupported}
            disabledReason={
              epic.stale
                ? t("The host is offline.")
                : !epic.finalReviewSupported
                  ? t("Update the selected host to recheck final acceptance.")
                  : undefined
            }
            onClick={onRecheckFinal}
          >
            {t("Recheck final acceptance")}
          </Button>
        ) : null}
      </div>
      {epic.finalAcceptance?.acceptance ? (
        <TaskAcceptanceEvidence
          task={{
            prompt: JSON.stringify({
              schema: "bycoda.task.v1",
              objective: epic.prompt,
              deliverables: [],
              acceptance: EPIC_FINAL_ACCEPTANCE_CRITERIA,
              constraints: [],
              verification: [],
            }),
            verification: { acceptance: epic.finalAcceptance.acceptance },
          }}
          onOpenReview={() => onOpenFinal?.()}
        />
      ) : null}
    </div>
  );
}
