import { AutomationTrend } from "./AutomationTrend";
import { useState } from "react";
import { RecipeRunSteps } from "./RecipeRunSteps";
import { t, useFormat, useLocale } from "../../../shared/i18n";
import { DonutChart } from "../../../shared/ui/Charts";
import { WorkFilter } from "../../tasks/public/WorkFilter";
import { Button } from "../../../shared/ui/Button";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { InlineError } from "../../../shared/ui/InlineError";
import { ErrorDetails } from "../../../shared/ui/ErrorDetails";
import { Skeleton, SkeletonBar } from "../../../shared/ui/Skeleton";
import { SectionLabel } from "../../../shared/ui/SectionLabel";
import { StatusText, type StatusTextTone } from "../../../shared/ui/StatusText";
import { Surface, surfaceAttributes } from "../../../shared/ui/Surface";
import { Text } from "../../../shared/ui/Text";
import { Zap } from "../../../shared/ui/icons";
import { findTriggerEvent, triggerName } from "../model/automationTriggerCatalog";
import { hostEvent } from "../model/hostEvents";
import {
  automationRunReasonText,
  formatAutomationRunAt,
  formatAutomationRunDuration,
  type AutomationDraft,
  type AutomationRun,
  type AutomationTriggerKind,
} from "../model/automations";
import { TriggerMark } from "./TriggerEditor";

const RUN_GRID =
  "grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto_minmax(2rem,auto)] items-center gap-x-2 gap-y-1";
/** Matches the bounded native run read; a full page means older runs may exist beyond it. */
const RUN_HISTORY_LIMIT = 100;

const runColors = {
  input: "warning",
  failed: "danger",
  running: "accent",
  pending: "info",
  succeeded: "success",
  skipped: "secondary",
  cancelled: "muted",
} as const;

function runGroup(run: AutomationRun) {
  return run.status === "running" && run.needsInput ? "input" : run.status;
}

/** The saved automation's latest runs. A failed read is never shown as an empty history. */
export function AutomationRuns({
  runs,
  loading,
  error,
  draft,
  canStopRun = false,
  decisionGuarded = false,
  stoppingRunId = null,
  onRefresh,
  onStopRun,
  onOpenTask,
  onOpenEpic,
  onOpenSession,
  onDecide,
}: {
  runs: readonly AutomationRun[];
  loading: boolean;
  error: string | null;
  draft: AutomationDraft;
  /** Whether the owning Host supports stopping an active run. */
  canStopRun?: boolean;
  /** Whether the owning Host advertises `automations.decision-guard`. */
  decisionGuarded?: boolean;
  /** Run whose stop request is currently in flight. */
  stoppingRunId?: string | null;
  onRefresh: () => void;
  onStopRun?: (runId: string) => void | Promise<void>;
  onOpenTask?: (taskId: string) => void | Promise<void>;
  onOpenEpic?: (epicId: string) => void | Promise<void>;
  onOpenSession: (sessionId: string) => void | Promise<void>;
  /** Answers a recipe occurrence's decision step. */
  onDecide?: (runId: string, approve: boolean, stepId?: string) => Promise<void>;
}) {
  useLocale();
  const { formatNumber } = useFormat();
  const [filter, setFilter] = useState<string | null>(null);
  const recent = runs.slice(0, RUN_HISTORY_LIMIT);
  const totals = new Map<keyof typeof runColors, number>();
  for (const run of recent) {
    const key = runGroup(run);
    totals.set(key, (totals.get(key) ?? 0) + 1);
  }
  const data = (Object.keys(runColors) as (keyof typeof runColors)[]).flatMap((key) => {
    const value = totals.get(key);
    const tone = runColors[key];
    const color =
      tone === "secondary" || tone === "muted"
        ? `var(--ui-text-${tone})`
        : `var(--ui-tone-${tone}-fg)`;
    return value
      ? [
          {
            key,
            value,
            label: key === "input" ? t("Needs input") : runStatusLabel(key),
            tone,
            color,
          },
        ]
      : [];
  });
  const selected = data.length > 1 ? data.find((item) => item.key === filter) : undefined;
  const visible = selected ? recent.filter((run) => runGroup(run) === selected.key) : recent;
  return (
    <section aria-label={t("Recent runs")}>
      <SectionLabel as="h2" className="px-1">
        {t("Recent runs")}
      </SectionLabel>
      {loading && !runs.length ? (
        <Skeleton
          className="mt-2"
          label={t("Loading…")}
          placeholder={
            <Surface variant="card" padding="none">
              <div {...surfaceAttributes({ dividers: "pane" })}>
                {[
                  { trigger: "68%", when: "62%", status: "4rem", duration: "2.25rem" },
                  { trigger: "56%", when: "70%", status: "3.5rem", duration: "2.5rem" },
                  { trigger: "74%", when: "58%", status: "4rem", duration: "2rem" },
                ].map((row, index) => (
                  <div key={index} className={`${RUN_GRID} px-3 py-2.5`}>
                    <div className="flex min-w-0 items-center gap-2">
                      <SkeletonBar shape="square" height="var(--ui-icon-sm)" />
                      <SkeletonBar width={row.trigger} height="0.75rem" />
                    </div>
                    <SkeletonBar width={row.when} height="0.75rem" />
                    <SkeletonBar shape="pill" width={row.status} height="1.125rem" />
                    <SkeletonBar width={row.duration} height="0.75rem" />
                  </div>
                ))}
              </div>
            </Surface>
          }
        />
      ) : null}
      {error ? (
        <InlineError
          inset="row"
          className="mt-2"
          details={error}
          retry={{ onRetry: onRefresh, disabled: loading }}
        >
          {t("Could not load recent runs.")}
        </InlineError>
      ) : null}
      {runs.length > 0 ? (
        <Surface variant="card" padding="none" className="mt-2">
          <AutomationTrend runs={runs} />
          {data.length > 1 ? (
            <div className="flex flex-wrap items-center justify-center gap-3 p-3">
              <div className="w-32 max-w-full">
                <DonutChart
                  label={t("Recent runs")}
                  data={data}
                  size={128}
                  thickness={14}
                  formatValue={formatNumber}
                  legend={false}
                  activeKey={selected?.key ?? null}
                  onActiveChange={setFilter}
                  groupBelow={0}
                  maxSegments={data.length}
                />
              </div>
              <div className="flex min-w-0 flex-1 basis-56 flex-wrap gap-1">
                <Button
                  size="sm"
                  variant="chip"
                  pressed={!selected}
                  onClick={() => setFilter(null)}
                >
                  {t("All")}
                </Button>
                {data.map(({ key, label, value, tone }) => (
                  <WorkFilter
                    key={key}
                    label={label}
                    count={value}
                    tone={tone}
                    selected={selected?.key === key}
                    onSelect={() => setFilter(selected?.key === key ? null : key)}
                  />
                ))}
              </div>
            </div>
          ) : null}
          <ul {...surfaceAttributes({ dividers: "pane" }, "grid grid-cols-[minmax(0,1fr)_auto]")}>
            {visible.map((run) => (
              <RunRow
                key={run.id}
                run={run}
                draft={draft}
                canStopRun={canStopRun}
                decisionGuarded={decisionGuarded}
                stopping={stoppingRunId === run.id}
                onStopRun={onStopRun}
                onOpenSession={onOpenSession}
                onOpenTask={onOpenTask}
                onOpenEpic={onOpenEpic}
                onDecide={onDecide}
              />
            ))}
          </ul>
          {runs.length >= RUN_HISTORY_LIMIT ? (
            <Text as="div" size="caption" tone="muted" className="px-4 py-2">
              {t("Showing the latest {p0} runs. Older runs may not be shown.", {
                p0: RUN_HISTORY_LIMIT,
              })}
            </Text>
          ) : null}
        </Surface>
      ) : !loading && !error ? (
        <EmptyState
          context="panel"
          illustration={false}
          description={t("This automation has not run yet.")}
        />
      ) : null}
    </section>
  );
}

function RunRow({
  onOpenTask,
  onOpenEpic,
  run,
  draft,
  canStopRun,
  decisionGuarded,
  stopping,
  onStopRun,
  onOpenSession,
  onDecide,
}: {
  run: AutomationRun;
  onOpenTask?: (taskId: string) => void | Promise<void>;
  onOpenEpic?: (epicId: string) => void | Promise<void>;
  draft: AutomationDraft;
  canStopRun?: boolean;
  decisionGuarded?: boolean;
  stopping?: boolean;
  onStopRun?: (runId: string) => void | Promise<void>;
  onOpenSession: (sessionId: string) => void | Promise<void>;
  onDecide?: (runId: string, approve: boolean, stepId?: string) => Promise<void>;
}) {
  useLocale();
  const trigger = runTriggerMeta(run, draft);
  const sessionId = run.sessionId;
  const canOpen = Boolean(sessionId || (run.taskId && onOpenTask) || (run.epicId && onOpenEpic));
  const when = formatAutomationRunAt(run.scheduledFor || run.createdAt);
  const showOutcome = !run.recipe && (run.status === "failed" || run.status === "skipped");
  const detail = showOutcome ? run.error : undefined;
  const reasonText = showOutcome ? automationRunReasonText(run) : undefined;
  const activeRun = run.status === "running" || run.status === "pending";
  const showStop = Boolean(canStopRun && onStopRun && activeRun);
  const isStopping = activeRun && Boolean(run.cancellationRequested || stopping);
  return (
    <li
      data-run-status={runGroup(run)}
      className="col-span-full grid grid-cols-subgrid items-center"
    >
      <Button
        type="button"
        disabled={!canOpen}
        disabledReason={
          canOpen || run.recipe
            ? undefined
            : draft.hostAction === "plan"
              ? t("This run has no epic yet")
              : t("This run has no session yet")
        }
        onClick={() => {
          if (run.taskId && onOpenTask) {
            void onOpenTask(run.taskId);
            return;
          }
          if (run.epicId && onOpenEpic) {
            void onOpenEpic(run.epicId);
            return;
          }
          if (!sessionId) return;
          void onOpenSession(sessionId);
        }}
        variant="item"
        className={`${RUN_GRID} min-w-0 w-full`}
      >
        <Text size="inherit" tone="neutral" className="flex min-w-0 items-center gap-2">
          {trigger.kind === "event" ? (
            <Zap className="icon-sm shrink-0" tone="muted" />
          ) : (
            <TriggerMark kind={trigger.kind} className="icon-sm shrink-0" tone="muted" />
          )}
          <Text size="inherit" tone="inherit" truncate className="min-w-0">
            {when}
          </Text>
        </Text>
        <Text size="inherit" tone="muted" truncate>
          {run.trigger === "scheduled" && draft.hostTrigger?.kind !== "continuous" ? (
            <span className="sr-only">{trigger.label}</span>
          ) : (
            trigger.label
          )}
        </Text>
        <span>
          {/* Still running, but stuck until the owner answers. */}
          {run.status === "running" && run.needsInput && !isStopping ? (
            <StatusText tone="needs-you" className="shrink-0 whitespace-nowrap">
              {t("Needs input")}
            </StatusText>
          ) : (
            <RunStatusPill status={run.status} stopping={isStopping} />
          )}
        </span>
        <Text size="inherit" tone="muted" className="text-end tabular-nums">
          {formatAutomationRunDuration(run)}
        </Text>
      </Button>
      {showStop ? (
        <Button
          type="button"
          size="xs"
          variant="ghost"
          tone="danger"
          className="me-2"
          loading={stopping}
          disabled={Boolean(run.cancellationRequested) || stopping}
          disabledReason={t("Stopping…")}
          onClick={() => void onStopRun?.(run.id)}
        >
          {t("Stop run")}
        </Button>
      ) : detail ? (
        <ErrorDetails
          title={`${runStatusLabel(run.status)}, ${when}`}
          detail={detail}
          className="me-2"
        >
          {reasonText ? (
            <Text as="p" size="secondary" tone="secondary">
              {reasonText}
            </Text>
          ) : null}
        </ErrorDetails>
      ) : null}
      {reasonText ? (
        <Text as="p" size="caption" tone="secondary" className="col-span-full px-3 pb-2">
          {reasonText}
        </Text>
      ) : null}
      {run.recipe ? (
        <div className="col-span-full">
          <RecipeRunSteps
            instance={run.recipe}
            running={run.status === "running"}
            decisionGuarded={decisionGuarded}
            onOpenTask={onOpenTask}
            onDecide={onDecide ? (approve, stepId) => onDecide(run.id, approve, stepId) : undefined}
          />
        </div>
      ) : null}
    </li>
  );
}

export function RunStatusPill({
  status,
  stopping = false,
}: {
  status: AutomationRun["status"];
  stopping?: boolean;
}) {
  useLocale();
  const showStopping = stopping && (status === "running" || status === "pending");
  return (
    <StatusText
      tone={showStopping ? "needs-you" : runStatusTone(status)}
      className="shrink-0 whitespace-nowrap"
    >
      {showStopping ? t("Stopping") : runStatusLabel(status)}
    </StatusText>
  );
}

function runStatusLabel(status: AutomationRun["status"]): string {
  if (status === "succeeded") return t("Succeeded");
  if (status === "failed") return t("Failed");
  if (status === "skipped") return t("Skipped");
  if (status === "cancelled") return t("Cancelled");
  if (status === "running") return t("Running");
  return t("Pending");
}

function runStatusTone(status: AutomationRun["status"]): StatusTextTone {
  if (status === "succeeded") return "done";
  if (status === "failed") return "failed";
  if (status === "skipped") return "needs-you";
  if (status === "running") return "running";
  return "idle";
}

function runTriggerMeta(
  run: AutomationRun,
  draft: AutomationDraft,
): { kind: AutomationTriggerKind | "event"; label: string } {
  if (run.trigger === "manual") return { kind: "time", label: t("Test run") };
  if (run.trigger === "scheduled") {
    return {
      kind: "time",
      label: draft.hostTrigger?.kind === "continuous" ? t("Continuous") : t("Scheduled"),
    };
  }
  if (!run.eventKind && draft.hostTrigger?.kind === "event") {
    const event = hostEvent(draft.hostTrigger.event);
    return { kind: event.kind, label: event.label() };
  }
  const kind = run.eventKind ?? draft.triggerKind;
  if (kind === "time") return { kind: "event", label: t("Event") };
  const event = run.event ?? (kind === draft.triggerKind ? draft.triggerEvent : "");
  return { kind, label: findTriggerEvent(kind, event)?.label ?? triggerName(kind) };
}
