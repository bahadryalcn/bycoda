import { createContext, useContext, type ComponentProps, type ReactNode } from "react";
import { useT } from "../../../shared/i18n";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { AgentMarkdown } from "./AgentMarkdown";
import { Badge } from "../../../shared/ui/Badge";
import { Button } from "../../../shared/ui/Button";
import { Disclosure } from "../../../shared/ui/Disclosure";
import { OverflowTooltip, Tooltip } from "../../../shared/ui/Tooltip";
import { HarnessIcon } from "../../../shared/ui/identity/HarnessIcon";
import { Check, ChevronRight } from "../../../shared/ui/icons";
import { Text } from "../../../shared/ui/Text";
import { WorkingIndicator } from "../../../shared/ui/WorkingIndicator";
import { advisorPhase, type DockAgentStatus } from "../model/activityDock";
import { modelMaker, modelNameBesideIcon } from "../model/modelDisplayName";
import { useAdvisorModelName } from "../model/reactiveReads";
import type { Block, HarnessId } from "../model/session";
import { requestViewSubagent } from "./subagentFocus";
import { AdvisorBadge } from "./SubagentRowContent";

/** The advisor mark and its outcome: shared by the advisor rows and the advisor panel. */
export function AdvisorStatus({
  status,
  needsInput = false,
  note,
  showBadge = true,
}: {
  status: DockAgentStatus;
  needsInput?: boolean;
  /** A short caption after the state, such as a failure reason. */
  note?: string;
  /** Hide the "Advisor" pill when the row label itself is already "Advisor". */
  showBadge?: boolean;
}) {
  const t = useT();
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5" data-advisor-status={status}>
      {showBadge ? <AdvisorBadge /> : null}
      {needsInput && status === "running" ? (
        <Badge size="xs" appearance="subtle" tone="warning">
          {t("Needs input")}
        </Badge>
      ) : status === "done" ? (
        <Check className="icon-xs shrink-0" tone="success" aria-label={t("Done")} />
      ) : status === "failed" ? (
        <Badge size="xs" appearance="subtle" tone="danger">
          {t("Failed")}
        </Badge>
      ) : status === "unanswered" ? (
        <Tooltip label={t("Claude continued without the advisor's answer")}>
          <Badge size="xs" appearance="subtle" tone="neutral">
            {t("Skipped")}
          </Badge>
        </Tooltip>
      ) : status === "interrupted" || status === "stopped" ? (
        <Badge size="xs" appearance="subtle" tone="warning">
          {status === "stopped" ? t("Stopped by you") : t("Interrupted")}
        </Badge>
      ) : null}
      {note ? (
        <OverflowTooltip label={note}>
          <Text size="caption" tone="muted" truncate className="min-w-0">
            {note}
          </Text>
        </OverflowTooltip>
      ) : null}
    </span>
  );
}

/**
 * One advisor consultation as a transcript step, the same for Claude's built-in advisor and an
 * advisor on another provider: who was consulted, the state, and, when there is something to
 * read, the whole row opens it in the session's side panel. `actions` (Stop) sit beside the row
 * and never open it.
 */
export function AdvisorLine({
  harness,
  model,
  status,
  needsInput,
  note,
  embedded,
  onOpen,
  inlineBody,
  actions,
  footer,
}: {
  harness?: HarnessId;
  model?: string;
  status: DockAgentStatus;
  needsInput?: boolean;
  /** A caption after the state: the question asked, or advice the provider kept back. */
  note?: string;
  /** Inside the reply surface, which owns the gutter. */
  embedded: boolean;
  /** Present when there is advice or a run to open in the side panel. */
  onOpen?: () => void;
  /** Where no side panel listens, the advice opens under the row instead. */
  inlineBody?: ReactNode;
  actions?: ReactNode;
  /** A line under the row, such as Retry or a failed Stop. */
  footer?: ReactNode;
}) {
  const t = useT();
  const running = status === "running";
  const logo = modelMaker(model) ?? harness;
  // Only an answered consultation says "Consulted"; a failed or cut-off one names the model (the
  // Advisor badge sits right beside it, so repeating "Advisor:" would duplicate the word).
  const label = running
    ? model
      ? t("Consulting {p0}…", { p0: model })
      : t("Consulting the advisor…")
    : status === "done"
      ? model
        ? t("Consulted {p0}", { p0: model })
        : t("Consulted the advisor")
      : (model ?? t("Advisor"));
  const showBadge = Boolean(model || running || status === "done");
  const stateWord =
    needsInput && running
      ? t("Needs input")
      : {
          running: t("Running"),
          done: t("Done"),
          failed: t("Failed"),
          stopped: t("Stopped by you"),
          interrupted: t("Interrupted"),
          unanswered: t("Skipped"),
        }[status];
  const description = [stateWord, note].filter(Boolean).join(", ");
  const openLabel =
    status === "failed"
      ? `${t("Details")} · ${model ?? t("Advisor")}`
      : t("Show advice from {p0}", { p0: model ?? t("Advisor") });
  const summary = (
    <span className="flex min-w-0 flex-1 items-center gap-1.5">
      {logo ? <HarnessIcon harness={logo} /> : null}
      {running && !needsInput ? (
        <WorkingIndicator size="sm" text={{ size: "secondary" }}>
          {label}
        </WorkingIndicator>
      ) : (
        <Text size="secondary" tone="inherit" truncate className="min-w-0">
          {label}
        </Text>
      )}
      <AdvisorStatus status={status} needsInput={needsInput} note={note} showBadge={showBadge} />
    </span>
  );
  // The reply surface owns the gutter. The row pulls out by its own padding so its icon sits on
  // the prose edge, like the activity steps around it.
  return (
    <div
      data-advisor-row
      data-advisor-state={status}
      className={`flex min-w-0 flex-col py-0.5 ${embedded ? "-mx-(--ui-space-2)" : "px-2"}`}
    >
      <div className="flex min-w-0 items-center gap-1">
        {onOpen ? (
          <Button
            variant="item"
            type="button"
            controlMinHeight="compact"
            padding={{ inline: "md" }}
            fullWidth
            motion="none"
            className="min-w-0 flex-1 text-start"
            aria-label={openLabel}
            aria-description={description}
            endIcon={<ChevronRight className="icon-xs shrink-0" strokeWidth={1.5} aria-hidden />}
            onClick={onOpen}
            data-advisor-open
          >
            {summary}
          </Button>
        ) : inlineBody ? (
          <Disclosure
            variant="step"
            chevron="end"
            live={running}
            summary={summary}
            summaryLabel={openLabel}
            aria-description={description}
            className="min-w-0 flex-1"
          >
            {inlineBody}
          </Disclosure>
        ) : (
          <Disclosure
            variant="step"
            collapsible={false}
            live={running}
            summary={summary}
            className="min-w-0 flex-1"
          />
        )}
        {actions}
      </div>
      {footer ? <div className="flex min-w-0 flex-col items-start gap-1 ps-2">{footer}</div> : null}
    </div>
  );
}

/**
 * The provider's own advisor (Claude Code's advisor tool) giving a second opinion inside the
 * main agent's turn. It is no separate session: once the advisor's text arrived, the row opens
 * it in the session's side panel; an encrypted or missing answer leaves a row with nothing to open.
 */
export function AdvisorRow({
  block,
  modelSettings,
  embedded = false,
  sessionBusy = true,
  cwd,
  onOpenFile,
}: {
  block: Block;
  modelSettings?: Record<string, string>;
  embedded?: boolean;
  /** False once the session is idle: a call still marked pending then never got its answer. */
  sessionBusy?: boolean;
  cwd?: string;
  onOpenFile?: ComponentProps<typeof AgentMarkdown>["onOpenFile"];
}) {
  const t = useT();
  const panel = useContext(AdvisorPanelHost);
  const advisorModel = useAdvisorModelName(modelSettings);
  const model = advisorModel ? modelNameBesideIcon(advisorModel) : undefined;
  const status = advisorPhase(block, sessionBusy);
  const detail = block.tool?.detail?.trim() ?? "";
  const failure = status === "failed" ? advisorFailureText(detail, t) : undefined;
  return (
    <AdvisorLine
      harness="claude"
      model={model}
      status={status}
      note={failure}
      embedded={embedded}
      onOpen={detail && panel ? () => requestViewSubagent(block.id) : undefined}
      inlineBody={
        detail && !panel ? (
          <Text
            {...surfaceAttributes(
              { frame: "pane", edge: "inline-start" },
              "ms-2 min-w-0 ps-4 text-(--transcript-ink-body)",
            )}
            as="div"
            size="secondary"
            tone="inherit"
          >
            <AgentMarkdown text={detail} revealOnMount={false} cwd={cwd} onOpenFile={onOpenFile} />
          </Text>
        ) : undefined
      }
    />
  );
}

function advisorFailureText(code: string, t: ReturnType<typeof useT>): string | undefined {
  switch (code) {
    case "model_not_found":
      return t("The advisor model is unavailable.");
    case "too_many_requests":
      return t("The advisor reached its rate limit.");
    case "overloaded":
      return t("The advisor provider is busy.");
    case "max_uses_exceeded":
      return t("This turn reached its advisor call limit.");
    case "prompt_too_long":
      return t("The conversation is too long for the advisor.");
    case "execution_time_exceeded":
      return t("The advisor timed out.");
    case "unavailable":
      return t("The advisor is temporarily unavailable.");
    default:
      return undefined;
  }
}

/**
 * True inside a session pane whose side panel answers an advisor row's open request. Other
 * transcripts (an agent tab, a side question) have no panel, so the advice opens under the row.
 */
export const AdvisorPanelHost = createContext(false);
