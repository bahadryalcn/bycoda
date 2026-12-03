import { useT } from "../../../shared/i18n";
import { AgentMessage } from "../../../shared/ui/icons";
import { Tooltip } from "../../../shared/ui/Tooltip";
import { useSessionTitle } from "../hooks/useSessionTitle";
import { SessionLinkChip } from "./SessionLinkChip";

type Props = {
  /** The session that started this one; absent for a session the user started. */
  startedBy?: string;
  /** The project of the started session, to find the starter's name. */
  cwd?: string;
};

function useStartedByLabel(startedBy: string, cwd?: string): string {
  const t = useT();
  const title = useSessionTitle(startedBy, cwd);
  return title ? t("Started by {p0}", { p0: title }) : t("Started by another session");
}

function RowMark({ startedBy, cwd }: Props & { startedBy: string }) {
  const label = useStartedByLabel(startedBy, cwd);
  return (
    // ui-drift-ignore: tooltip-repeats-label -- icon-only mark: the tooltip is its only visible text
    <Tooltip label={label} asChild>
      <span role="img" aria-label={label} className="inline-flex shrink-0 items-center">
        <AgentMessage className="icon-xs" tone="secondary" strokeWidth={1.75} />
      </span>
    </Tooltip>
  );
}

/** Row mark for a session another session started. */
export function StartedSessionMark({ startedBy, cwd }: Props) {
  return startedBy ? <RowMark startedBy={startedBy} cwd={cwd} /> : null;
}

function Chip({ startedBy, cwd, sessionId }: Props & { startedBy: string; sessionId: string }) {
  const label = useStartedByLabel(startedBy, cwd);
  return (
    // A bounded box: a long starter name ends in an ellipsis instead of pushing the actions out.
    <span data-no-drag className="inline-flex min-w-0 max-w-56">
      <SessionLinkChip
        targetId={startedBy}
        sessionId={sessionId}
        label={label}
        icon={<AgentMessage className="icon-xs shrink-0" aria-hidden />}
      />
    </span>
  );
}

/** Header chip of a started session; selecting it opens the starter. */
export function StartedByChip({ startedBy, cwd, sessionId }: Props & { sessionId: string }) {
  return startedBy ? <Chip startedBy={startedBy} cwd={cwd} sessionId={sessionId} /> : null;
}
