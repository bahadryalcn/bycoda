import { Tooltip } from "../../../shared/ui/Tooltip";
import { Text } from "../../../shared/ui/Text";
import { type ReactNode, useState } from "react";
import { t } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { Check, RotateCcw } from "../../../shared/ui/icons";
import { SectionLabel } from "../../../shared/ui/SectionLabel";
import { TextareaField } from "../../../shared/ui/TextareaField";
import type { BoardEpic } from "../model/epicClient";
import { projectDisplayNameFrom, useProjectLabels } from "../../projects/public/projectNames";
import "./task-epics.css";

/** The plan an epic proposes, one numbered step per task with its project and dependencies. */
export function EpicPlanSteps({ epic }: { epic: BoardEpic }) {
  const projectLabels = useProjectLabels();
  if (epic.status !== "awaiting-approval" || !epic.plan) return null;
  const tasks = epic.plan.tasks;
  const projectOf = (id: string | undefined, path: string) =>
    epic.projects.find((project) => project.id === id)?.name ??
    projectDisplayNameFrom(path, projectLabels);
  const titleOf = (key: string) => tasks.find((task) => task.key === key)?.title ?? key;
  return (
    <div className="grid min-w-0 gap-1">
      <SectionLabel as="h4" count={tasks.length}>
        {t("Plan")}
      </SectionLabel>
      <ol aria-label={t("Plan")} className="epic-plan">
        {tasks.map((task, index) => (
          <Tooltip key={task.key} label={task.prompt} asChild>
            <li key={task.key} className="epic-plan-step">
              <Text
                size="caption"
                tone="muted"
                leading="normal"
                aria-hidden
                className="epic-plan-index"
              >
                {index + 1}
              </Text>
              <span className="epic-plan-text">
                <Text
                  tone="primary"
                  size="inherit"
                  leading="inherit"
                  wrap="anywhere"
                  className="min-w-0"
                >
                  {task.title}
                </Text>
                <Text size="caption" tone="muted" leading="inherit" className="epic-plan-meta">
                  {t("in {p0}", { p0: projectOf(task.projectId, task.project) })}
                </Text>
                {task.dependsOn.length ? (
                  <Text size="caption" tone="muted" leading="inherit" className="epic-plan-meta">
                    <span className="shrink-0">{t("After")}</span>
                    <Text size="inherit" tone="inherit" truncate className="min-w-0">
                      {task.dependsOn.map((key) => titleOf(key)).join(", ")}
                    </Text>
                  </Text>
                ) : null}
              </span>
            </li>
          </Tooltip>
        ))}
      </ol>
    </div>
  );
}

/** Approve and replan for a plan waiting on the owner, or a planning run that failed. */
export function EpicApprovalBar({
  epic,
  busy,
  onApprove,
  onReplan,
  onError,
}: {
  epic: BoardEpic;
  busy: boolean;
  onApprove: () => void;
  onReplan: (feedback: string) => Promise<boolean | void>;
  onError: (reason: unknown) => void;
}): ReactNode {
  const [replanning, setReplanning] = useState(false);
  const [feedback, setFeedback] = useState("");
  const failedPlanning = epic.status === "blocked" && epic.taskIds.length === 0;
  const awaiting = epic.status === "awaiting-approval";
  const canReplan = awaiting || failedPlanning;
  if (!canReplan) return null;
  return (
    <>
      <div className="epic-card-buttons">
        {awaiting ? (
          <Button
            variant={replanning ? "secondary" : "primary"}
            size="sm"
            startIcon={<Check />}
            disabled={busy}
            onClick={onApprove}
          >
            {t("Approve")}
          </Button>
        ) : null}
        <Button
          variant="secondary"
          size="sm"
          startIcon={<RotateCcw />}
          disabled={busy}
          aria-expanded={replanning}
          onClick={() => setReplanning((open) => !open)}
        >
          {t("Replan")}
        </Button>
      </div>
      {replanning ? (
        <form
          aria-label={t("Replan")}
          className="epic-replan @max-[420px]/epic-card:flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            onReplan(feedback)
              .then((accepted) => {
                if (!accepted) return;
                setReplanning(false);
                setFeedback("");
              })
              .catch(onError);
          }}
        >
          <TextareaField
            hideLabel
            label=""
            autoFocus
            aria-label={t("Plan feedback")}
            value={feedback}
            onChange={(event) => setFeedback(event.target.value)}
            placeholder={t("What should the plan do differently? (optional)")}
            rows={2}
            fieldClassName="min-w-0 flex-1 @max-[420px]/epic-card:w-full"
            className="resize-y"
          />
          <Button variant="primary" type="submit" disabled={busy}>
            {t("Plan again")}
          </Button>
        </form>
      ) : null}
    </>
  );
}
