import { MetaLine } from "../../../../shared/ui/MetaLine";
import { Text, textAttributes } from "../../../../shared/ui/Text";
import { useState } from "react";
import type { AssistantJob } from "../../../../shared/model/host-contracts/assistant";
import { t } from "../../../../shared/i18n";
import {
  actionContentAttributes,
  actionHostAttributes,
  InlineAction,
  InlineMoreAction,
  InlineTextAction,
} from "../../../../shared/ui/ActionHost";
import { Badge } from "../../../../shared/ui/Badge";
import { Button } from "../../../../shared/ui/Button";
import { Checkbox } from "../../../../shared/ui/Checkbox";
import { DropdownMenu } from "../../../../shared/ui/DropdownMenu";
import { InlineError } from "../../../../shared/ui/InlineError";
import { Progress } from "../../../../shared/ui/Progress";
import { motionAttributes } from "../../../../shared/ui/Motion";
import { WorkingIndicator } from "../../../../shared/ui/WorkingIndicator";
import {
  AlertCircle,
  CheckCircle,
  CircleX,
  Clock,
  Folder,
  Pause,
  Play,
  Square,
} from "../../../../shared/ui/icons";
import { finished, jobStatusLabel, jobStatusTone } from "./assistantRoomHelpers";
import styles from "./Jobs.module.css";

type JobAction = "pause" | "resume" | "stop" | "delete" | "keep";

/** The start-of-row status mark: running work animates, every other state has its own icon. */
function JobStatusMark({ job }: { job: AssistantJob }) {
  const icon = "icon-sm";
  let mark;
  switch (job.status) {
    case "running":
    case "planning":
      mark = <WorkingIndicator size="sm" />;
      break;
    case "done":
      mark = <CheckCircle className={icon} aria-hidden />;
      break;
    case "failed":
      mark = <CircleX className={icon} aria-hidden />;
      break;
    case "waiting":
    case "stalled":
      mark = <AlertCircle className={icon} aria-hidden />;
      break;
    case "paused":
      mark = <Pause className={icon} aria-hidden />;
      break;
    case "cancelled":
      mark = <Square className={icon} aria-hidden />;
      break;
    default:
      mark = <Clock className={icon} aria-hidden />;
  }
  const tone = jobStatusTone(job);
  return (
    <span
      {...textAttributes(
        {
          size: "inherit",
          tone:
            tone === "success" || tone === "danger" || tone === "warning" || tone === "info"
              ? tone
              : "secondary",
          leading: "inherit",
        },
        styles.mark,
      )}
    >
      {mark}
    </span>
  );
}

/** One row: status mark, title and project, one status and steps line (a meter only while running), and actions. Used by Jobs and Today. */
export function JobRow({
  onReviewTasks,
  onEdit,
  job,
  projectName,
  selected,
  selectionMode,
  busy,
  pending,
  notice,
  onSelect,
  onDetails,
  onControl,
}: {
  onReviewTasks?: () => void;
  onEdit?: (mode: "priority" | "replan") => void;
  job: AssistantJob;
  projectName: string;
  selected: boolean;
  /** Another row is selected: every checkbox stays visible. */
  selectionMode: boolean;
  busy: boolean;
  /** Another Room action is running; the row's controls wait for it. */
  pending: boolean;
  /** A message about this row, already written for the owner. */
  notice: string;
  onSelect: (selected: boolean) => void;
  onDetails: () => void;
  onControl: (action: JobAction) => void;
}) {
  const [menu, setMenu] = useState<HTMLElement | null>(null);
  const isFinished = finished(job);
  const { done, total } = job.progress;
  const canToggle = !isFinished && !job.awaitingOwnerRestart && !job.pendingTaskDeletion;
  const caption = [jobStatusLabel(job), total > 0 ? `${done}/${total}` : ""].filter(Boolean);
  const running = job.status === "running";
  const highPriority = job.kind !== "quick" && job.priority === "high";
  const sessionCount = job.sessionIds.length;
  return (
    <div {...actionHostAttributes({ selected }, styles.row)}>
      <Checkbox
        {...motionAttributes({ transition: "opacity", easing: "standard" })}
        {...actionContentAttributes(
          {
            phase: selectionMode || selected ? "always" : "interaction",
            hide: "opacity",
            focus: "within",
          },
          styles.check,
        )}
        data-action-inline=""
        data-visible={selectionMode || selected || undefined}
        aria-label={t("Select {p0}", { p0: job.title })}
        checked={selected}
        onChange={(event) => onSelect(event.currentTarget.checked)}
      />
      <JobStatusMark job={job} />
      <div className={styles.main}>
        <div className={styles.titleLine}>
          <Button
            variant="link"
            className={styles.title}
            truncate
            textSize="body"
            weight="medium"
            tooltip={job.title}
            tooltipWhen="overflow"
            onClick={onDetails}
          >
            {job.title}
          </Button>
          {highPriority && (
            <Badge size="xs" tone="warning" label={`${t("Priority")}: ${t("High")}`}>
              {t("High")}
            </Badge>
          )}
        </div>
        <div
          {...textAttributes(
            { size: "caption", tone: "secondary", leading: "inherit" },
            `${styles.progressLine} flex-wrap`,
          )}
        >
          {running && total > 0 && (
            <div className={styles.progressMeter}>
              <Progress
                compact
                aria-label={t("Progress")}
                value={done}
                max={total}
                aria-valuetext={`${done}/${total}`}
                tone={job.status === "failed" ? "danger" : "accent"}
              />
            </div>
          )}
          <MetaLine items={caption} />
          {projectName && (
            <span className="inline-flex items-center gap-1 min-w-0">
              <Folder className="icon-xs shrink-0" aria-hidden />
              <Text as="span" size="caption" tone="secondary" leading="inherit" truncate>
                {projectName}
              </Text>
            </span>
          )}
          {sessionCount > 0 && (
            <Badge size="xs" tone="neutral">
              {sessionCount === 1
                ? t("{p0} session", { p0: 1 })
                : t("{p0} sessions", { p0: sessionCount })}
            </Badge>
          )}
        </div>
        {job.dispatchState === "unknown" && (
          <InlineError>
            {t("Dispatch status unknown. Check the linked epic before retrying.")}
          </InlineError>
        )}
        {notice && <InlineError>{notice}</InlineError>}
      </div>
      <div className={styles.actions}>
        {job.pendingTaskDeletion && (
          <InlineTextAction disabled={pending} onClick={() => onControl("keep")}>
            {t("Keep job and tasks")}
          </InlineTextAction>
        )}
        {job.awaitingOwnerRestart && onReviewTasks && (
          <InlineTextAction disabled={pending} onClick={onReviewTasks}>
            {t("Review tasks")}
          </InlineTextAction>
        )}
        {canToggle && (
          <InlineAction
            reveal="always"
            label={job.status === "paused" ? t("Resume") : t("Pause")}
            loading={busy}
            disabled={pending}
            onClick={() => onControl(job.status === "paused" ? "resume" : "pause")}
          >
            {job.status === "paused" ? (
              <Play className="icon-sm" aria-hidden />
            ) : (
              <Pause className="icon-sm" aria-hidden />
            )}
          </InlineAction>
        )}
        <InlineMoreAction
          reveal="always"
          label={t("Job actions")}
          expanded={Boolean(menu)}
          loading={busy && !canToggle}
          disabled={pending}
          onOpen={setMenu}
        />
      </div>
      {menu && (
        <DropdownMenu
          label={t("Job actions")}
          anchor={menu}
          onClose={() => setMenu(null)}
          onPick={(id) => {
            setMenu(null);
            if (id === "details") onDetails();
            else if (id === "priority" || id === "replan") onEdit?.(id);
            else if (id === "review-tasks") onReviewTasks?.();
            else onControl(id as JobAction);
          }}
          items={[
            { kind: "item", id: "details", label: t("Details") },
            ...(onEdit ? [{ kind: "item" as const, id: "priority", label: t("Priority") }] : []),
            ...(onEdit &&
            !isFinished &&
            job.status !== "paused" &&
            job.epicId &&
            !job.pendingTaskDeletion &&
            !job.awaitingOwnerRestart
              ? [{ kind: "item" as const, id: "replan", label: t("Replan") }]
              : []),
            ...(job.awaitingOwnerRestart && onReviewTasks
              ? [{ kind: "item" as const, id: "review-tasks", label: t("Review tasks") }]
              : []),
            ...(job.pendingTaskDeletion
              ? [{ kind: "item" as const, id: "keep", label: t("Keep job and tasks") }]
              : !isFinished
                ? // Pause and Resume live on the row's own icon, so the menu does not repeat them.
                  [{ kind: "item" as const, id: "stop", label: t("Stop job") }]
                : []),
            { kind: "sep" },
            { kind: "item", id: "delete", label: t("Delete…"), danger: true },
          ]}
        />
      )}
    </div>
  );
}
