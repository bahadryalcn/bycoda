import { Text } from "../../../shared/ui/Text";
import { createContext, useContext } from "react";
import { useLocale, useT } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { InlineError } from "../../../shared/ui/InlineError";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { Check, Square } from "../../../shared/ui/icons";
import { blockLifecycle } from "../model/activityDock";
import { crewMemberOf, delegationParentOf } from "../model/delegatedAgents";
import { modelNameBesideIcon } from "../model/modelDisplayName";
import { delegationResultFor } from "../model/delegationNotice";
import { delegatedChildIdOf } from "../model/delegatedBlockId";
import { HARNESS_TITLE, sessionNeedsInput, type Block } from "../model/session";
import { subagentStepStrip } from "../model/subagentStepStrip";
import { selectSessionById, useSession, useSessionsSelector } from "../model/sessionsStore";
import { useSubagentModelName } from "../model/reactiveReads";
import {
  needsApproval,
  subagentName,
  subagentReport,
  toolCallState,
} from "../model/transcriptActivity";
import { requestViewDelegated, retryDelegated, stopDelegated } from "./delegatedFocus";
import { useStopRequests } from "./useStopRequests";
import { SubagentRetryButton } from "./SubagentRetryButton";
import { AdvisorBadge, SubagentRowContent } from "./SubagentRowContent";
import { AdvisorLine } from "./AdvisorRow";
import { subagentRunDescription, SubagentRunStatus } from "./SubagentRunStatus";
import {
  otherProviderLabel,
  providerAccountLabel,
  runLabelWith,
  useRunProvider,
} from "./SubagentAnatomy";
import { requestViewSubagent } from "./subagentFocus";
import { TranscriptVirtualRows } from "./TranscriptVirtualRows";
import { useSubagentRunIdentity, type SubagentRunSession } from "./useSubagentRunIdentity";
import { subagentGroupLayout } from "./subagentGroupLayout";
import { SubagentGroup } from "./SubagentGroup";
import { SubagentCardFace } from "./SubagentCardFace";
import { SubagentStartFailures } from "./SubagentStartFailure";
import styles from "./SubagentRow.module.css";

/** The conversation whose transcript renders these rows; Crew member cards open and stop through it. */
export const DelegatedRunOwner = createContext<string | undefined>(undefined);

/** `advisor` is a delegated advisor's one-line step; it opens its run in the side panel. */
type SubagentVariant = "row" | "list" | "card" | "advisor";

type DelegatedCard = {
  /** The child session, for its provider, account and effort. */
  session?: SubagentRunSession;
  /** The task, leading the row's detail line. */
  subtitle?: string;
  /** A Crew member's handle, beside the name. */
  handle?: string;
  needsInput?: boolean;
  onOpen: () => void;
  /** Present while the member is still running. */
  onStop?: () => void;
  stopping?: boolean;
  stopFailed?: boolean;
  /** A failed child can be sent the same task again. */
  onRetry?: () => Promise<void>;
  /** The main agent already received this child's result. */
  resultReceived?: boolean;
};

/**
 * Every delegated run in the turn. Two or more start expanded under one summary line. Two,
 * three, four and six fill whole rows of cards (2, 3, 2×2, 3×2); five and more, like a lone run,
 * show as one full-width row each. The main transcript cycles — work folds behind a line,
 * messages stay visible — and a subagent you are watching must not move while that happens, so
 * these are never part of a fold and hold their place from the moment the agents start.
 *
 * A row is the provider, the run's name and detail, and what it is doing right now. Clicking a
 * row or card opens the subagent in its configured view (file-like tab or sheet) rather than
 * expanding inline inside the transcript.
 */
export function SubagentStack(props: SubagentStackProps) {
  const { blocks, embedded = false } = props;
  // An advisor consulted on another provider answers a question, it does no work: it reads as
  // one advisor step under the subagents, the same as Claude's built-in advisor.
  const advisors = blocks.filter(
    (block) => block.agentRun?.role === "advisor" && !block.agentRun.unstarted,
  );
  if (!advisors.length) return <SubagentCardStack {...props} />;
  const workers = blocks.filter((block) => !advisors.includes(block));
  return (
    <div className="flex min-w-0 flex-col gap-1">
      {workers.length ? <SubagentCardStack {...props} blocks={workers} /> : null}
      {/* This wrapper owns the gutter, the same one the cards above get. */}
      <div className={`flex min-w-0 flex-col ${embedded ? "" : "px-4"}`}>
        {advisors.map((block) => (
          <SubagentRow
            key={block.id}
            block={block}
            cwd={props.cwd}
            live={props.live}
            variant="advisor"
          />
        ))}
      </div>
    </div>
  );
}

type SubagentStackProps = {
  blocks: Block[];
  cwd?: string;
  live?: boolean;
  embedded?: boolean;
  onOpenFile?: (path: string) => void;
  onOpenDiff?: (path: string) => void;
};

function SubagentCardStack({ blocks, live = false, embedded = false }: SubagentStackProps) {
  useLocale();
  // Asks that never started have no run to show: their reason is one line, not a card.
  const unstarted = blocks.filter((block) => block.agentRun?.unstarted);
  if (unstarted.length === blocks.length)
    return <SubagentStartFailures blocks={unstarted} embedded={embedded} />;
  const runs = unstarted.length ? blocks.filter((block) => !block.agentRun?.unstarted) : blocks;
  const wrapper = `flex min-w-0 flex-col ${unstarted.length ? "gap-2" : ""} ${embedded ? "" : "px-4"}`;
  const startFailures = unstarted.length ? (
    <SubagentStartFailures blocks={blocks} embedded />
  ) : null;
  return (
    <div className={wrapper}>
      {startFailures}
      <SubagentGroup runs={runs} live={live}>
        {(visible, stops) => (
          <SubagentRuns
            runs={runs}
            visible={visible}
            live={live}
            stops={stops}
            listId={`agents:${runs[0]?.id}`}
          />
        )}
      </SubagentGroup>
    </div>
  );
}

/** Runs as cards or as full-width rows, by how many there are (`subagentGroupLayout`). */
export function SubagentRuns({
  runs,
  visible = runs,
  live = false,
  stops,
  listId,
}: {
  runs: readonly Block[];
  /** The runs drawn now; the layout still follows all of `runs`. */
  visible?: readonly Block[];
  live?: boolean;
  stops?: ReturnType<typeof useStopRequests>;
  /** The transcript's own place for these runs: find, jumps and scroll anchors land on its rows. */
  listId?: string;
}) {
  const parentId = useContext(DelegatedRunOwner);
  const layout = subagentGroupLayout(runs.length);
  if (layout.kind === "cards")
    return (
      <div
        className={styles.cards}
        data-subagent-cards={runs.length}
        data-subagent-columns={layout.columns}
      >
        {visible.map((block) => (
          <SubagentRow key={block.id} block={block} live={live} variant="card" stops={stops} />
        ))}
      </div>
    );
  // When any row in a list has a trailing Stop control, reserve its slot on sibling
  // rows too so the status and metric columns stay vertically aligned.
  const reserveStop =
    visible.length > 1 &&
    Boolean(parentId) &&
    visible.some(
      (block) => Boolean(delegatedChildIdOf(block.id)) && toolCallState(block) === "pending",
    );
  const row = (block: Block) => (
    <SubagentRow
      key={block.id}
      block={block}
      live={live}
      variant="list"
      stops={stops}
      reserveStop={reserveStop}
    />
  );
  return (
    <div
      // A lone run is one step row; only a group of runs is framed as a list.
      {...(runs.length > 1
        ? surfaceAttributes({ frame: "card", edge: "all", radius: "card" }, styles.list)
        : { className: styles.list })}
      data-subagent-list={runs.length}
    >
      {listId ? (
        <TranscriptVirtualRows
          listId={listId}
          rows={visible.map((block) => ({
            id: block.id,
            blockIds: [block.id],
            pinned:
              needsApproval(block) ||
              !!block.streaming ||
              ((live || !!delegatedChildIdOf(block.id)) && toolCallState(block) === "pending"),
            render: () => row(block),
          }))}
        />
      ) : (
        visible.map(row)
      )}
    </div>
  );
}

/**
 * One delegated run's card or row in the transcript. Clicking it always opens
 * the subagent in its workspace tab (or sheet when configured in Settings) rather
 * than expanding its trail inline inside the chat.
 */
export function SubagentRow({
  block,
  live = false,
  variant = "row",
  embedded = true,
  stops: groupStops,
  reserveStop = false,
}: {
  block: Block;
  cwd?: string;
  live?: boolean;
  /** `card` and `list` come from the group's size; `row` is a lone run. */
  variant?: SubagentVariant;
  /** `advisor` only: inside the reply surface, which owns the gutter. */
  embedded?: boolean;
  /** A group's stop requests, so a failed stop outlives the row. */
  stops?: ReturnType<typeof useStopRequests>;
  /** Keeps list columns aligned when a sibling row renders a trailing Stop button. */
  reserveStop?: boolean;
  onOpenFile?: (path: string) => void;
  onOpenDiff?: (path: string) => void;
}) {
  useLocale();
  // A Crew member's ask is a child session: it runs whether or not this turn does, opens in
  // the session's own tab/sheet, and stops through the pane that owns it.
  const parentId = useContext(DelegatedRunOwner);
  const childId = delegatedChildIdOf(block.id);
  const child = useSession(childId);
  const ownStops = useStopRequests();
  const stops = groupStops ?? ownStops;
  const running = toolCallState(block) === "pending";
  const runId = child && delegationParentOf(child)?.runId;
  const resultReceived = useSessionsSelector((sessions) => {
    if (!runId) return false;
    const parent = selectSessionById(sessions, parentId);
    return !!parent && !!delegationResultFor(parent.blocks, runId);
  });
  const delegated: DelegatedCard | undefined =
    childId && parentId
      ? {
          session: child,
          handle: child && crewMemberOf(child)?.handle,
          subtitle: child?.title,
          needsInput: !!child && sessionNeedsInput(child),
          onOpen: () => requestViewDelegated(parentId, childId),
          resultReceived,
          ...(toolCallState(block) === "rejected"
            ? { onRetry: () => retryDelegated(parentId, childId) }
            : {}),
          ...(running
            ? {
                onStop: () => stops.request(childId, () => stopDelegated(parentId, childId)),
                stopping: stops.stopping.has(childId),
                stopFailed: stops.failed.has(childId),
              }
            : {}),
        }
      : undefined;
  if (block.agentRun?.unstarted) return <SubagentStartFailures blocks={[block]} embedded />;
  // Wherever the run shows (the stack, or folded into a settled turn's work), an advisor stays one step.
  if (variant === "advisor" || block.agentRun?.role === "advisor")
    return (
      <DelegatedAdvisorRow block={block} live={live} delegated={delegated} embedded={embedded} />
    );
  return (
    <SubagentPanel
      block={block}
      live={live || (!!delegated && running)}
      delegated={delegated}
      variant={variant}
      reserveStop={reserveStop}
    />
  );
}

/**
 * An advisor consulted on another provider: the same one-line step as Claude's built-in advisor.
 * It is a session of its own, so the row opens its run in the side panel, and its Stop, Retry
 * and waiting-for-input state stay on the row.
 */
function DelegatedAdvisorRow({
  block,
  live,
  delegated,
  embedded,
}: {
  block: Block;
  live: boolean;
  delegated?: DelegatedCard;
  embedded: boolean;
}) {
  const t = useT();
  const model = useSubagentModelName(block);
  const name = subagentName(block);
  const session = delegated?.session;
  const status = blockLifecycle(block, live || (!!delegated && toolCallState(block) === "pending"));
  const harness = session?.runningModelTarget?.harness ?? session?.harness;
  const { account } = useSubagentRunIdentity(session, block.agentRun?.model);
  const shownModel = [
    model && modelNameBesideIcon(model),
    otherProviderLabel(harness, model, account, t),
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <AdvisorLine
      harness={harness}
      model={shownModel || undefined}
      status={status}
      needsInput={!!delegated?.needsInput || needsApproval(block)}
      // The question it was asked, so a consultation never reads as an empty step.
      note={name && name !== "Advisor" ? name : undefined}
      embedded={embedded}
      onOpen={delegated?.onOpen ?? (() => requestViewSubagent(block.id))}
      actions={
        delegated?.onStop ? (
          <Button
            motion="none"
            iconOnly
            size="sm"
            variant="ghost"
            type="button"
            label={
              delegated.stopping
                ? t("Stopping {p0}…", { p0: name })
                : delegated.stopFailed
                  ? t("Could not stop. Retry")
                  : t("Stop {p0}", { p0: name })
            }
            loading={delegated.stopping}
            onClick={delegated.onStop}
            className="shrink-0"
          >
            <Square className="icon-xs" strokeWidth={1.5} aria-hidden />
          </Button>
        ) : null
      }
      footer={
        delegated?.onRetry || delegated?.stopFailed ? (
          <>
            {delegated.onRetry ? <SubagentRetryButton onRetry={delegated.onRetry} /> : null}
            {delegated.stopFailed ? (
              <Text as="span" size="caption" tone="danger">
                {t("Stop failed. Retry")}
              </Text>
            ) : null}
          </>
        ) : undefined
      }
    />
  );
}

/**
 * One delegated run in the transcript: its name, model, live progress, and
 * concise failure/retry state. Clicking it opens the run in its workspace tab
 * (or sheet when configured in Settings), never inline in the chat.
 */
function SubagentPanel({
  block,
  live = false,
  delegated,
  variant,
  reserveStop = false,
}: {
  block: Block;
  live?: boolean;
  variant: SubagentVariant;
  /** Set for a Crew member's child session; the card then opens and stops that session. */
  delegated?: DelegatedCard;
  reserveStop?: boolean;
}) {
  const t = useT();
  const name = subagentName(block);
  const model = useSubagentModelName(block);
  // A child named for its task would repeat that task beside its own name.
  const subtitle =
    delegated?.subtitle && delegated.subtitle !== name ? delegated.subtitle : undefined;
  const state = toolCallState(block);
  const active = live && state === "pending";
  const steps = block.agentRun?.steps ?? [];
  const report = subagentReport(block);
  const openPanel = delegated?.onOpen ?? (() => requestViewSubagent(block.id));

  const needsInput = !!delegated?.needsInput || needsApproval(block);
  const strip = subagentStepStrip(steps, active && !needsInput);
  const { account, effort } = useSubagentRunIdentity(delegated?.session, block.agentRun?.model);
  const round = block.agentRun?.round;
  const session = delegated?.session;
  const harness = session?.runningModelTarget?.harness ?? session?.harness;
  const provider = useRunProvider(harness, block.agentRun?.model);
  const identity = providerAccountLabel(provider, account, t);
  const description = [
    subagentRunDescription(
      needsInput && active ? t("Needs input") : runLabelWith(block, live, t),
      strip,
      state === "rejected",
      t,
    ),
    identity,
  ]
    .filter(Boolean)
    .join(", ");
  // The logo stands for the model's own provider; any other one is spelled out.
  const details = [
    round && round > 1 ? t("Round {p0}", { p0: round }) : undefined,
    model ? modelNameBesideIcon(model) : provider && HARNESS_TITLE[provider],
    effort,
    otherProviderLabel(provider, block.agentRun?.model, account, t),
  ];
  // An advisor runs as a child session like a subagent; the mark tells the two apart.
  const badge =
    session?.modelSettings &&
    delegationParentOf({ modelSettings: session.modelSettings })?.kind === "advisor" ? (
      <AdvisorBadge />
    ) : undefined;
  const openLabel = t("Open {p0} in its own panel", { p0: name });
  const rowContent = () => (
    <SubagentRowContent
      harness={harness}
      model={block.agentRun?.model}
      account={account}
      name={name}
      active={active}
      failed={state === "rejected"}
      handle={delegated?.handle}
      badge={badge}
      subtitle={subtitle}
      details={details}
      status={
        <SubagentRunStatus
          status={blockLifecycle(block, live)}
          needsInput={needsInput}
          startedAt={block.agentRun?.startedAt}
          endedAt={block.agentRun?.endedAt}
          strip={strip}
          layout={variant === "list" ? "list" : "row"}
        />
      }
      layout={variant === "list" ? "list" : "dock"}
    />
  );

  const stopFailure = delegated?.stopFailed ? (
    <Text as="span" size="caption" tone="danger" className="self-end">
      {t("Stop failed. Retry")}
    </Text>
  ) : null;

  const stopButton = delegated?.onStop ? (
    <Button
      motion="none"
      iconOnly
      size="sm"
      variant="ghost"
      type="button"
      label={
        delegated.stopping
          ? t("Stopping {p0}…", { p0: name })
          : delegated.stopFailed
            ? t("Could not stop. Retry")
            : t("Stop {p0}", { p0: name })
      }
      loading={delegated.stopping}
      onClick={delegated.onStop}
      className="shrink-0"
    >
      <Square className="icon-xs" strokeWidth={1.5} aria-hidden />
    </Button>
  ) : null;

  if (variant === "card") {
    const retry = delegated?.onRetry ? <SubagentRetryButton onRetry={delegated.onRetry} /> : null;
    return (
      <SubagentCardFace
        name={name}
        active={active}
        failed={state === "rejected"}
        lifecycle={blockLifecycle(block, live)}
        harness={harness}
        model={block.agentRun?.model}
        account={account}
        identity={identity}
        badge={badge}
        details={details}
        status={
          <SubagentRunStatus
            status={blockLifecycle(block, live)}
            needsInput={needsInput}
            startedAt={block.agentRun?.startedAt}
            endedAt={block.agentRun?.endedAt}
            strip={strip}
            layout="card"
            recovery={report ? retry : null}
            answer={
              <Button variant="link" size="sm" type="button" onClick={openPanel}>
                {t("Answer")}
              </Button>
            }
          />
        }
        description={description}
        openLabel={openLabel}
        onOpen={openPanel}
        reason={state === "rejected" ? report : undefined}
        notice={stopFailure ?? (!report && retry)}
        actions={stopButton}
      />
    );
  }

  const failedReason = state === "rejected" ? report : undefined;
  const rowFooter = failedReason || delegated?.onRetry || delegated?.resultReceived;

  return (
    <div className="flex min-w-0 flex-col">
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center">
        <Button
          variant="item"
          type="button"
          // A list row is one compact line with the step rows' inline inset, so a lone run's
          // mark lines up with the activity around it.
          controlMinHeight={variant === "list" ? "compact" : undefined}
          padding={variant === "list" ? { inline: "md" } : undefined}
          label={openLabel}
          aria-description={description}
          data-subagent-open
          onClick={openPanel}
          className="min-w-0 text-start"
        >
          {rowContent()}
        </Button>
        {stopButton ??
          (variant === "list" && reserveStop ? (
            <span className={styles.listStopSpacer} aria-hidden="true" />
          ) : null)}
      </div>
      {rowFooter ? (
        <div className="mt-1 flex min-w-0 flex-col items-start gap-1.5 ps-6 pb-1">
          {failedReason ? <InlineError live="off" details={failedReason} /> : null}
          {delegated?.onRetry ? <SubagentRetryButton onRetry={delegated.onRetry} /> : null}
          {delegated?.resultReceived ? (
            <Text
              size="caption"
              tone="muted"
              className="flex items-center gap-1"
              data-delegation-result-received
            >
              <Check className="icon-xs shrink-0" strokeWidth={1.5} aria-hidden />
              {t("Result received by the main agent")}
            </Text>
          ) : null}
        </div>
      ) : null}
      {stopFailure}
    </div>
  );
}
