import { MetaLine } from "../../../shared/ui/MetaLine";
import { useLockOverscroll } from "../../../shared/hooks/useLockOverscroll";
import { formatDate, t, useLocale } from "../../../shared/i18n";
import { ActionHost, actionContentAttributes } from "../../../shared/ui/ActionHost";
import { Button } from "../../../shared/ui/Button";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { StatusText } from "../../../shared/ui/StatusText";
import { Switch } from "../../../shared/ui/Switch";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { Skeleton, SkeletonBar } from "../../../shared/ui/Skeleton";
import { Eye, Pencil, Play } from "../../../shared/ui/icons";
import { Text } from "../../../shared/ui/Text";
import { projectKey, projectName } from "../../../shared/lib/paths";
import { formatGithubRelativeTime } from "../../../shared/i18n/format";
import { isoTimestamp } from "../../../shared/lib/time/timestamps";
import { resolveTabGroupLabel } from "../../workspace/public/tabGroups";
import { automationKey } from "../model/automationKey";
import { findTriggerEvent, triggerName } from "../model/automationTriggerCatalog";
import {
  automationScheduleLabel,
  automationTriggers,
  type Automation,
  type AutomationTrigger,
} from "../model/automations";
import { RunStatusPill } from "./AutomationRuns";
import { TriggerMark } from "./TriggerEditor";

/** The automations as one column of rows; each row's switch pauses or resumes it at once. */
export function AutomationList({
  automations,
  loading,
  filtered,
  selectedId,
  groupLabels,
  isPending,
  isDisabled,
  runningId,
  dirtyId,
  onInspect,
  onSelect,
  onEdit,
  onToggle,
  onRun,
}: {
  automations: readonly Automation[];
  loading: boolean;
  /** A search or status filter hides rows, so an empty list is not first use. */
  filtered: boolean;
  /** The automation open in the editor, if any. */
  selectedId: string | null;
  groupLabels: Record<string, string>;
  isPending: (automation: Automation) => boolean;
  isDisabled: (automation: Automation) => boolean;
  runningId: string | null;
  dirtyId: string | null;
  onInspect: (automation: Automation) => void;
  onSelect: (automation: Automation) => void;
  onEdit: (automation: Automation) => void;
  onToggle: (automation: Automation, enabled: boolean) => void;
  onRun: (automation: Automation) => void;
}) {
  useLocale();
  const lockOverscroll = useLockOverscroll<HTMLDivElement>();
  return (
    <aside
      {...surfaceAttributes(
        { frame: "pane", edge: "responsive-end" },
        "automation-list flex shrink-0 flex-col",
      )}
    >
      <div ref={lockOverscroll} className="min-h-0 flex-1 overflow-y-auto overscroll-none p-1.5">
        {loading ? (
          <Skeleton
            label={t("Loading…")}
            placeholder={
              <div className="grid gap-0.5">
                {[
                  { title: "62%", schedule: "78%", meta: "48%" },
                  { title: "52%", schedule: "66%", meta: "58%" },
                  { title: "70%", schedule: "82%", meta: "44%" },
                  { title: "58%", schedule: "72%", meta: "52%" },
                  { title: "64%", schedule: "60%", meta: "46%" },
                ].map((row, index) => (
                  <div
                    key={index}
                    className="automation-list-row items-center gap-2 py-2.5 ps-3 pe-2"
                  >
                    <div className="automation-list-row-content">
                      <SkeletonBar shape="square" height="var(--ui-icon-sm)" />
                      <SkeletonBar width={row.title} height="0.875rem" />
                      <div className="automation-list-row-context">
                        <SkeletonBar width={row.schedule} height="0.625rem" />
                        <SkeletonBar width={row.meta} height="0.625rem" />
                      </div>
                    </div>
                    <div className="automation-list-row-actions flex items-center gap-2">
                      <SkeletonBar shape="pill" width="2.25rem" height="1.25rem" />
                    </div>
                  </div>
                ))}
              </div>
            }
          />
        ) : automations.length > 0 ? (
          <ul className="space-y-0.5">
            {automations.map((automation) => (
              <li key={automationKey(automation)}>
                <AutomationCard
                  automation={automation}
                  pending={isPending(automation)}
                  disabled={isDisabled(automation)}
                  active={automationKey(automation) === selectedId}
                  running={automationKey(automation) === runningId}
                  anotherRunPending={runningId !== null}
                  hasDraft={automationKey(automation) === dirtyId}
                  labels={groupLabels}
                  onInspect={() => onInspect(automation)}
                  onSelect={() => onSelect(automation)}
                  onEdit={() => onEdit(automation)}
                  onToggle={(enabled) => onToggle(automation, enabled)}
                  onRun={() => onRun(automation)}
                />
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState
            context="list"
            kind={filtered ? "filtered" : "empty"}
            description={filtered ? t("No matching automations") : t("No automations yet")}
          />
        )}
      </div>
    </aside>
  );
}

function AutomationCard({
  automation,
  active,
  labels,
  onInspect,
  onSelect,
  onEdit,
  onToggle,
  pending,
  disabled,
  running,
  anotherRunPending,
  hasDraft,
  onRun,
}: {
  automation: Automation;
  active: boolean;
  labels: Record<string, string>;
  onInspect: () => void;
  onSelect: () => void;
  onEdit: () => void;
  onToggle: (enabled: boolean) => void;
  pending: boolean;
  disabled: boolean;
  running: boolean;
  anotherRunPending: boolean;
  hasDraft: boolean;
  onRun: () => void;
}) {
  useLocale();
  const key = projectKey(automation.cwd);
  const project = automation.cwd
    ? resolveTabGroupLabel(key, labels, projectName(automation.cwd))
    : t("General");
  const lastRunIso = automation.lastRunAt ? isoTimestamp(automation.lastRunAt) : undefined;
  const lastRun = lastRunIso ? formatGithubRelativeTime(lastRunIso) : null;
  const triggers = automationTriggers(automation);
  const trigger = triggers[0];
  const stale = automation.host?.stale;
  const status = automation.lastRunStatus;
  const nextRun =
    automation.enabled &&
    !stale &&
    automation.hostTrigger?.kind !== "event" &&
    automation.nextRunAt > 0
      ? t("Next: {p0}", {
          p0: formatDate(automation.nextRunAt, {
            month: "short",
            day: "numeric",
            hour: "numeric",
            minute: "2-digit",
          }),
        })
      : "";
  const context = [
    project,
    automation.host ? t("on {p0}", { p0: automation.host.machineName }) : "",
  ];
  const label = automation.enabled
    ? t("Pause {p0}", { p0: automation.name })
    : t("Enable {p0}", { p0: automation.name });
  const scheduleSummary = [
    automation.hostTemplate?.kind === "project-scan" ? t("Project scan") : "",
    `${triggerLabel(automation, trigger)}${triggers.length > 1 ? ` +${triggers.length - 1}` : ""}`,
  ];
  const timing = nextRun || (!stale && (automation.enabled ? lastRun : t("Paused")));
  const activity = stale ? (
    <StatusText tone="idle" wrap>
      {t("offline, last known")}
    </StatusText>
  ) : automation.host?.needsInput ? (
    <StatusText tone="needs-you" wrap>
      {t("Needs input")}
    </StatusText>
  ) : status === "skipped" ||
    status === "failed" ||
    status === "running" ||
    status === "pending" ? (
    <RunStatusPill status={status} />
  ) : null;
  return (
    <ActionHost variant="row" selected={active} className="automation-list-row">
      <Button
        data-action-primary=""
        variant="item"
        align="start"
        controlHeight="auto"
        padding={{ block: "md" }}
        aria-current={active ? "true" : undefined}
        aria-label={t("Open {p0}", { p0: automation.name })}
        aria-description={[...scheduleSummary, ...context, timing].filter(Boolean).join(", ")}
        className="min-w-0 flex-1"
        onClick={onSelect}
      >
        <span className="automation-list-row-content">
          <TriggerMark kind={trigger?.kind ?? "time"} className="icon-sm" tone="muted" />
          <Text as="span" size="body" tone="primary" weight="medium" truncate>
            {automation.name}
          </Text>
          <span className="automation-list-row-context">
            <MetaLine items={scheduleSummary} />
            <span
              className={
                active && nextRun && !activity
                  ? "automation-list-row-metadata flex-wrap @min-[640px]/automations:hidden"
                  : "automation-list-row-metadata flex-wrap"
              }
            >
              <MetaLine items={[...context, !activity && timing ? timing : ""]} />
              {activity}
            </span>
          </span>
        </span>
      </Button>
      <div className="automation-list-row-actions">
        <span
          {...actionContentAttributes({
            phase: active ? "always" : "interaction",
            hide: "display",
            display: "inline-flex",
          })}
        >
          <Button
            iconOnly
            size="xs"
            variant="ghost"
            label={t("Inspect {p0}", { p0: automation.name })}
            startIcon={<Eye className="icon-sm" />}
            onClick={onInspect}
          />
        </span>
        {/* The open detail owns edit and run while both panes are visible. */}
        <span className={active ? "contents @min-[640px]/automations:hidden" : "contents"}>
          <Button
            iconOnly
            size="xs"
            label={t("Edit {p0}", { p0: automation.name })}
            variant="ghost"
            startIcon={<Pencil className="icon-sm" />}
            disabled={disabled || stale}
            disabledReason={stale ? t("Unavailable while this machine is offline.") : undefined}
            onClick={onEdit}
          />
          <Button
            iconOnly
            size="xs"
            label={t("Run {p0}", { p0: automation.name })}
            tooltip={t("Run now")}
            variant="ghost"
            startIcon={<Play className="icon-sm" />}
            loading={running}
            disabled={disabled || pending || anotherRunPending || hasDraft || stale}
            disabledReason={
              stale
                ? t("Unavailable while this machine is offline.")
                : hasDraft
                  ? t("Save or reset your changes before running.")
                  : t("Wait for the current operation to finish")
            }
            onClick={onRun}
          />
        </span>
        <Switch
          aria-label={label}
          checked={automation.enabled}
          disabled={disabled || hasDraft || stale}
          busy={pending}
          onCheckedChange={(value) => {
            if (!pending && !disabled && !hasDraft && !stale) onToggle(value);
          }}
          compact
        />
      </div>
    </ActionHost>
  );
}

function triggerText(trigger: AutomationTrigger): string {
  return trigger.kind === "time"
    ? automationScheduleLabel(trigger)
    : (findTriggerEvent(trigger.kind, trigger.event)?.label ?? triggerName(trigger.kind));
}

/** The first trigger; the card lists the others behind a "+N". */
function triggerLabel(automation: Automation, first: AutomationTrigger | undefined): string {
  if (automation.hostTrigger || automation.hostRunAt !== undefined)
    return automationScheduleLabel(automation);
  return first ? triggerText(first) : t("No trigger, never runs");
}
