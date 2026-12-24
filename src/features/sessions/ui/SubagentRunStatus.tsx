import type { ReactNode } from "react";
import { useT } from "../../../shared/i18n";
import { Check, CircleHelp } from "../../../shared/ui/icons";
import { StepStrip } from "../../../shared/ui/StepStrip";
import { Text, type TextTone } from "../../../shared/ui/Text";
import type { DockAgentStatus } from "../model/activityDock";
import type { SubagentStepStrip } from "../model/subagentStepStrip";
import { AgentClock } from "./AgentClock";
import { AgentStatusDot } from "./AgentStatusDot";
import { lifecycleLabel } from "./SubagentAnatomy";
import styles from "./SubagentRow.module.css";

/** Ink stays quiet while a run is fine; only states that want attention take a colour. */
const STATUS_TONE: Record<DockAgentStatus, TextTone> = {
  running: "primary",
  done: "muted",
  failed: "danger",
  stopped: "warning",
  interrupted: "warning",
  unanswered: "muted",
};

/** What a screen reader hears for the row, since the strip and its marks are visual. */
export function subagentRunDescription(
  label: string,
  strip: SubagentStepStrip,
  runFailed: boolean,
  t: ReturnType<typeof useT>,
): string {
  const steps = strip.total === 1 ? t("1 step") : t("{p0} steps", { p0: strip.total });
  return [
    label,
    strip.total ? steps : "",
    strip.failed && !runFailed ? t("{p0} failed", { p0: strip.failed }) : "",
  ]
    .filter(Boolean)
    .join(", ");
}

/** "12 steps", with the failed ones apart from the run's own outcome. */
function StepCount({ strip, status }: { strip: SubagentStepStrip; status: DockAgentStatus }) {
  const t = useT();
  if (!strip.total) return null;
  return (
    <>
      {strip.total === 1 ? t("1 step") : t("{p0} steps", { p0: strip.total })}
      {strip.failed && status !== "failed" ? (
        <Text size="inherit" tone="danger" weight="medium">
          {" "}
          {t("{p0} failed", { p0: strip.failed })}
        </Text>
      ) : null}
    </>
  );
}

/**
 * A run's state, clock and recent steps, on the row's trailing side. `list` lays the state's mark
 * and word and the elapsed time and steps into the columns of the row list; `card` is the card's
 * last line. A finished run stays quiet: a tick and its word, no colour.
 * A run has no known total, so there is no progress bar: its mark says where it stands.
 */
export function SubagentRunStatus({
  status,
  needsInput,
  startedAt,
  endedAt,
  strip,
  layout = "row",
  recovery,
  answer,
}: {
  status: DockAgentStatus;
  needsInput: boolean;
  startedAt?: number;
  endedAt?: number;
  strip: SubagentStepStrip;
  layout?: "row" | "list" | "card";
  /** Takes the state's place on a card, such as Retry on a failed one. */
  recovery?: ReactNode;
  /** Takes the time's place on a card that waits for the user. */
  answer?: ReactNode;
}) {
  const t = useT();
  const waiting = status === "running" && needsInput;
  const showLabel = layout !== "row" || waiting || (status !== "running" && status !== "done");
  const label = waiting
    ? t("Needs input")
    : status === "stopped"
      ? t("Stopped")
      : lifecycleLabel(status, t);
  const mark = waiting ? (
    <CircleHelp className="icon-xs shrink-0" tone="feature" />
  ) : status === "done" && layout !== "row" ? (
    <Check className="icon-xs shrink-0" tone="muted" />
  ) : (
    <AgentStatusDot status={status} />
  );
  const word = showLabel ? (
    <Text
      size="caption"
      weight={status === "done" ? "regular" : "medium"}
      tone={waiting ? "feature" : STATUS_TONE[status]}
      truncate
    >
      {label}
    </Text>
  ) : null;
  const state = (
    <span className="inline-flex min-w-0 items-center gap-1">
      {mark}
      {word}
    </span>
  );
  const clock = <AgentClock startedAt={startedAt} endedAt={endedAt} live={status === "running"} />;
  if (layout !== "row") {
    const timed = startedAt !== undefined && (endedAt !== undefined || status === "running");
    const metrics = (
      <>
        {clock}
        {timed && strip.total ? " · " : null}
        <StepCount strip={strip} status={status} />
      </>
    );
    // The wrapper only carries the data hooks; its children are placed by the host's grid.
    return (
      <span className={styles.statusParts} data-subagent-state data-subagent-lifecycle={status}>
        {layout === "list" ? (
          <>
            <span className={styles.listMark}>{mark}</span>
            <span className={styles.listState}>{word}</span>
            <Text size="caption" tone="muted" className={`${styles.listMeta} tabular-nums`}>
              {metrics}
            </Text>
          </>
        ) : (
          <span className={styles.cardState}>
            {recovery ? <span className="relative z-2 min-w-0">{recovery}</span> : state}
            {waiting && answer ? (
              <span className="relative z-2 ms-auto">{answer}</span>
            ) : (
              <Text
                size="caption"
                tone="muted"
                truncate
                className="ms-auto tabular-nums"
                data-subagent-metrics
              >
                {metrics}
              </Text>
            )}
          </span>
        )}
      </span>
    );
  }
  return (
    <span
      className="flex min-w-0 flex-col gap-1 [grid-area:status]"
      data-subagent-state
      data-subagent-lifecycle={status}
    >
      <span className="flex min-w-0 items-center justify-between gap-1">
        {state}
        <Text size="caption" tone="muted" className="shrink-0">
          {clock}
        </Text>
      </span>
      <span className="flex min-w-0 items-center gap-1">
        <StepStrip cells={strip.cells} className="flex-1" />
        {strip.total ? (
          <Text size="caption" tone="muted" className="inline-flex flex-none gap-1 tabular-nums">
            {strip.total}
            {strip.failed && status !== "failed" ? (
              <Text size="inherit" tone="danger" weight="medium">
                ×{strip.failed}
              </Text>
            ) : null}
          </Text>
        ) : null}
      </span>
    </span>
  );
}
