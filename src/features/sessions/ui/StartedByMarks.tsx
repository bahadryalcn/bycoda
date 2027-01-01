import { useT } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { AgentMessage } from "../../../shared/ui/icons";
import { Tooltip } from "../../../shared/ui/Tooltip";
import { useSenderSession } from "../hooks/useSenderSession";
import { useSessionTitle } from "../hooks/useSessionTitle";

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
        <AgentMessage className="icon-xs" tone="secondary" strokeWidth={1.5} />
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
  const t = useT();
  const starter = useSenderSession(startedBy, sessionId);
  if (!starter.open) return <RowMark startedBy={startedBy} cwd={cwd} />;
  return (
    <Button
      data-no-drag
      variant="ghost"
      size="sm"
      iconOnly
      label={label}
      disabled={starter.missing}
      disabledReason={starter.missing ? t("This session is no longer available.") : undefined}
      onClick={starter.open}
    >
      <AgentMessage className="icon-sm" strokeWidth={1.5} aria-hidden />
    </Button>
  );
}

/** Header mark of a started session: the first message names the starter, this keeps it in reach. */
export function StartedByChip({ startedBy, cwd, sessionId }: Props & { sessionId: string }) {
  return startedBy ? <Chip startedBy={startedBy} cwd={cwd} sessionId={sessionId} /> : null;
}
