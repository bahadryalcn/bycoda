import { useLockOverscroll } from "../../../shared/hooks/useLockOverscroll";
import { formatDate, t, useLocale } from "../../../shared/i18n";
import { ActionHost } from "../../../shared/ui/ActionHost";
import { Button } from "../../../shared/ui/Button";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { StatusText } from "../../../shared/ui/StatusText";
import { Switch } from "../../../shared/ui/Switch";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { SurfaceLoading } from "../../../shared/ui/SurfaceLoading";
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
  onSelect,
  onToggle,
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
  onSelect: (automation: Automation) => void;
  onToggle: (automation: Automation, enabled: boolean) => void;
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
          <SurfaceLoading />
        ) : automations.length > 0 ? (
          <ul className="space-y-0.5">
            {automations.map((automation) => (
              <li key={automationKey(automation)}>
                <AutomationCard
                  automation={automation}
                  pending={isPending(automation)}
                  disabled={isDisabled(automation)}
                  active={automationKey(automation) === selectedId}
                  labels={groupLabels}
                  onSelect={() => onSelect(automation)}
                  onToggle={(enabled) => onToggle(automation, enabled)}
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
  onSelect,
  onToggle,
  pending,
  disabled,
}: {
  automation: Automation;
  active: boolean;
  labels: Record<string, string>;
  onSelect: () => void;
  onToggle: (enabled: boolean) => void;
  pending: boolean;
  disabled: boolean;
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
    automation.enabled && !stale && automation.nextRunAt > 0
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
  ]
    .filter(Boolean)
    .join(" · ");
  const label = automation.enabled
    ? t("Pause {p0}", { p0: automation.name })
    : t("Enable {p0}", { p0: automation.name });
  const schedule = [
    automation.hostTemplate?.kind === "project-scan" ? t("Project scan") : "",
    triggerLabel(automation, trigger),
  ]
    .filter(Boolean)
    .join(" · ");
  const timing = nextRun || (!stale && (automation.enabled ? lastRun : t("Paused")));
  const activity = stale ? (
    <StatusText tone="idle" wrap>
      {t("offline, last known")}
    </StatusText>
  ) : automation.host?.needsInput ? (
    <StatusText tone="needs-you" wrap>
      {t("Needs input")}
    </StatusText>
  ) : status === "failed" || status === "running" || status === "pending" ? (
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
        aria-description={`${context} · ${schedule}`}
        className="min-w-0 flex-1"
        onClick={onSelect}
      >
        <span className="automation-list-row-content">
          <TriggerMark kind={trigger?.kind ?? "time"} className="icon-sm" tone="muted" />
          <Text as="span" size="secondary" tone="primary" weight="medium" truncate>
            {automation.name}
          </Text>
          <span className="automation-list-row-context">
            <Text as="span" size="caption" tone="secondary" truncate>
              {context}
            </Text>
            <span className="automation-list-row-timing">
              <Text as="span" size="caption" tone="secondary" wrap="anywhere">
                {schedule}
                {triggers.length > 1 ? ` +${triggers.length - 1}` : null}
              </Text>
              {activity}
              {timing ? (
                <Text as="span" size="caption" tone="primary" wrap="anywhere">
                  {timing}
                </Text>
              ) : null}
            </span>
          </span>
        </span>
      </Button>
      <Switch
        className="automation-list-row-switch"
        aria-label={label}
        checked={automation.enabled}
        disabled={disabled}
        busy={pending}
        onCheckedChange={(value) => {
          if (!pending && !disabled) onToggle(value);
        }}
        compact
      />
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
