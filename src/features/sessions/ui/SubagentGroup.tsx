import { useState, type ReactNode } from "react";
import { useLocale, useT } from "../../../shared/i18n";
import { Disclosure } from "../../../shared/ui/Disclosure";
import { Check, CircleHelp } from "../../../shared/ui/icons";
import { Text } from "../../../shared/ui/Text";
import { blockLifecycle } from "../model/activityDock";
import { delegatedChildIdOf } from "../model/delegatedBlockId";
import { sessionNeedsInput, type Block } from "../model/session";
import { useSessionsSelector } from "../model/sessionsStore";
import { needsApproval, subagentName } from "../model/transcriptActivity";
import { AgentStatusDot } from "./AgentStatusDot";
import { subagentGroupSummary } from "./subagentGroupLayout";
import { useTranscriptRevealTarget } from "./transcriptVirtualization";
import { useRetainedDisclosure } from "./useRetainedDisclosure";
import { useStopRequests } from "./useStopRequests";
import styles from "./SubagentRow.module.css";

/**
 * Two or more delegated runs behind one summary line. The line opens the full rows or cards;
 * while closed, only runs that need the reader (input, a failure, a failed stop) stay under it.
 * A lone run has no line. Stop requests are owned here so a failed one survives the toggle.
 */
export function SubagentGroup({
  runs,
  live,
  children,
}: {
  runs: readonly Block[];
  live: boolean;
  children: (visible: readonly Block[], stops: ReturnType<typeof useStopRequests>) => ReactNode;
}) {
  const t = useT();
  useLocale();
  const stops = useStopRequests();
  const waiting = useSessionsSelector((sessions) => {
    const ids = runs.map((block) => delegatedChildIdOf(block.id));
    return sessions
      .filter((session) => ids.includes(session.id) && sessionNeedsInput(session))
      .map((session) => session.id)
      .join("\n");
  });
  const [override, setOverride] = useRetainedDisclosure<boolean | null>(
    `subagents:${runs[0]?.id}`,
    null,
  );
  // Find and jumps open the group; once the reveal settles it stays open under its own line.
  const reveal = useTranscriptRevealTarget();
  const revealed = !!reveal && runs.some((block) => block.id === reveal);
  const [wasRevealed, setWasRevealed] = useState(revealed);
  if (wasRevealed !== revealed) {
    setWasRevealed(revealed);
    if (!revealed && override !== true) setOverride(true);
  }
  const open = revealed || override === true;

  const waitingIds = waiting.split("\n");
  const summary = subagentGroupSummary(
    runs.map((block) => {
      const childId = delegatedChildIdOf(block.id);
      return {
        id: block.id,
        status: blockLifecycle(block, live),
        needsInput: needsApproval(block) || (!!childId && waitingIds.includes(childId)),
        stopFailed: !!childId && stops.failed.has(childId),
      };
    }),
  );
  // A row that surfaced on its own never leaves under the reader; closing the group resets it.
  const [surfaced, setSurfaced] = useState<readonly string[]>(summary.attention);
  const arrived = summary.attention.filter((id) => !surfaced.includes(id));
  if (arrived.length) setSurfaced([...surfaced, ...arrived]);

  const grouped = runs.length > 1;
  const visible = !grouped || open ? runs : runs.filter((block) => surfaced.includes(block.id));
  const body = visible.length ? children(visible, stops) : null;
  const focus = runs.find((block) => block.id === summary.focus);
  // Name a hidden run, but don't repeat the title on the row immediately below the line.
  const label =
    focus && !visible.includes(focus)
      ? subagentName(focus)
      : t("{p0} subagents", { p0: summary.total });
  const counts: string[] = [];
  if (summary.needsInput)
    counts.push(
      summary.needsInput > 1 ? `${t("Needs input")} ${summary.needsInput}` : t("Needs input"),
    );
  if (summary.failed) counts.push(t("{p0} failed", { p0: summary.failed }));
  if (summary.interrupted) counts.push(t("{p0} interrupted", { p0: summary.interrupted }));
  if (summary.stopped) counts.push(t("{p0} stopped", { p0: summary.stopped }));
  counts.push(t("{p0}/{p1} done", { p0: summary.done, p1: summary.total }));

  return (
    <>
      {grouped ? (
        <Disclosure
          variant="step"
          chevron="end"
          open={open}
          data-subagent-summary={summary.state}
          className={styles.summary}
          onOpenChange={(next) => {
            if (!next) setSurfaced(summary.attention);
            setOverride(next);
          }}
          summary={
            <>
              <span className="flex w-4 shrink-0 justify-center">
                {summary.state === "needsInput" ? (
                  <CircleHelp className="icon-xs" tone="feature" strokeWidth={2} />
                ) : summary.state === "done" ? (
                  <Check className="icon-xs" tone="muted" strokeWidth={2} />
                ) : summary.state === "running" && open ? null : (
                  // Open rows carry their own working mark; the line does not repeat it.
                  <AgentStatusDot status={summary.state} />
                )}
              </span>
              <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2">
                <Text
                  as="span"
                  size="body"
                  weight="medium"
                  tone="secondary"
                  truncate
                  className="min-w-0 max-w-full"
                  data-subagent-summary-task
                >
                  {label}
                </Text>
                <Text as="span" size="caption" tone="muted" className="min-w-0 tabular-nums">
                  {counts.map((count, index) => (
                    <span key={count} className="inline-block max-w-full">
                      {count}
                      {index < counts.length - 1 ? " ·\u00a0" : null}
                    </span>
                  ))}
                </Text>
              </span>
            </>
          }
        >
          {/* The line hangs into the gutter; its body returns to the prose edge. */}
          {open ? <div className={styles.summaryBody}>{body}</div> : null}
        </Disclosure>
      ) : null}
      {grouped && open ? null : body}
    </>
  );
}
