import { Tooltip } from "../../../shared/ui/Tooltip";
import { Text, textAttributes } from "../../../shared/ui/Text";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { Button } from "../../../shared/ui/Button";
import { AiIdea } from "../../../shared/ui/icons";
import { InfoTooltip } from "../../../shared/ui/InfoPopover";
import { DescriptionItem, DescriptionList } from "../../../shared/ui/DescriptionList";
import { useFormat, useT } from "../../../shared/i18n";
import { useId, useRef, useState } from "react";
import { contextRatio, formatTokens, type ContextUsage } from "../model/contextUsage";
import { formatApiTime, formatCostWith, type SessionUsage } from "../model/sessionUsage";
import { Meter, meterTone } from "../../../shared/ui/Meter";
import { Popover } from "../../../shared/ui/Popover";
import { useHoverCard } from "../../../shared/ui/HoverCard";
import type { Block, HarnessId } from "../model/session";
import { completedResponseSpeed, responseSpeedFill } from "../model/responseSpeed";
import { isHiddenTool, isSubagentBlock, subagentName } from "../model/transcriptActivity";
import {
  buildSessionAssistDraft,
  DecisionAssistModal,
  useDecisionAssist,
  useDecisionAssistAvailable,
} from "../../decision-assist/public/decisionAssist";
import "./chat-controls.css";

const NO_BLOCKS: readonly Block[] = [];

/** Ratios at which the meter turns amber, then red, as the context window fills. */
const WARNING_PERCENT = 75;
const DANGER_PERCENT = 90;

/** Text tone matching the meter's own: neutral, amber, red. */
function ringTone(ratio: number): "danger" | "warning" | "neutral" {
  const tone = meterTone(ratio * 100, { warning: WARNING_PERCENT, danger: DANGER_PERCENT });
  if (tone === "danger") return "danger";
  if (tone === "warning") return "warning";
  return "neutral";
}

/**
 * Context ring; completed response metrics live in its panel. At rest it is a bare small
 * ring. A turn in progress adds the pulsing speed bolt, and a window past the warning ratio
 * adds its percentage in the meter's tone.
 *
 * Keep the ring available while usage or capacity is unknown. The panel shows
 * whichever readings the harness has reported.
 */
export function ContextMeter({
  usage,
  sessionUsage,
  contextBlocks = NO_BLOCKS,
  onCompact,
  compactDisabled = false,
  working = false,
  empty = false,
  sessionAssist,
}: {
  usage?: ContextUsage;
  sessionUsage?: SessionUsage;
  contextBlocks?: readonly Block[];
  onCompact?: () => void;
  compactDisabled?: boolean;
  working?: boolean;
  /** The conversation is confirmed to have no messages or prior usage. */
  empty?: boolean;
  /** Optional session state for user-initiated new-vs-existing session suggestions. */
  sessionAssist?: {
    sessionId?: string;
    cwd?: string;
    sessionTitle?: string;
    harness: HarnessId;
    model: string;
    draftText?: string;
    getDraftText?: () => string;
    onNewSession?: () => void;
    onContinueExisting?: () => void;
  };
}) {
  const t = useT();
  const format = useFormat();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const assistAvailable = useDecisionAssistAvailable({ cwd: sessionAssist?.cwd });
  const showSessionAssist =
    assistAvailable && Boolean(sessionAssist?.onNewSession && contextBlocks.length > 0);
  // Keep the assist modal controller at the meter root so opening it from the transient hover card
  // does not unmount the dialog when hover closes.
  const assist = useDecisionAssist({
    cwd: sessionAssist?.cwd,
    scopeKey: sessionAssist?.sessionId ?? sessionAssist?.cwd,
    onApply: (choiceId) => {
      closeActions();
      if (choiceId === "start_new") {
        sessionAssist?.onNewSession?.();
      } else if (choiceId === "compact_first") {
        if (onCompact && !compactDisabled) onCompact();
      } else if (choiceId === "continue_existing") {
        sessionAssist?.onContinueExisting?.();
      }
    },
  });
  // Hover and keyboard focus preview the panel; a click pins it (the Popover below).
  const hover = useHoverCard({
    side: "top",
    align: "end",
    width: 280,
    solid: true,
    disabled: open,
    className: "tabular-nums",
    "aria-label": t("Context usage"),
  });
  function closeActions() {
    hover.close();
    setOpen(false);
  }
  const ratio = contextRatio(usage);
  // Scans the whole transcript: only redo it when the blocks change, not per keystroke.
  const speed = completedResponseSpeed(contextBlocks);
  const tps = speed
    ? `${format.formatNumber(speed.tps, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} TPS`
    : null;
  // The panel reads the subagents when it shows; here only an empty conversation asks.
  if (empty && !usage && !sessionUsage && !speed && subagentReadings(contextBlocks).size === 0) {
    return (
      <Tooltip label={`0%, ${t("No context used yet")}`} asChild>
        <Text
          tone="disabled"
          leading="inherit"

          className="context-meter-summary context-meter-empty"
        >
          <ContextSignal ratio={0} label={`0%, ${t("No context used yet")}`} />
        </Text>
      </Tooltip>
    );
  }

  const detail = usage
    ? `${formatTokens(usage.used)}${ratio !== null ? ` / ${formatTokens(usage.window!)}` : ""} ${t("tokens")}`
    : t("Unavailable");
  const label = [
    detail,
    ...(sessionUsage ? [`${t("Cost")}: ${formatCostWith(sessionUsage.costUsd, format)}`] : []),
    ...(sessionUsage && sessionUsage.apiMs > 0
      ? [`${t("API time")}: ${formatApiTime(sessionUsage.apiMs, format)}`]
      : []),
  ].join(". ");
  const panelOpen = hover.open || open;
  const percent = ratio === null ? t("Unknown") : `${Math.round(ratio * 100)}%`;
  const signal = <ContextSignal ratio={ratio} working={working} tps={speed?.tps} />;

  // Built only while a panel shows: the meter re-renders with the composer.
  const renderPanel = () => {
    const agents = subagentReadings(contextBlocks);
    return (
      <Text as="div" tone="neutral" leading="normal">
        <div className="context-meter-overview">
          <Text as="div" size="inherit" tone="inherit" weight="medium">
            {t("Context usage")}
          </Text>
          <Text
            as="strong"
            size={ratio === null ? "secondary" : "heading"}
            leading="none"
            weight="medium"
            tone={ratio === null ? "secondary" : ringTone(ratio)}
            className="context-meter-percent"
          >
            {percent}
          </Text>
          <Text as="div" size="caption" tone="secondary">
            {detail}
          </Text>
        </div>
        {ratio !== null ? (
          <Meter
            label={t("Context usage")}
            value={Math.round(ratio * 100)}
            warning={WARNING_PERCENT}
            danger={DANGER_PERCENT}
            valueText={detail}
            size="md"
            className="context-meter-capacity"
          />
        ) : null}
        <div {...surfaceAttributes({ frame: "pane", edge: "block-start" }, "context-meter-stats")}>
          <DescriptionList size="sm" className="context-meter-metrics">
            <DescriptionItem term={t("Response speed")}>
              {tps ?? t("Unavailable")}
              {tps ? (
                <InfoTooltip className="ms-1 align-middle">
                  {t("Average speed includes tools and waiting.")}
                </InfoTooltip>
              ) : null}
            </DescriptionItem>
            {sessionUsage ? (
              <DescriptionItem term={t("Cost")}>
                {formatCostWith(sessionUsage.costUsd, format)}
              </DescriptionItem>
            ) : null}
            {sessionUsage && sessionUsage.apiMs > 0 ? (
              <DescriptionItem term={t("API time")}>
                {formatApiTime(sessionUsage.apiMs, format)}
              </DescriptionItem>
            ) : null}
          </DescriptionList>
        </div>
        {agents.size > 0 ? (
          <section
            {...surfaceAttributes({ frame: "pane", edge: "block-start" }, "context-meter-agents")}
            aria-label={t("Subagents")}
          >
            <Text as="div" size="inherit" tone="inherit" weight="medium">
              {t("Subagents")}, {agents.size}
            </Text>
            {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- the capped subagent list must stay keyboard-scrollable */}
            <ul className="context-meter-agent-list" tabIndex={0} aria-label={t("Subagents")}>
              {[...agents].map(([id, agent]) => {
                const agentRatio = contextRatio(agent.usage);
                return (
                  <li key={id} className="context-meter-agent">
                    <span className="context-meter-agent-name">{agent.name}</span>
                    <Text size="inherit" tone="secondary" className="context-meter-agent-value">
                      {agentRatio !== null ? (
                        <Text size="inherit" tone={ringTone(agentRatio)}>
                          {Math.round(agentRatio * 100)}%
                        </Text>
                      ) : null}
                      <span>
                        {agent.usage === undefined
                          ? t("Unavailable")
                          : `${formatTokens(agent.usage.used)}${agentRatio !== null ? ` / ${formatTokens(agent.usage.window!)}` : ""} ${t("tokens")}`}
                      </span>
                    </Text>
                  </li>
                );
              })}
            </ul>
          </section>
        ) : null}
        {onCompact || showSessionAssist ? (
          <div
            {...surfaceAttributes(
              { frame: "pane", edge: "block-start" },
              "context-meter-actions flex flex-col gap-1.5",
            )}
          >
            {onCompact ? (
              <Button
                fullWidth
                size="sm"
                variant="secondary"
                type="button"
                disabled={compactDisabled}
                disabledReason={t("Wait for the current operation to finish")}
                onClick={() => {
                  closeActions();
                  onCompact();
                }}
              >
                {t("Compact now")}
              </Button>
            ) : null}
            {showSessionAssist && sessionAssist ? (
              <Button
                fullWidth
                size="sm"
                variant="ghost"
                type="button"
                startIcon={<AiIdea className="icon-xs" strokeWidth={1.5} />}
                data-decision-assist-trigger="session"
                onClick={() => {
                  closeActions();
                  assist.openPreview(
                    buildSessionAssistDraft({
                      sessionTitle: sessionAssist.sessionTitle,
                      harness: sessionAssist.harness,
                      model: sessionAssist.model,
                      blocks: contextBlocks,
                      draftText: sessionAssist.getDraftText?.() ?? sessionAssist.draftText,
                      contextUsage: usage,
                      canCompact: Boolean(onCompact && !compactDisabled),
                      labels: {
                        continueExisting: t("Continue in this session"),
                        startNew: t("Start new session"),
                        compactFirst: t("Compact now"),
                      },
                    }),
                  );
                }}
              >
                {t("New vs existing session")}
              </Button>
            ) : null}
          </div>
        ) : null}
      </Text>
    );
  };

  return (
    <div ref={root} className="context-meter relative shrink-0" {...hover.trigger}>
      <Button
        variant="ghost"
        size="sm"
        motion="none"
        // A filling window earns its number and tone; below that, and in a composer too
        // narrow for the number, the ring stands alone.
        {...(ratio !== null && ratio * 100 >= WARNING_PERCENT
          ? {
              startIcon: signal,
              tone: ringTone(ratio),
              children: <span className="@max-[24rem]/chat-composer:hidden">{percent}</span>,
            }
          : { iconOnly: true as const, label: t("Context usage"), children: signal })}
        className="context-meter-summary"
        type="button"
        // The hover/focus card already previews the full panel; a hint would cover it twice.
        title=""
        aria-label={`${t("Context usage")}: ${percent}. ${tps ? `${t("Response speed")}: ${tps}. ` : ""}${label}`}
        aria-haspopup="dialog"
        aria-expanded={panelOpen}
        selected={open}
        onClick={() => (open ? closeActions() : setOpen(true))}
      />
      {open ? (
        <Popover
          anchor={root}
          side="top"
          align="end"
          width={280}
          solid
          kind="dialog"
          aria-label={t("Context usage")}
          onDismiss={(reason) => {
            closeActions();
            if (reason === "escape") root.current?.querySelector("button")?.focus();
          }}
          variant="panel"
          className="tabular-nums"
        >
          {renderPanel()}
        </Popover>
      ) : (
        hover.card(renderPanel)
      )}
      <DecisionAssistModal
        kind="session"
        assist={assist}
        canApply={(choiceId) => {
          if (choiceId === "start_new") return Boolean(sessionAssist?.onNewSession);
          if (choiceId === "compact_first") {
            return onCompact && !compactDisabled
              ? true
              : t("Wait for the current operation to finish");
          }
          return choiceId === "continue_existing";
        }}
      />
    </div>
  );
}

function ContextSignal({
  ratio,
  label,
  working = false,
  tps,
}: {
  ratio: number | null;
  label?: string;
  working?: boolean;
  tps?: number;
}) {
  const clipId = useId();
  const fill = responseSpeedFill(tps);
  // The working pulse animates the HTML span around the bolt, never the <svg>: an SVG
  // element's transform animation leaves the compositor at any interface size but 100%.
  return (
    <span className="context-signal-frame" data-working={working ? "true" : undefined}>
      <Meter
        variant="ring"
        size="md"
        label={label}
        aria-hidden={label ? undefined : true}
        value={ratio === null ? null : ratio * 100}
        warning={WARNING_PERCENT}
        danger={DANGER_PERCENT}
        className="context-signal"
        data-working={working ? "true" : undefined}
        data-speed-fill={fill}
      />
      {working ? (
        <span className="context-speed-pulse">
          <svg
            {...textAttributes({ tone: "neutral" }, "context-speed-bolt")}
            width={24}
            height={24}
            viewBox="0 0 24 24"
            fill="none"
            aria-hidden="true"
            focusable="false"
          >
            <defs>
              <clipPath id={clipId}>
                <rect x="8" y={17.2 - 10.4 * fill} width="8" height={10.4 * fill} />
              </clipPath>
            </defs>
            <path
              d="M13.5 6.8 8.5 12.5h3.3l-1.3 4.7 5-6.3h-3.2z"
              stroke="currentColor"
              strokeWidth="0.7"
              strokeLinejoin="round"
              {...textAttributes({ tone: "disabled" }, "context-speed-outline")}
            />
            {fill > 0 ? (
              <path
                d="M13.5 6.8 8.5 12.5h3.3l-1.3 4.7 5-6.3h-3.2z"
                fill="currentColor"
                clipPath={`url(#${clipId})`}
              />
            ) : null}
          </svg>
        </span>
      ) : null}
    </span>
  );
}

function subagentReadings(blocks: readonly Block[]) {
  const agents = new Map<string, { name: string; usage?: ContextUsage }>();
  for (const block of blocks) {
    if (!isSubagentBlock(block) || isHiddenTool(block)) continue;
    const id = block.tool?.callId ?? block.id;
    const reading = block.tool?.agentContext;
    const used = reading?.used;
    agents.set(id, {
      name: subagentName(block),
      usage:
        used !== undefined && Number.isFinite(used) && used >= 0 ? reading : agents.get(id)?.usage,
    });
  }
  return agents;
}
