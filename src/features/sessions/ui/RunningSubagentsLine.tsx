import { useContext, type ReactNode } from "react";
import { useT } from "../../../shared/i18n";
import { Disclosure } from "../../../shared/ui/Disclosure";
import { delegationParentOf } from "../model/delegatedAgents";
import { delegatedCardBlock } from "../model/delegatedCards";
import { useRunningDelegatedSubagents, useRunningNativeSubagents } from "../model/reactiveReads";
import type { Block } from "../model/session";
import { delegatedWait } from "../model/sessionWaitRules";
import { DelegatedRunOwner, SubagentRuns } from "./SubagentCards";
import { TurnActivityLine } from "./TurnActivityLine";
import { useRetainedDisclosure } from "./useRetainedDisclosure";
import styles from "./SubagentRow.module.css";

/**
 * The live end of a turn whose main agent yielded while its subagents still work. Their cards
 * stay where the runs started, often far above the answer, so without this line the end of the
 * transcript reads as finished. It opens to the same cards or rows for the runs it waits for, and
 * goes away when the last run ends.
 */
export function RunningSubagentsLine({
  native = 0,
  turn,
}: {
  native?: number;
  /** The turn this line ends; runs it already shows are not opened a second time. */
  turn: readonly Block[];
}) {
  const t = useT();
  const sessionId = useContext(DelegatedRunOwner);
  const delegated = useRunningDelegatedSubagents(sessionId);
  const nativeRuns = useRunningNativeSubagents(sessionId, native > 0);
  const count = native + delegated.length;
  if (!count) return null;
  const since = delegatedWait(
    delegated.map((child) => ({ running: true, startedAt: delegationParentOf(child)?.startedAt })),
  )?.since;
  const line = (
    <TurnActivityLine
      phase="waiting"
      label={t("Waiting for subagents: {p0}", { p0: count })}
      afterSilence={false}
      activityKey={undefined}
      // Native runs report no start of their own; the dock shows the turn clock then.
      origin={since}
      ownsClock={since !== undefined}
      // Claims the clock, so the dock does not tick the same number beside it.
      sessionId={sessionId}
    />
  );
  const runs = [...nativeRuns, ...delegated.map(delegatedCardBlock)];
  // A provider can report a subagent before its row exists: nothing to open yet.
  if (!runs.length) return line;
  return (
    <WaitedRuns
      line={line}
      runs={runs}
      turnId={turn[0]?.id}
      shownInTurn={runs.every((run) => turn.some((block) => block.id === run.id))}
    />
  );
}

/** Mounted with the first run, so its open state is decided once and no later run moves it. */
function WaitedRuns({
  line,
  runs,
  turnId,
  shownInTurn,
}: {
  line: ReactNode;
  runs: readonly Block[];
  turnId: string | undefined;
  shownInTurn: boolean;
}) {
  const [open, setOpen] = useRetainedDisclosure<boolean>(`waiting:${turnId}`, !shownInTurn);
  return (
    <Disclosure
      variant="step"
      chevron="end"
      open={open}
      onOpenChange={setOpen}
      data-running-subagents
      className={styles.summary}
      summary={line}
    >
      {open ? (
        <div className={styles.summaryBody}>
          <SubagentRuns runs={runs} live />
        </div>
      ) : null}
    </Disclosure>
  );
}
