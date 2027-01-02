import { useContext, useState, type ReactNode } from "react";
import { useLocale, useT } from "../../../shared/i18n";
import { Disclosure } from "../../../shared/ui/Disclosure";
import { Check, CircleHelp } from "../../../shared/ui/icons";
import { Text } from "../../../shared/ui/Text";
import { blockLifecycle } from "../model/activityDock";
import { delegatedChildIdOf } from "../model/delegatedBlockId";
import { sessionNeedsInput, type Block } from "../model/session";
import { selectSessionById, useSessionsSelector } from "../model/sessionsStore";
import { useRunHarnesses } from "../model/reactiveReads";
import { RunHarness } from "./SubagentAnatomy";
import { SubagentAvatarStack } from "./SubagentAvatarStack";
import { needsApproval, subagentName } from "../model/transcriptActivity";
import { AgentStatusDot } from "./AgentStatusDot";
import { subagentGroupSummary } from "./subagentGroupLayout";
import { useTranscriptRevealTarget } from "./transcriptVirtualization";
import { useRetainedDisclosure } from "./useRetainedDisclosure";
import { useStopRequests } from "./useStopRequests";
import styles from "./SubagentRow.module.css";

/**
 * Two or more delegated runs start expanded under one summary line;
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
  const turnHarness = useContext(RunHarness);
  const harnesses = useRunHarnesses(runs);
  const members = useSessionsSelector(
    (sessions) =>
      runs.map((block) => {
        const id = delegatedChildIdOf(block.id);
        const child = selectSessionById(sessions, id);
        return child
          ? {
              harness: child.runningModelTarget?.harness ?? child.harness,
              model: child.runningModelTarget?.model || child.model,
              waiting: sessionNeedsInput(child),
            }
          : undefined;
      }),
    (a, b) =>
      a.length === b.length &&
      a.every((member, i) => {
        const other = b[i];
        if (!member || !other) return member === other;
        return (
          member.harness === other.harness &&
          member.model === other.model &&
          member.waiting === other.waiting
        );
      }),
  );
  const [expanded, setExpanded] = useRetainedDisclosure<boolean>(`subagents:${runs[0]?.id}`, true);
  // Find and jumps open the group; once the reveal settles it stays open under its own line.
  const reveal = useTranscriptRevealTarget();
  const revealed = !!reveal && runs.some((block) => block.id === reveal);
  const [wasRevealed, setWasRevealed] = useState(revealed);
  if (wasRevealed !== revealed) {
    setWasRevealed(revealed);
    if (!revealed && !expanded) setExpanded(true);
  }
  const open = revealed || expanded;

  const agents = runs.map((block, index) => {
    const childId = delegatedChildIdOf(block.id);
    return {
      id: block.id,
      blockId: block.id,
      harness: members[index]?.harness ?? harnesses[index] ?? (childId ? undefined : turnHarness),
      model: members[index]?.model ?? block.agentRun?.model,
      status: blockLifecycle(block, live),
      needsInput: needsApproval(block) || !!members[index]?.waiting,
      stopFailed: !!childId && stops.failed.has(childId),
    };
  });
  const summary = subagentGroupSummary(agents);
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
  if (summary.failed !== summary.total)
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
            setExpanded(next);
          }}
          summary={
            <>
              {/* Open rows carry their own working mark; the line does not repeat it. */}
              {summary.state === "running" && open ? null : (
                <span className="flex w-4 shrink-0 justify-center">
                  {summary.state === "needsInput" ? (
                    <CircleHelp className="icon-xs" tone="feature" strokeWidth={2} />
                  ) : summary.state === "done" ? (
                    <Check className="icon-xs" tone="muted" strokeWidth={2} />
                  ) : (
                    <AgentStatusDot status={summary.state} />
                  )}
                </span>
              )}
              <SubagentAvatarStack agents={agents} />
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
