import { OutputBlock } from "../../../shared/ui/OutputBlock";
import { Text } from "../../../shared/ui/Text";
import { Tooltip } from "../../../shared/ui/Tooltip";
import { SectionLabel } from "../../../shared/ui/SectionLabel";
import { t as translate, useT } from "../../../shared/i18n";
import { createContext, Fragment, useContext, type ReactNode } from "react";
import { Bot } from "../../../shared/ui/icons";
import { Avatar } from "../../../shared/ui/identity/Avatar";
import { HarnessIcon } from "../../../shared/ui/identity/HarnessIcon";
import { blockLifecycle, type DockAgentStatus } from "../model/activityDock";
import { modelMaker, modelNameBesideIcon } from "../model/modelDisplayName";
import { useModelIdentity } from "../model/modelHooks";
import { useModelHarness } from "../model/reactiveReads";
import { HARNESS_TITLE, type AgentStep, type Block, type HarnessId } from "../model/session";
import {
  isSubagentBlock,
  subagentReport,
  subagentStatusParts,
  toolCallState,
} from "../model/transcriptActivity";
import { AgentClock } from "./AgentClock";
import { AgentMarkdown } from "./AgentMarkdown";
import { ModelAccountNumber, type ModelAccountIdentity } from "./ModelAccountIdentity";
import { ProviderMark } from "./ProviderMark";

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

/** "Claude Code (Personal)": what a run's logo stands for, in tooltips and accessible names. */
export function providerAccountLabel(
  provider: HarnessId | undefined,
  account: ModelAccountIdentity | undefined,
  t: Translate,
): string | undefined {
  const title = provider && HARNESS_TITLE[provider];
  const label = account?.accountLabel;
  return title && label ? t("{p0} ({p1})", { p0: title, p1: label }) : (title ?? label);
}

/** The provider that runs a delegated run: the known one, else its model's, else its turn's. */
export function useRunProvider(harness?: HarnessId, model?: string): HarnessId | undefined {
  const turnHarness = useContext(RunHarness);
  const modelHarness = useModelIdentity(model)?.harness;
  return harness ?? modelHarness ?? turnHarness;
}

/**
 * The provider to spell out beside a run's model when the logo cannot name it, because the model
 * is another maker's: "Antigravity (Work)" for Claude Opus run through Antigravity.
 */
export function otherProviderLabel(
  provider: HarnessId | undefined,
  model: string | undefined,
  account: ModelAccountIdentity | undefined,
  t: Translate,
): string | undefined {
  const maker = modelMaker(model);
  if (!provider || !maker || maker === provider) return undefined;
  // Without a number the label may be a raw account id, which stays in the tooltip.
  const named = account?.accountNumber === undefined ? undefined : account;
  return providerAccountLabel(provider, named, t);
}

/**
 * A run's mark: the logo of its model's maker, else of the provider that runs it. The account's
 * number stands only on its own provider's logo; `otherProviderLabel` names any other provider.
 * `avatar` leads a dock row in a round 24px disc; `row` stands beside text.
 * Its tooltip names the provider and account, which the row's text leaves out.
 */
export function SubagentMarks({
  harness,
  model,
  account,
  size = "row",
  className,
}: {
  harness?: HarnessId;
  /** Model id or name; picks the logo, and names the provider when `harness` is not known. */
  model?: string;
  account?: ModelAccountIdentity;
  size?: "avatar" | "row";
  className?: string;
}) {
  const t = useT();
  const provider = useRunProvider(harness, model);
  const logo = modelMaker(model) ?? provider;
  const logoAccount = logo === provider ? account : undefined;
  return (
    <Tooltip asChild describe={false} label={providerAccountLabel(provider, account, t)}>
      <span className={className} aria-hidden="true" data-subagent-provider={provider}>
        {size === "avatar" ? (
          <>
            <Avatar
              size="md"
              fallback={
                logo ? <HarnessIcon harness={logo} size="avatar" /> : <Bot className="icon-sm" />
              }
            />
            <ModelAccountNumber
              compact
              account={logoAccount}
              className="absolute -end-1.5 -bottom-1"
            />
          </>
        ) : logo ? (
          <ProviderMark harness={logo} account={logoAccount} />
        ) : (
          <Bot className="icon-md shrink-0" />
        )}
      </span>
    </Tooltip>
  );
}

export function runLabel(block: Block, busy: boolean): string {
  return lifecycleLabel(blockLifecycle(block, busy), translate);
}

/** `runLabel` with the caller's bound translator, for components the React Compiler compiles. */
export function runLabelWith(block: Block, busy: boolean, t: Translate): string {
  return lifecycleLabel(blockLifecycle(block, busy), t);
}

/**
 * A run's header: its model's logo beside two short lines, the model with its effort, then the
 * state, time and steps. The provider and account are in the tooltip and the accessible text; a
 * provider the logo does not stand for is also spelled out after the effort. A
 * line truncates before the actions leave the row. A background command has the state line alone.
 */
export function SubagentStateLine({
  block,
  busy,
  steps,
  model,
  harness,
  account,
  effort,
  needsInput = false,
  leading,
  actions,
}: {
  block: Block;
  busy: boolean;
  steps: AgentStep[];
  model?: string;
  harness?: HarnessId;
  account?: ModelAccountIdentity;
  effort?: string;
  /** The run waits on the user (the dock's `needsInput`); shown only while it is running. */
  needsInput?: boolean;
  /** Optional leading control (e.g. Back) placed before the logo. */
  leading?: ReactNode;
  /** Optional trailing toolbar actions on the same row. */
  actions?: ReactNode;
}) {
  const t = useT();
  const run = block.agentRun;
  const lifecycle = blockLifecycle(block, busy);
  const running = lifecycle === "running";
  const waiting = running && needsInput;
  const failed = toolCallState(block) === "rejected";
  // The state word already says failed, stopped or interrupted; only the step counts follow it.
  const counts = failed
    ? []
    : subagentStatusParts(block, steps, t).filter((part) => part.tone !== "warning");
  const displayModel = model ? modelNameBesideIcon(model) : undefined;
  const rawInferredHarness = useModelHarness(run?.model ?? "", harness);
  const provider = harness ?? (run?.model ? rawInferredHarness : undefined);
  const modelText = model ?? run?.model;
  const logo = modelMaker(modelText) ?? provider;
  const otherProvider = otherProviderLabel(provider, modelText, account, t);
  const fullIdentity = [providerAccountLabel(provider, account, t), displayModel, effort]
    .filter(Boolean)
    .join(" · ");
  // Without a model the provider names the run, so the first line is never empty.
  const title =
    displayModel ??
    (provider ? HARNESS_TITLE[provider] : isSubagentBlock(block) ? t("Subagent") : undefined);
  const stateTone =
    waiting || lifecycle === "interrupted" || lifecycle === "stopped"
      ? "warning"
      : failed
        ? "danger"
        : "inherit";
  return (
    <div data-subagent-state className="flex w-full min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
      {leading ? (
        <span data-subagent-leading className="inline-flex shrink-0 items-center">
          {leading}
        </span>
      ) : null}
      <Tooltip
        asChild
        describe={false}
        label={fullIdentity}
        details={run?.agentType ? [run.agentType] : undefined}
      >
        <span className="relative flex min-w-0 flex-[1_1_8rem] items-center gap-2.5">
          {logo ? (
            <ProviderMark
              harness={logo}
              account={logo === provider ? account : undefined}
              size="header"
            />
          ) : null}
          <span className="flex min-w-0 flex-1 flex-col">
            {title ? (
              <Text
                size="secondary"
                tone="primary"
                weight="medium"
                truncate
                data-subagent-run-identity
              >
                {fullIdentity ? <span className="sr-only">{fullIdentity}</span> : null}
                <span aria-hidden={fullIdentity ? true : undefined} data-subagent-model>
                  {title}
                  {effort || otherProvider ? (
                    <Text size="inherit" tone="secondary" weight="regular">
                      {effort ? ` ${effort}` : null}
                      {otherProvider ? ` · ${otherProvider}` : null}
                    </Text>
                  ) : null}
                </span>
              </Text>
            ) : null}
            <Text
              size="caption"
              tone="secondary"
              truncate
              className="tabular-nums"
              data-subagent-status
            >
              <Text size="inherit" tone={stateTone} data-subagent-lifecycle={lifecycle}>
                {waiting ? t("Needs input") : lifecycleLabel(lifecycle, t)}
              </Text>
              {run?.startedAt === undefined ? null : (
                <>
                  {" "}
                  <AgentClock startedAt={run.startedAt} endedAt={run.endedAt} live={running} />
                </>
              )}
              {counts.length ? (
                <span data-subagent-steps>
                  {counts.map((part) => (
                    <Fragment key={part.text}>
                      {" · "}
                      <Text size="inherit" tone={part.tone ?? "inherit"}>
                        {part.text}
                      </Text>
                    </Fragment>
                  ))}
                </span>
              ) : null}
              {run?.round && run.round > 1 ? ` · ${t("Round {p0}", { p0: run.round })}` : null}
              {run?.agentType ? ` · ${run.agentType}` : null}
            </Text>
          </span>
        </span>
      </Tooltip>
      {actions}
    </div>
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
