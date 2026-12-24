import { useContext } from "react";
import { useT } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { Disclosure } from "../../../shared/ui/Disclosure";
import { AgentMessage } from "../../../shared/ui/icons";
import { Text } from "../../../shared/ui/Text";
import { OverflowTooltip } from "../../../shared/ui/Tooltip";
import { WorkingIndicator } from "../../../shared/ui/WorkingIndicator";
import { useSenderSession } from "../hooks/useSenderSession";
import { useSessionTitle } from "../hooks/useSessionTitle";
import type { Block } from "../model/session";
import { selectSessionById, useSessionsSelector } from "../model/sessionsStore";
import type { SessionWriteCall } from "../model/sessionWriteCall";
import { hasToolInspection, ToolInspectionPanel } from "./ToolInspectionPanel";
import { TranscriptSessionId } from "./TranscriptSessionId";
import { useRetainedDisclosure } from "./useRetainedDisclosure";

type SentCall = Extract<SessionWriteCall, { phase: "sent" }>;

/** The target of a sent call: its name opens it, followed by what happened to the message. */
function SentLine({ call }: { call: SentCall }) {
  const t = useT();
  const sessionId = useContext(TranscriptSessionId);
  const cwd = useSessionsSelector((sessions) => selectSessionById(sessions, sessionId)?.cwd);
  const title = useSessionTitle(call.sessionId, cwd);
  const target = useSenderSession(call.sessionId, sessionId);
  const label = title ? t("Sent to {p0}", { p0: title }) : t("Sent to another session");
  const delivery =
    call.delivery === "steered"
      ? t("joined its running turn")
      : call.delivery === "queued"
        ? t("queued")
        : t("started a new chat");
  return (
    <>
      {target.open ? (
        <Button
          variant="link"
          motion="none"
          className="min-w-0 max-w-full"
          tooltip={label}
          tooltipWhen="overflow"
          disabled={target.missing}
          disabledReason={target.missing ? t("This session is no longer available.") : undefined}
          onClick={(event) => {
            // The rest of the row stays the disclosure's toggle.
            event.stopPropagation();
            target.open?.();
          }}
        >
          <Text size="inherit" tone="inherit" truncate className="min-w-0">
            {label}
          </Text>
        </Button>
      ) : (
        <OverflowTooltip label={label}>
          <Text size="body" tone="inherit" truncate className="min-w-0">
            {label}
          </Text>
        </OverflowTooltip>
      )}
      <Text size="caption" tone="muted" className="shrink-0">
        {delivery}
      </Text>
    </>
  );
}

/** A `sessions.message` or `sessions.start` call, read as what happened. */
export function SessionWriteCallRow({
  block,
  call,
  live = false,
  bare = false,
}: {
  block: Block;
  call: SessionWriteCall;
  live?: boolean;
  /** Inset like the other rows of a phase rail. */
  bare?: boolean;
}) {
  const t = useT();
  const [open, setOpen] = useRetainedDisclosure<boolean>(`SessionWriteCallRow:${block.id}`, false);
  const working = call.action === "start" ? t("Starting a chat…") : t("Sending a message…");
  const summary = (
    <span className="flex min-w-0 flex-1 items-center gap-1.5 font-sans">
      <AgentMessage className="icon-sm shrink-0" tone="secondary" strokeWidth={1.5} aria-hidden />
      {call.phase === "sent" ? (
        <SentLine call={call} />
      ) : live ? (
        <WorkingIndicator className="min-w-0 flex-1" text={{ size: "body" }} truncate glyph={false}>
          {working}
        </WorkingIndicator>
      ) : (
        <Text size="body" tone="secondary" truncate className="min-w-0">
          {working}
        </Text>
      )}
    </span>
  );
  const name = call.action === "start" ? "sessions.start" : "sessions.message";
  return (
    <div data-session-write-call={call.phase} className="transcript-tool-row min-w-0">
      {call.phase === "sent" && hasToolInspection(block) ? (
        <Disclosure
          variant="step"
          chevron="end"
          open={open}
          onOpenChange={setOpen}
          summaryLabel={
            open ? t("Hide output for {p2}", { p2: name }) : t("Show output for {p2}", { p2: name })
          }
          summary={summary}
        >
          {open ? (
            <div className={`min-w-0 pt-1 pb-2 pe-2 ${bare ? "ps-2" : "transcript-step-body"}`}>
              <ToolInspectionPanel block={block} />
            </div>
          ) : null}
        </Disclosure>
      ) : (
        <Disclosure variant="step" collapsible={false} summary={summary} />
      )}
    </div>
  );
}
