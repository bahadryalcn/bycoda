import { OutputBlock } from "../../../shared/ui/OutputBlock";
import { Text } from "../../../shared/ui/Text";
import { Badge } from "../../../shared/ui/Badge";
import { StatusDot } from "../../../shared/ui/StatusDot";
import { SectionLabel } from "../../../shared/ui/SectionLabel";
import { t as translate, useT } from "../../../shared/i18n";
import { createContext, useContext, type ReactNode } from "react";
import { Bot } from "../../../shared/ui/icons";
import { HarnessIcon } from "../../../shared/ui/identity/HarnessIcon";
import { blockLifecycle, type DockAgentStatus } from "../model/activityDock";
import { modelNameBesideIcon } from "../model/modelDisplayName";
import { useModelIdentity } from "../model/modelHooks";
import { useModelHarness } from "../model/reactiveReads";
import { HARNESS_TITLE, type AgentStep, type Block, type HarnessId } from "../model/session";
import {
  subagentReport,
  subagentStatusLine,
  subagentStatusParts,
  toolCallState,
  type SubagentStatusPart,
} from "../model/transcriptActivity";
import { AgentClock } from "./AgentClock";
import { AgentMarkdown } from "./AgentMarkdown";
import { ModelAccountNumber, type ModelAccountIdentity } from "./ModelAccountIdentity";

/**
 * One anatomy for a delegated run, wherever it is shown: identity row (owned by
 * the host: mascot/name or sheet title) -> state line -> work trail -> report.
 * The inline transcript panel and the detached sheet both render the state line
 * and the report through these two pieces, so a run reads the same in either.
 */

type Translate = ReturnType<typeof useT>;

/** Same lifecycle rule as the dock (`blockLifecycle`), worded for a run. */
export function lifecycleLabel(lifecycle: DockAgentStatus, t: Translate): string {
  switch (lifecycle) {
    case "stopped":
      return t("Stopped by you");
    case "failed":
      return t("Failed");
    case "running":
      return t("Running");
    case "interrupted":
      return t("Interrupted");
    case "unanswered":
      return t("Skipped");
    case "done":
      return t("Done");
  }
}

/** The harness of the turn a run belongs to, for runs whose model names no provider. */
export const RunHarness = createContext<HarnessId | undefined>(undefined);

/**
 * A run's mark: the provider that runs it, with the account's number on its corner when the
 * provider has several accounts.
 */
export function SubagentMarks({
  harness,
  model,
  account,
  className,
}: {
  harness?: HarnessId;
  /** Model id; names the provider when `harness` is not known. */
  model?: string;
  account?: ModelAccountIdentity;
  className?: string;
}) {
  const turnHarness = useContext(RunHarness);
  const modelHarness = useModelIdentity(model)?.harness;
  const provider = harness ?? modelHarness ?? turnHarness;
  return (
    <span className={className} aria-hidden="true" data-subagent-provider={provider}>
      {provider ? (
        <HarnessIcon harness={provider} className="size-6 shrink-0" />
      ) : (
        <Bot className="size-6 shrink-0" />
      )}
      <ModelAccountNumber account={account} className="absolute -end-1.5 -top-1" />
    </span>
  );
}

export function runLabel(block: Block, busy: boolean): string {
  return lifecycleLabel(blockLifecycle(block, busy), translate);
}

/** `runLabel` with the caller's bound translator, for components the React Compiler compiles. */
export function runLabelWith(block: Block, busy: boolean, t: Translate): string {
  return lifecycleLabel(blockLifecycle(block, busy), t);
}

export function SubagentStatusSummary({
  parts,
  separator = ", ",
}: {
  parts: SubagentStatusPart[];
  separator?: string;
}) {
  return parts.map((part, index) => (
    <span key={index}>
      {index ? separator : ""}
      <Badge size="xs" appearance="subtle" tone={part.tone ?? "neutral"}>
        {part.text}
      </Badge>
    </span>
  ));
}

/**
 * State and time lead; provider (plus account when multiple exist), full model name, effort, and
 * step counts sit on aligned flex items that wrap cleanly instead of clipping mid-label.
 */
export function SubagentStateLine({
  block,
  busy,
  steps,
  model,
  harness,
  account,
  effort,
  inline = false,
  needsInput = false,
  leading,
  actions,
  className = "",
}: {
  block: Block;
  busy: boolean;
  steps: AgentStep[];
  model?: string;
  harness?: HarnessId;
  account?: ModelAccountIdentity;
  effort?: string;
  inline?: boolean;
  /** The run waits on the user (the dock's `needsInput`); shown only while it is running. */
  needsInput?: boolean;
  /** Optional leading control (e.g. Back) placed before the lifecycle badge. */
  leading?: ReactNode;
  /** Optional trailing toolbar actions sharing the header row on wide panes and Row 1 on narrow panes. */
  actions?: ReactNode;
  className?: string;
}) {
  const t = useT();
  const turnHarness = useContext(RunHarness);
  const run = block.agentRun;
  const lifecycle = blockLifecycle(block, busy);
  const running = lifecycle === "running";
  const waiting = running && needsInput;
  const failed = toolCallState(block) === "rejected";
  const summary = lifecycle === "stopped" ? "" : subagentStatusLine(block, steps);
  const visibleSummary = summary && !failed ? summary : undefined;
  const identityType = run?.agentType;
  const displayModel = model ? modelNameBesideIcon(model) : undefined;
  const rawInferredHarness = useModelHarness(run?.model ?? "", harness);
  const inferredHarness = run?.model ? rawInferredHarness : undefined;
  const provider = harness ?? inferredHarness ?? (displayModel ? turnHarness : undefined);
  const accountLabel = account?.accountLabel;
  const showProvider = Boolean(provider && (displayModel || harness || accountLabel || effort));
  const providerTitle = showProvider && provider ? HARNESS_TITLE[provider] : undefined;
  const providerSegment = providerTitle
    ? accountLabel
      ? `${providerTitle} (${accountLabel})`
      : providerTitle
    : accountLabel;
  const identityParts = [identityType, providerSegment, displayModel, effort].filter(Boolean);
  const hasIdentity = identityParts.length > 0;
  return (
    <Text
      as={inline ? "span" : "div"}
      size="caption"
      tone="secondary"
      data-subagent-state
      className={`flex min-w-0 items-center ${inline ? "gap-x-2 whitespace-nowrap" : "flex-wrap gap-x-2.5 gap-y-1.5"} ${className}`}
    >
      {leading ? (
        <span data-subagent-leading className="inline-flex shrink-0 items-center">
          {leading}
        </span>
      ) : null}
      <Badge
        size="xs"
        appearance="subtle"
        className="shrink-0"
        tone={
          waiting
            ? "warning"
            : failed
              ? "danger"
              : running
                ? "accent"
                : lifecycle === "interrupted" || lifecycle === "stopped"
                  ? "warning"
                  : "success"
        }
        icon={running && !waiting ? <StatusDot label={t("Running")} aria-hidden /> : undefined}
      >
        {waiting ? t("Needs input") : lifecycleLabel(lifecycle, t)}
      </Badge>
      {run?.round && run.round > 1 ? (
        <Text as="span" size="caption" tone="muted" className="shrink-0">
          {t("Round {p0}", { p0: run.round })}
        </Text>
      ) : null}
      <AgentClock startedAt={run?.startedAt} endedAt={run?.endedAt} live={running} />
      {actions && (hasIdentity || visibleSummary) ? (
        <span
          data-subagent-row-break
          aria-hidden="true"
          className="order-2 hidden h-0 basis-full @max-[36rem]/subagent-tab-header:block"
        />
      ) : null}
      {hasIdentity ? (
        <span data-subagent-run-identity className="inline-flex min-w-0 items-center gap-1.5">
          {showProvider && provider ? (
            <span className="relative inline-flex shrink-0 items-center" aria-hidden="true">
              <HarnessIcon harness={provider} size="xs" />
              <ModelAccountNumber account={account} className="absolute -end-1.5 -top-1" />
            </span>
          ) : null}
          <Text
            as="span"
            size="caption"
            tone="neutral"
            weight="medium"
            wrap={inline ? undefined : "anywhere"}
            truncate={inline}
            className="min-w-0"
          >
            {identityParts.join(" · ")}
          </Text>
        </span>
      ) : null}
      {visibleSummary ? (
        <span data-subagent-steps className="inline-flex shrink-0 items-center gap-1">
          <SubagentStatusSummary parts={subagentStatusParts(block, steps)} />
        </span>
      ) : null}
      {actions}
    </Text>
  );
}

/** The run's final answer or its failure reason; renders nothing without one. */
export function SubagentReport({
  block,
  cwd,
  onOpenFile,
  heading = "h3",
  className = "",
}: {
  block: Block;
  cwd?: string;
  onOpenFile?: (path: string) => void;
  heading?: "h3" | "h4";
  className?: string;
}) {
  const t = useT();
  const report = subagentReport(block);
  if (!report) return null;
  const failed = toolCallState(block) === "rejected";
  return (
    <section
      aria-label={failed ? t("Failure") : t("Report")}
      className={`flex min-w-0 flex-col gap-1 ${className}`}
    >
      <SectionLabel as={heading}>{failed ? t("Failure") : t("Report")}</SectionLabel>
      {failed ? (
        <OutputBlock tone="danger" density="comfortable" className="min-w-0 break-words">
          {report}
        </OutputBlock>
      ) : (
        <AgentMarkdown text={report} cwd={cwd} onOpenFile={onOpenFile} />
      )}
    </section>
  );
}
