import { useContext } from "react";
import { useT } from "../../../shared/i18n";
import { useRunningDelegatedSubagents } from "../model/reactiveReads";
import { DelegatedRunOwner } from "./SubagentCards";
import { TurnActivityLine } from "./TurnActivityLine";

/**
 * The live end of a turn whose main agent yielded while its subagents still work. Their cards
 * stay where the runs started, often far above the answer, so without this line the end of the
 * transcript reads as finished. It goes away when the last run ends.
 */
export function RunningSubagentsLine({ native = 0 }: { native?: number }) {
  const t = useT();
  const sessionId = useContext(DelegatedRunOwner);
  const delegated = useRunningDelegatedSubagents(sessionId);
  const count = native + (delegated?.count ?? 0);
  if (!count) return null;
  return (
    <TurnActivityLine
      phase="waiting"
      label={t("Waiting for subagents: {p0}", { p0: count })}
      afterSilence={false}
      activityKey={undefined}
      // Native runs report no start of their own; the dock shows the turn clock then.
      origin={delegated?.since}
      ownsClock={delegated?.since !== undefined}
      // Claims the clock, so the dock does not tick the same number beside it.
      sessionId={sessionId}
    />
  );
}
