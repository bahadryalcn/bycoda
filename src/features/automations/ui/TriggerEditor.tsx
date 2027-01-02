import { Text, type TextTone } from "../../../shared/ui/Text";
import { useEffect, useEffectEvent, useState } from "react";
import { ActionHost, InlineAction } from "../../../shared/ui/ActionHost";
import { TimePicker } from "../../../shared/ui/TimePicker";
import { TextField } from "../../../shared/ui/TextField";
import { SearchableSelect } from "../../../shared/ui/SearchableSelect";
import { CheckCircle, Clock, Inbox, X } from "../../../shared/ui/icons";
import { InboxProviderMark } from "../../inbox/ui/InboxProviderMark";
import { formatDate, t, useLocale } from "../../../shared/i18n";
import { gitBranches } from "../../../platform/tauri/fs";
import { looksLikeProject } from "../../projects/model/recents";
import {
  AUTOMATION_WEEKDAYS,
  automationWeekdayName,
  gmtOffsetLabel,
  nextAutomationRunAt,
  nextRunPreview,
  type AutomationTrigger,
  type AutomationTriggerKind,
} from "../model/automations";
import { previewHostAutomation, type HostSchedulePreview } from "../model/hostAutomationClient";
import { findTriggerEvent } from "../model/automationTriggerCatalog";
import type { AutomationSchedule } from "../model/automationSchedule";

export function TriggerMark({
  kind,
  className,
  tone,
}: {
  kind: AutomationTriggerKind;
  className?: string;
  tone?: TextTone;
}) {
  useLocale();
  if (kind === "time") {
    return <Clock className={className} tone={tone} strokeWidth={1.5} />;
  }
  if (kind === "tasks") return <CheckCircle className={className} tone={tone} strokeWidth={1.5} />;
  if (kind === "social") return <Inbox className={className} tone={tone} strokeWidth={1.5} />;
  return <InboxProviderMark provider={kind} className={className} tone={tone} />;
}

export function TriggerRow({
  trigger,
  cwd,
  background = false,
  machineId,
  onChange,
  onRemove,
}: {
  trigger: AutomationTrigger;
  cwd: string;
  background?: boolean;
  machineId?: string;
  onChange: (trigger: AutomationTrigger) => void;
  onRemove: () => void;
}) {
  useLocale();
  // Branch names belong to the project they were read for; another project or a
  // trigger without a branch has none until its own read answers.
  const [loadedBranches, setLoadedBranches] = useState<{ path: string; names: string[] }>({
    path: "",
    names: [],
  });
  const projectPath = looksLikeProject(cwd) ? cwd : "";
  const push = trigger.event === "push_to_branch";
  const branches =
    projectPath && push && loadedBranches.path === projectPath ? loadedBranches.names : [];
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Sync branch choices with the selected Git repository only for push events.
  useEffect(() => {
    if (!projectPath || !push) return;
    let cancelled = false;
    void gitBranches(projectPath).then(
      (info) => {
        if (!cancelled)
          setLoadedBranches({
            path: projectPath,
            names: info.branches.map((branch) => branch.name),
          });
      },
      () => {
        if (!cancelled) setLoadedBranches({ path: projectPath, names: [] });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [projectPath, push]);
  const branchOptions = branches.map((name) => ({ value: name, label: name }));
  if (trigger.branch && !branchOptions.some((option) => option.value === trigger.branch)) {
    branchOptions.unshift({ value: trigger.branch, label: trigger.branch });
  }
  const previewKey = `${machineId}:${trigger.scheduleKind}:${trigger.time}:${trigger.minute}:${trigger.dayOfWeek}`;
  const readPreview = useEffectEvent((host: string) => previewHostAutomation(host, trigger));
  const [preview, setPreview] = useState<{ key: string; value: HostSchedulePreview | null } | null>(
    null,
  );
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Sync next run with the execution Host only when schedule inputs change.
  useEffect(() => {
    if (!background || !machineId || trigger.kind !== "time") return;
    let cancelled = false;
    void readPreview(machineId).then(
      (value) => {
        if (!cancelled) setPreview({ key: previewKey, value });
      },
      () => {
        if (!cancelled) setPreview({ key: previewKey, value: null });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [background, machineId, previewKey, trigger.kind]);
  const hostPreview = preview?.key === previewKey ? preview.value : undefined;
  const nextAt =
    trigger.kind === "time"
      ? background
        ? (hostPreview?.nextRunAt ?? 0)
        : nextAutomationRunAt(trigger)
      : 0;

  return (
    <ActionHost
      controlMinHeight="large"
      padding={{ inline: "md", block: "xs" }}
      className="-mx-2 min-w-0 items-start gap-2.5"
    >
      <span className="flex h-8 shrink-0 items-center">
        <TriggerMark kind={trigger.kind} className="icon-sm" tone="muted" />
      </span>
      <Text
        as="div"
        size="secondary"
        tone="neutral"
        className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5 gap-y-1"
      >
        {trigger.kind === "time" ? (
          <TimeTriggerSentence
            trigger={trigger}
            nextAt={nextAt}
            loading={background && !!machineId && hostPreview === undefined}
            onChange={onChange}
            executionTimeZone={background ? (hostPreview?.timeZone ?? null) : undefined}
          />
        ) : (
          <EventTriggerSentence
            trigger={trigger}
            branchOptions={branchOptions}
            projectChosen={Boolean(projectPath)}
            onChange={onChange}
          />
        )}
      </Text>
      <InlineAction label={t("Remove trigger")} onClick={onRemove}>
        <X />
      </InlineAction>
    </ActionHost>
  );
}

export function TimeTriggerSentence<T extends AutomationSchedule>({
  trigger,
  nextAt,
  loading,
  executionTimeZone,
  onChange,
}: {
  trigger: T;
  nextAt: number;
  loading?: boolean;
  executionTimeZone?: string | null;
  onChange: (trigger: T) => void;
}) {
  useLocale();
  const dayOptions = AUTOMATION_WEEKDAYS.map((value) => ({
    value: String(value),
    label: automationWeekdayName(value),
  }));
  const minuteValues = [0, 15, 30, 45];
  if (
    Number.isInteger(trigger.minute) &&
    trigger.minute >= 0 &&
    trigger.minute <= 59 &&
    !minuteValues.includes(trigger.minute)
  ) {
    minuteValues.push(trigger.minute);
    minuteValues.sort((a, b) => a - b);
  }
  const minuteOptions = minuteValues.map((value) => ({
    value: String(value),
    label: `:${String(value).padStart(2, "0")}`,
  }));
  const prefix =
    trigger.scheduleKind === "hourly"
      ? t("Every hour at")
      : trigger.scheduleKind === "daily"
        ? t("Every day at")
        : trigger.scheduleKind === "weekdays"
          ? t("Every weekday at")
          : t("Every week on");
  return (
    <>
      <span>{prefix}</span>
      {trigger.scheduleKind === "weekly" ? (
        <>
          <TriggerPill
            label={t("Day")}
            value={String(trigger.dayOfWeek)}
            options={dayOptions}
            onChange={(value) => onChange({ ...trigger, dayOfWeek: Number(value) })}
          />
          <span>{t("at")}</span>
        </>
      ) : null}
      {trigger.scheduleKind === "hourly" ? (
        <TriggerPill
          label={t("Minute")}
          value={String(trigger.minute)}
          options={minuteOptions}
          onChange={(value) => onChange({ ...trigger, minute: Number(value) })}
        />
      ) : (
        <TimePicker
          label={t("Time")}
          hideLabel
          required
          value={trigger.time}
          onChange={(value) => {
            if (value) onChange({ ...trigger, time: value });
          }}
        />
      )}
      {!loading && executionTimeZone !== null ? (
        <Text size="inherit" tone="muted">
          {executionTimeZone ?? gmtOffsetLabel()}
        </Text>
      ) : null}
      <Text size="caption" tone="muted" className="basis-full">
        {loading
          ? t("Loading…")
          : executionTimeZone === undefined
            ? nextRunPreview(nextAt)
            : executionTimeZone && nextAt
              ? t("Next run {p0}", {
                  p0: formatDate(nextAt, {
                    timeZone: executionTimeZone,
                    month: "short",
                    day: "numeric",
                    year: "numeric",
                    hour: "numeric",
                    minute: "2-digit",
                    timeZoneName: "short",
                  }),
                })
              : t("Host schedule preview unavailable")}
      </Text>
    </>
  );
}

export function EventTriggerSentence({
  trigger,
  branchOptions,
  projectChosen,
  onChange,
}: {
  trigger: AutomationTrigger;
  branchOptions: { value: string; label: string }[];
  projectChosen: boolean;
  onChange: (trigger: AutomationTrigger) => void;
}) {
  useLocale();
  if (trigger.kind === "tasks" || trigger.kind === "social")
    return <span>{findTriggerEvent(trigger.kind, trigger.event)?.label ?? trigger.event}</span>;
  const stem =
    trigger.event === "push_to_branch"
      ? "Push"
      : (findTriggerEvent(trigger.kind, trigger.event)?.label ?? trigger.event);
  const push = trigger.event === "push_to_branch";
  const labeled = trigger.event === "issue_labeled" || trigger.event === "pull_request_labeled";
  return (
    <>
      {labeled ? (
        <>
          <span>{t("Label")}</span>
          <TextField
            label={t("Label")}
            hideLabel
            aria-label={t("Label")}
            value={trigger.label ?? ""}
            onChange={(event) => onChange({ ...trigger, label: event.target.value })}
            placeholder={t("any label")}
            spellCheck={false}
            autoComplete="off"
            fieldClassName="w-32"
          />
          <span>
            {t("added to")} {trigger.event === "issue_labeled" ? t("issue") : t("pull request")}
          </span>
        </>
      ) : (
        <span>{stem}</span>
      )}
      {push ? (
        <>
          <span>{t("on")}</span>
          <TriggerPill
            label={t("Branch")}
            value={trigger.branch}
            options={branchOptions}
            placeholder={t("Select a branch")}
            disabled={!projectChosen}
            emptyLabel={projectChosen ? t("No branches found") : t("Choose a project first")}
            onChange={(value) => onChange({ ...trigger, branch: value })}
          />
          {!projectChosen ? <span>{t("Choose a project first")}</span> : null}
        </>
      ) : null}
    </>
  );
}

function TriggerPill({
  label,
  value,
  options,
  onChange,
  placeholder,
  disabled,
  emptyLabel,
}: {
  label: string;
  value: string;
  options: readonly { value: string; label: string; keywords?: string }[];
  onChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  emptyLabel?: string;
}) {
  useLocale();
  return (
    <SearchableSelect
      hideLabel
      label={label}
      value={value}
      options={options}
      onChange={onChange}
      placeholder={placeholder}
      disabled={disabled}
      emptyLabel={emptyLabel}
      variant="pill"
      searchable={label === t("Branch") || options.length > 8}
    />
  );
}
