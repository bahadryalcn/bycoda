import { WorkingIndicator } from "../../../shared/ui/WorkingIndicator";
import { Surface, surfaceAttributes } from "../../../shared/ui/Surface";
import { TranscriptVirtualRows, type TranscriptVirtualElement } from "./TranscriptVirtualRows";
import { useTranscriptRevealTarget } from "./transcriptVirtualization";
import { useFollowBottom } from "../hooks/useFollowBottom";
import { useVerticalScrollFade } from "../hooks/useVerticalScrollFade";
import {
  handoffPhaseOf,
  subscribeHandoffPhase,
} from "../../../integrations/harness/core/handoffPhase";
import { t, useFormat, useLocale, useT, type BoundFormat } from "../../../shared/i18n";
import { PRODUCT_IDENTITY } from "../../../shared/lib/productIdentity";
import { stripAnsi } from "../../../shared/lib/ansi";
import { BrandMark } from "../../../shared/ui/BrandMark";
import {
  Brain,
  ChatPending,
  ChatNote,
  CircleDot,
  ChatEdit,
  ChatAgent,
  ChatExplore,
  ChatRun,
  ChatTool,
  ChatFailed,
  Check,
  Square,
  X,
  Eye,
  Search,
  Terminal,
  Wrench,
} from "../../../shared/ui/icons";
import {
  createContext,
  useContext,
  useEffect,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
} from "react";
import { FilePreview } from "../../files/public/FilePreview";
import { FileTypeIcon } from "../../files/public/FileTypeIcon";
import { ToolDiffPreview } from "./ToolDiffPreview";
import {
  approvalHasInspection,
  hasToolInspection,
  ToolInspectionPanel,
} from "./ToolInspectionPanel";
import { WebSearchRow } from "./WebSearchRow";
import { isWebSearchBlock } from "../model/searchSources";
import { DelegatedRunOwner, SubagentRow, SubagentStack } from "./SubagentCards";
import { SubagentAvatarStack } from "./SubagentAvatarStack";
import { delegatedChildren, delegatedStatus, delegationParentOf } from "../model/delegatedAgents";
import { useShellSessionsSelector } from "../model/sessionsStore";
import { SessionErrorNotice } from "./SessionErrorNotice";
import { Badge } from "../../../shared/ui/Badge";
import { Button } from "../../../shared/ui/Button";
import { DiffStat } from "../../../shared/ui/DiffStat";
import { Disclosure } from "../../../shared/ui/Disclosure";
import { OverflowTooltip } from "../../../shared/ui/Tooltip";
import { ApprovalRequest } from "../../../shared/ui/ApprovalRequest";
import { InlineError, InlineMessage } from "../../../shared/ui/InlineError";
import { Text } from "../../../shared/ui/Text";
import { useApprovalDecisionContext } from "./ApprovalDecisionContext";
import { useReportApprovalCardOnScreen } from "./approvalCardVisibility";
import { approvalTitle } from "./approvalPresentation";
import { approvalDetail } from "../model/approvalDetail";
import { useApprovalDecisionControl } from "./useApprovalDecisionControl";
import type { ApprovalDecision } from "../../../integrations/harness";
import {
  isEditTool,
  isExecuteTool,
  isReadTool,
  isSearchTool,
  stubFilePreview,
} from "../../../integrations/harness/core/preview";
import { modelNameBesideIcon } from "../model/modelDisplayName";
import { useModelDisplayName, useToolCallDisplay } from "../model/reactiveReads";
import {
  HARNESS_TITLE,
  type Block,
  type InterjectionMeta,
  type ToolPreview,
} from "../model/session";
import { HarnessIcon } from "./HarnessIcon";
import { useElapsedFrom } from "./useElapsedFrom";
import { AgentMarkdown } from "./AgentMarkdown";
import {
  activityPhaseTitle,
  activityStillRunning,
  buildActivityPhases,
  currentWorkKind,
  isIncompleteTool,
  isSubagentBlock,
  isThinkingBlock,
  isProseBlock,
  needsApproval,
  proseSummary,
  toolCallLabel,
  isStoppedBlock,
  mcpToolDisplay,
  toolCallState,
  type ActivityPhase,
  type ActivityPhaseKind,
  type ToolCallState,
} from "../model/transcriptActivity";
import {
  bycodaToolCall,
  bycodaWorkSummary,
  pendingAgentWait,
  type BycodaToolCall,
} from "../model/bycodaToolCall";
import { mcpExecuteCall } from "../model/mcpExecuteCall";
import { sessionWriteCall } from "../model/sessionWriteCall";
import { McpExecuteCallRow } from "./McpExecuteCallRow";
import { SessionWriteCallRow } from "./SessionWriteCallRow";
import { NEAR_BOTTOM_PX } from "./transcriptScroll";
import { useOpenForSearch, useRetainedDisclosure } from "./useRetainedDisclosure";
/*
 * Tool calls often land in a burst. Each arrival waits for the one before it
 * to finish its whole entrance — rail, branch, row — before starting its own.
 * The first few play at STEP_ENTRANCE_MS; a queue running past
 * STEP_QUEUE_CALM_MS plays the rest faster, down to STEP_ENTRANCE_MIN_MS by
 * STEP_QUEUE_MS, so a long burst still catches up.
 */
const STEP_ENTRANCE_MS = 480;
const STEP_ENTRANCE_MIN_MS = 160;
const STEP_QUEUE_CALM_MS = 960;
const STEP_QUEUE_MS = 2000;
/**
 * The turn's work as phases. Related reasoning and calls stay together while
 * assistant prose remains outside as full-size transcript text. The phase the
 * agent is in stays open, with new steps scrolling inside a short window; the
 * moment it moves on the phase folds back to its header.
 */
type ActivityPhasesProps = {
  blocks: Block[];
  cwd?: string;
  done?: boolean;
  onApproval?: (requestId: number, decision: ApprovalDecision) => void;
  onOpenFile?: (path: string) => void;
  onOpenDiff?: (path: string) => void;
};

/** Consecutive delegated runs of a trail are one group, so they lay out as cards or rows together. */
function subagentGroups(steps: Block[]): Block[][] {
  const groups: Block[][] = [];
  for (const step of steps) {
    const last = groups[groups.length - 1];
    if (isSubagentBlock(step) && last && isSubagentBlock(last[0])) last.push(step);
    else groups.push([step]);
  }
  return groups;
}

export function ActivityPhases({
  blocks,
  cwd,
  done,
  onApproval,
  onOpenFile,
  onOpenDiff,
}: ActivityPhasesProps) {
  useLocale();
  const phases = buildActivityPhases(blocks);

  // No gutter of its own: the reply surface or a nested panel owns it, so the
  // work lines up with the prose around it.
  return (
    <div className="flex min-w-0 flex-col">
      <TranscriptVirtualRows
        listId={`phases:${blocks[0]?.id}`}
        rows={phases.map((phase, index) => {
          const active =
            !done && (index === phases.length - 1 || activityStillRunning(phase.steps));
          return {
            id: phase.id,
            blockIds: [
              ...(phase.headline ? [phase.headline.id] : []),
              ...phase.steps.map((block) => block.id),
            ],
            pinned: active || phase.steps.some(needsApproval),
            render: () => (
              <div className={index < phases.length - 1 ? "pb-1" : undefined}>
                <ActivityPhaseGroup
                  phase={phase}
                  cwd={cwd}
                  active={active}
                  onApproval={onApproval}
                  onOpenFile={onOpenFile}
                  onOpenDiff={onOpenDiff}
                />
              </div>
            ),
          };
        })}
      />
    </div>
  );
}

/**
 * Keep a live phase body on its newest step. Pinning happens in layout
 * before paint so the window follows without a visible hitch; only a real
 * wheel away from the bottom pauses that.
 */

/**
 * One phase: a header the whole group hangs off, and the steps under it. The
 * group stays folded, live or settled, until you open it: the header
 * already says what is running, and the steps are detail most turns never need.
 * A step still waiting on you keeps the group open regardless.
 * An opened group stays a short scrolling window — pinned to the newest step
 * while live, and scrollable from the top once settled — until the reader
 * explicitly asks to expand it in full.
 */
type ActivityPhaseGroupProps = {
  phase: ActivityPhase;
  cwd?: string;
  active: boolean;
  onApproval?: (requestId: number, decision: ApprovalDecision) => void;
  onOpenFile?: (path: string) => void;
  onOpenDiff?: (path: string) => void;
};

export const WorkFoldScrollerContext = createContext<HTMLElement | null>(null);
export const InWorkFoldContext = createContext(false);

function ActivityPhaseGroup({
  phase,
  cwd,
  active,
  onApproval,
  onOpenFile,
  onOpenDiff,
}: ActivityPhaseGroupProps) {
  const t = useT();
  const inWorkFold = useContext(InWorkFoldContext);
  const [override, setOverride] = useRetainedDisclosure<boolean | null>(`phase:${phase.id}`, null);
  const waiting = phase.steps.some(needsApproval);
  const needsAttention =
    waiting ||
    phase.steps.some(
      (step) =>
        step.role === "tool" &&
        (toolCallState(step) === "rejected" || mcpExecuteCall(step)?.phase === "failed"),
    );
  const reveal = useTranscriptRevealTarget();
  const revealed =
    !!reveal && (phase.headline?.id === reveal || phase.steps.some((step) => step.id === reveal));
  // A settled reveal leaves the group open, now under its header's control.
  const [wasRevealed, setWasRevealed] = useState(revealed);
  if (wasRevealed !== revealed) {
    setWasRevealed(revealed);
    if (!revealed && override !== true) setOverride(true);
  }
  const open = waiting || revealed || (override ?? inWorkFold);
  // An opened group stays a short scrolling window until the reader asks for all of it,
  // whether live or settled, so long tool trails never stretch the outer transcript.
  // Inside a turn fold that window is the fold's, so the group shows no Show more control.
  const [full, setFull] = useRetainedDisclosure<boolean>(`phase-full:${phase.id}`, false);
  const boundedWindow = open && !full && !revealed && !needsAttention;
  const [phaseScroller, setPhaseScroller] = useState<HTMLDivElement | null>(null);
  // Search and pending approvals can unbound the fold without remounting this phase.
  const foldScroller = useContext(WorkFoldScrollerContext);
  // A step's own growth is followed by the hook's resize observer; the layout
  // pass is only needed when a step arrives, so a rebuilt array is not a trigger.
  const lastStepId = phase.steps[phase.steps.length - 1]?.id;
  const followKey = `${phase.steps.length}:${lastStepId ?? ""}`;
  useFollowBottom(
    foldScroller ?? phaseScroller,
    active && boundedWindow,
    followKey,
    NEAR_BOTTOM_PX,
    true,
  );
  useVerticalScrollFade(foldScroller ? null : phaseScroller, boundedWindow, followKey);
  const stepGroups = subagentGroups(phase.steps);
  // Steps already here when the group mounted, or that landed while it was
  // folded, are history: only a step you watch arrive gets the entrance.
  const [arrivals, setArrivals] = useState<StepArrivalState>(() => ({
    seen: new Set(phase.steps.map((step) => step.id)),
    turns: new Map(),
    next: 0,
  }));
  const nextArrivals = advanceStepArrivals(arrivals, stepGroups, phase.steps, active && open);
  if (nextArrivals !== arrivals) setArrivals(nextArrivals);
  const title = activityPhaseTitle(phase, active);
  // While live the icon belongs to the call the title names; settled, to most of the work.
  const kind = (active && !phase.headline && currentWorkKind(phase.steps)) || phase.kind;
  const bycodaPhase = !!bycodaWorkSummary(phase.steps, active, t);
  // Opening a group on purpose is also how you read the line that titled it,
  // whole. A group that only a waiting step opened was not opened to read, and
  // a one-line note the header already shows in full has nothing to add.
  const headline =
    (override === true || revealed) && phase.headline && headlineHasMore(phase.headline)
      ? phase.headline
      : undefined;
  const inert = phase.steps.length === 0 && !headlineHasMore(phase.headline);

  // A lone call the agent never introduced is not a group: a header repeating
  // the single row under it says nothing twice.
  if (!phase.headline && phase.steps.length === 1) {
    return (
      <ActivityRow
        block={phase.steps[0]}
        cwd={cwd}
        live={active}
        // Output being read stays in view when the next call turns this row into a group.
        onInspect={(reading) => setOverride(reading || null)}
        onApproval={onApproval}
        onOpenFile={onOpenFile}
        onOpenDiff={onOpenDiff}
      />
    );
  }

  const stepRows = stepGroups.map((group, index, groups) => {
    const block = group[0];
    const turn = active ? nextArrivals.turns.get(block.id) : undefined;
    const render = (virtual?: TranscriptVirtualElement) => (
      <PhaseStep virtual={virtual} turn={turn}>
        {group.length > 1 ? (
          <SubagentStack
            blocks={group}
            cwd={cwd}
            live={active}
            embedded
            onOpenFile={onOpenFile}
            onOpenDiff={onOpenDiff}
          />
        ) : (
          <ActivityRow
            block={block}
            cwd={cwd}
            live={active}
            onApproval={onApproval}
            onOpenFile={onOpenFile}
            onOpenDiff={onOpenDiff}
          />
        )}
      </PhaseStep>
    );
    return {
      id: block.id,
      blockIds: group.map((member) => member.id),
      pinned:
        group.some(needsApproval) ||
        (active && index === groups.length - 1) ||
        group.some((member) => !!member.streaming),
      render: () => render(),
      renderElement: render,
    };
  });

  // Inside an already-opened turn work fold, flatten phases directly into one
  // chronological timeline so the reader never clicks through a second fold.
  if (inWorkFold) {
    return (
      <div className="zen-phase-body" data-open="true">
        <div ref={setPhaseScroller} className={boundedWindow ? "zen-phase-live" : undefined}>
          <div className="flex min-w-0 flex-col">
            {phase.headline ? (
              <ActivityRow
                block={phase.headline}
                cwd={cwd}
                live={active}
                onApproval={onApproval}
                onOpenFile={onOpenFile}
                onOpenDiff={onOpenDiff}
              />
            ) : null}
            <TranscriptVirtualRows
              listId={`steps:${phase.id}`}
              rows={stepGroups.map((group, index, groups) => {
                const block = group[0];
                const render = (virtual?: TranscriptVirtualElement) => (
                  <div {...virtual} className="min-w-0">
                    {group.length > 1 ? (
                      <SubagentStack
                        blocks={group}
                        cwd={cwd}
                        live={active}
                        embedded
                        onOpenFile={onOpenFile}
                        onOpenDiff={onOpenDiff}
                      />
                    ) : (
                      <ActivityRow
                        block={block}
                        cwd={cwd}
                        live={active}
                        onApproval={onApproval}
                        onOpenFile={onOpenFile}
                        onOpenDiff={onOpenDiff}
                      />
                    )}
                  </div>
                );
                return {
                  id: block.id,
                  blockIds: group.map((member) => member.id),
                  pinned:
                    group.some(needsApproval) ||
                    (active && index === groups.length - 1) ||
                    group.some((member) => !!member.streaming),
                  render: () => render(),
                  renderElement: render,
                };
              })}
            />
          </div>
        </div>
      </div>
    );
  }

  // The live title is the group's working signal (the shared sweep); a span
  // carries the overflow tooltip's handlers, which the indicator does not take.
  const label = active ? (
    <span className="flex min-w-0 flex-1">
      <WorkingIndicator className="min-w-0 flex-1" text={{ size: "body" }} truncate glyph={false}>
        {title}
      </WorkingIndicator>
    </span>
  ) : (
    // Dimmed to sit with the icons: the work is chrome around the answer, and
    // only the answer reads at full strength.
    <span className="min-w-0 flex-1 truncate font-sans text-ui-body text-(--transcript-ink-chrome)">
      {title}
    </span>
  );

  const titledLabel = <OverflowTooltip label={title}>{label}</OverflowTooltip>;

  // A line the agent wrote with nothing under it is just that line. It has no
  // steps to disclose, so a cut note is read in full through the overflow
  // tooltip, which the focusable wrapper opens from the keyboard as well.
  if (inert) {
    return (
      <div className="flex min-w-0 items-center gap-1.5 py-1">
        <ActivityPhaseIcon kind={kind} />
        <OverflowTooltip label={title}>
          {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a note cut at the pane width must stay reachable by keyboard to open its full-text tooltip */}
          <span className="flex min-w-0 flex-1" tabIndex={0}>
            {label}
          </span>
        </OverflowTooltip>
      </div>
    );
  }

  return (
    <div
      {...surfaceAttributes(
        { frame: "none", radius: "none", variant: "page" },
        // The step summary pads its hover wash; pulling the group out by that
        // padding puts its icon on the prose edge, like the lone and inert rows.
        "transcript-activity-group -mx-(--ui-space-2) flex min-w-0 flex-col",
      )}
    >
      <Disclosure
        variant="step"
        chevron="end"
        open={open}
        onOpenChange={setOverride}
        summaryLabel={
          open
            ? t("Hide the steps for {p0}", { p0: title })
            : t("Show the steps for {p0}", { p0: title })
        }
        summary={
          <>
            {/*
             * The two icons share one 14px box, so the swap is instant: fading
             * between them leaves both half-drawn on top of each other.
             */}
            <span className="relative flex size-3.5 shrink-0 items-center justify-center">
              {bycodaPhase ? (
                <BycodaMark className="size-3.5" />
              ) : (
                <ActivityPhaseIcon kind={kind} />
              )}
            </span>
            {titledLabel}
          </>
        }
      >
        <div className="zen-phase-body" data-open={open}>
          {open ? (
            <>
              <div ref={setPhaseScroller} className={boundedWindow ? "zen-phase-live" : undefined}>
                <div className="flex min-w-0 flex-col">
                  {headline ? (
                    <div className="zen-phase-step py-1">
                      <AgentMarkdown
                        className={headline.role === "reasoning" ? "agent-reasoning" : undefined}
                        text={headline.text}
                        cwd={cwd}
                        onOpenFile={onOpenFile}
                      />
                    </div>
                  ) : null}
                  <TranscriptVirtualRows listId={`steps:${phase.id}`} rows={stepRows} />
                </div>
              </div>
            </>
          ) : null}
        </div>
      </Disclosure>
      {open && !revealed && !needsAttention && !foldScroller && phase.steps.length > 3 ? (
        boundedWindow ? (
          <Button variant="link" size="xs" motion="none" onClick={() => setFull(true)}>
            {t("Show more")}
          </Button>
        ) : full ? (
          <Button variant="link" size="xs" motion="none" onClick={() => setFull(false)}>
            {t("Show less")}
          </Button>
        ) : null
      ) : null}
    </div>
  );
}

type StepTurn = { wait: number; pace: number };

type StepArrivalState = {
  /** Ids already seen on a previous render: anything in here is history, never arriving again. */
  seen: ReadonlySet<Block["id"]>;
  /** Entrance turns for steps that arrived while this group was open and live. */
  turns: ReadonlyMap<Block["id"], StepTurn>;
  /** Earliest timestamp when the next arriving step may begin its entrance. */
  next: number;
};

/**
 * Advances a group's entrance queue when `steps` or `watching` changes.
 * Returns `prev` unchanged when nothing new arrived and no stale turns remain.
 */
function advanceStepArrivals(
  prev: StepArrivalState,
  groups: readonly Block[][],
  steps: readonly Block[],
  watching: boolean,
): StepArrivalState {
  let hasNewStep = false;
  for (const step of steps) {
    if (!prev.seen.has(step.id)) {
      hasNewStep = true;
      break;
    }
  }
  if (!watching) {
    if (!hasNewStep && prev.turns.size === 0) return prev;
    if (!hasNewStep) return { seen: prev.seen, turns: new Map(), next: prev.next };
    const seen = new Set(prev.seen);
    for (const step of steps) seen.add(step.id);
    return { seen, turns: new Map(), next: prev.next };
  }
  if (!hasNewStep) {
    if (prev.turns.size === 0) return prev;
    const currentIds = new Set(steps.map((step) => step.id));
    let hasStaleTurn = false;
    for (const id of prev.turns.keys()) {
      if (!currentIds.has(id)) {
        hasStaleTurn = true;
        break;
      }
    }
    if (!hasStaleTurn) return prev;
    const turns = new Map<Block["id"], StepTurn>();
    for (const [id, turn] of prev.turns) {
      if (currentIds.has(id)) turns.set(id, turn);
    }
    return { seen: prev.seen, turns, next: prev.next };
  }
  const seen = new Set(prev.seen);
  const turns = new Map<Block["id"], StepTurn>();
  let next = prev.next;
  for (const group of groups) {
    const id = group[0].id;
    if (!seen.has(id)) {
      const now = performance.now();
      const start = Math.max(now, next);
      const wait = start - now;
      const backlog = (STEP_QUEUE_MS - wait) / (STEP_QUEUE_MS - STEP_QUEUE_CALM_MS);
      const pace = Math.max(STEP_ENTRANCE_MIN_MS, STEP_ENTRANCE_MS * Math.min(1, backlog));
      next = start + pace;
      turns.set(id, { wait, pace });
    }
  }
  for (const step of steps) seen.add(step.id);
  return { seen, turns, next };
}

const NOOP_SUBSCRIBE = () => () => {};
const ALWAYS_TRUE = () => true;

/** One-shot timer exposed as an external store so a waiting step advances without an effect. */
function createStepWaitGate(waitMs: number) {
  let ready = waitMs <= 0;
  return {
    subscribe(onStoreChange: () => void) {
      if (ready) return () => {};
      const timer = window.setTimeout(() => {
        ready = true;
        onStoreChange();
      }, waitMs);
      return () => window.clearTimeout(timer);
    },
    getSnapshot() {
      return ready;
    },
  };
}

/**
 * One step of a phase. A step that lands while you watch makes room first
 * (what is below glides down) and only then does the row fade in. One that lands behind others
 * stays out of the layout until its turn. The grid and clipping that does
 * that come off once the row has settled, so nothing inside stays clipped.
 */
function PhaseStep({
  turn: arrival,
  children,
  virtual,
}: {
  /** Set only on the render a step arrives in; later renders drop it. */
  turn?: StepTurn;
  children: ReactNode;
  virtual?: TranscriptVirtualElement;
}) {
  useLocale();
  const [turn] = useState(arrival);
  const [gate] = useState(() => (turn && turn.wait > 0 ? createStepWaitGate(turn.wait) : null));
  const [settled, setSettled] = useState(() => !turn);
  const ready = useSyncExternalStore(
    gate && !settled ? gate.subscribe : NOOP_SUBSCRIBE,
    gate && !settled ? gate.getSnapshot : ALWAYS_TRUE,
    ALWAYS_TRUE,
  );
  const stage = settled ? "settled" : ready ? "entering" : "waiting";

  return (
    <div
      {...virtual}
      className="zen-phase-step"
      style={turn ? ({ "--step-ms": `${Math.round(turn.pace)}ms` } as CSSProperties) : undefined}
      data-waiting={stage === "waiting" || undefined}
      data-entering={stage === "entering" || undefined}
      onAnimationEnd={(e) => {
        // The row's own fade is the last beat; nested rails bubble theirs.
        if (
          e.animationName === "zen-step-in" &&
          (e.target as Element).parentElement === e.currentTarget
        ) {
          setSettled(true);
        }
      }}
    >
      {children}
    </div>
  );
}

export { agentStepBlock } from "../model/agentStepBlocks";

/** Whether the line that titled a group has more in it than the header shows. */
function headlineHasMore(block?: Block): boolean {
  if (!block) return false;
  return block.role === "reasoning" || /\n\s*\n/.test(block.text.trim());
}

/** What the group was for, at a glance: look, change, run, think. */
export function ActivityPhaseIcon({
  kind,
  className = "",
}: {
  kind: ActivityPhaseKind;
  className?: string;
}) {
  useLocale();
  const props = {
    className: `size-3.5 shrink-0 text-(--transcript-ink-chrome) ${className}`,
    strokeWidth: 1.5,
  };
  if (kind === "edit") return <ChatEdit {...props} />;
  if (kind === "research") return <ChatExplore {...props} />;
  if (kind === "run") return <ChatRun {...props} />;
  if (kind === "agent") return <ChatAgent {...props} />;
  if (kind === "think") return null;
  if (kind === "other") return <ChatTool {...props} />;
  return <ChatNote {...props} />;
}

/**
 * One step of the agent's work, whatever that step was: a tool call, a thought,
 * a paragraph. In a phase the rail draws the bullet, so the row drops its own
 * leading icon and leans on the rail instead.
 */
export function ActivityRow({
  block,
  cwd,
  live = false,
  onInspect,
  onApproval,
  onOpenFile,
  onOpenDiff,
}: {
  block: Block;
  cwd?: string;
  live?: boolean;
  /** The reader opened or closed this call's output. */
  onInspect?: (open: boolean) => void;
  onApproval?: (requestId: number, decision: ApprovalDecision) => void;
  onOpenFile?: (path: string) => void;
  onOpenDiff?: (path: string) => void;
}) {
  useLocale();
  if (isThinkingBlock(block)) {
    return <ActivityThinkingRow block={block} cwd={cwd} expandable onOpenFile={onOpenFile} />;
  }
  if (block.interjection) {
    return <ActivityInterjectionRow block={block} />;
  }
  if (block.role === "system") {
    return <ActivityStatusRow block={block} />;
  }
  if (isProseBlock(block)) {
    return <ActivityNoteRow block={block} cwd={cwd} expandable onOpenFile={onOpenFile} />;
  }
  // Only a settled turn routes a delegated run here; live turns pin the row
  // outside the trail. Either way it is the same row, so it still opens onto
  // the agent's own work.
  if (isSubagentBlock(block)) {
    return (
      <SubagentRow
        block={block}
        cwd={cwd}
        live={live}
        onOpenFile={onOpenFile}
        onOpenDiff={onOpenDiff}
      />
    );
  }
  return (
    <ActivityToolRow
      block={block}
      cwd={cwd}
      live={live}
      onInspect={onInspect}
      onApproval={onApproval}
      onOpenFile={onOpenFile}
      onOpenDiff={onOpenDiff}
    />
  );
}

/** A status row folded into the trail: one muted line, nothing to open. */
function ActivityStatusRow({ block }: { block: Block }) {
  const format = useFormat();
  const startedAt = block.statusRunningSince;
  const running = startedAt != null;
  // Idle (paused) once the row settles, so a finished row keeps no ticker.
  const elapsedMs = useElapsedFrom(startedAt, !running);
  const elapsed = running ? format.formatElapsed(elapsedMs) : null;
  // A running row reads like every other live row: a still icon, the label under the shared sweep.
  if (running) {
    return (
      <div className="flex min-w-0 items-center gap-1.5 py-1">
        <CircleDot className="icon-sm shrink-0" tone="secondary" />
        <OverflowTooltip label={block.text.trim()}>
          <span className="flex min-w-0 flex-1 font-sans">
            <WorkingIndicator
              className="min-w-0 flex-1"
              text={{ size: "body" }}
              truncate
              glyph={false}
            >
              {block.text.trim()}
            </WorkingIndicator>
          </span>
        </OverflowTooltip>
        <span className="shrink-0 whitespace-nowrap text-ui-caption text-(--transcript-ink-chrome) tabular-nums">
          {elapsed}
        </span>
      </div>
    );
  }
  return (
    <div className="flex min-w-0 items-center gap-1.5 py-1">
      <OverflowTooltip label={block.text.trim()}>
        <span
          className={`min-w-0 flex-1 truncate font-sans text-ui-body ${block.notice === "interrupt" ? "font-medium text-(--ui-tone-danger-fg)" : "text-(--transcript-ink-chrome)"}`}
        >
          {block.text.trim()}
        </span>
      </OverflowTooltip>
      {elapsed ? (
        <span className="shrink-0 whitespace-nowrap text-ui-caption text-(--transcript-ink-chrome) tabular-nums">
          {elapsed}
        </span>
      ) : null}
    </div>
  );
}

/**
 * An interjection inside the work trail: one compact line naming where it came
 * from and what it said. It opens on a click, so folding the work never costs
 * you a note you wanted to read.
 */
function ActivityInterjectionRow({ block }: { block: Block }) {
  const t = useT();
  const [open, setOpen] = useRetainedDisclosure<boolean>(
    `ActivityInterjectionRow:${block.id}`,
    false,
  );
  const meta = block.interjection;
  if (!meta) return null;
  const chrome = interjectionChrome(meta, t);
  const summary = proseSummary(block.text);
  const label = (
    <span className="min-w-0 flex-1 truncate font-sans text-ui-body">
      <span className="text-(--transcript-ink-chrome)">{chrome.label}</span>
      {chrome.severityText ? (
        <Badge
          size="xs"
          appearance="subtle"
          tone={INTERJECTION_TONE[meta.severity ?? "nit"]}
          className="ms-1.5 align-middle"
        >
          {chrome.severityText}
        </Badge>
      ) : null}
      {summary ? (
        <span className="text-(--transcript-ink-chrome)">
          {" · "}
          {summary}
        </span>
      ) : null}
    </span>
  );

  if (!block.text.trim()) {
    return (
      <div
        aria-label={t("{p0} note", { p0: chrome.label })}
        className="flex min-w-0 items-center gap-1.5 py-1"
      >
        {label}
      </div>
    );
  }

  return (
    <Disclosure
      variant="step"
      chevron="end"
      className="transcript-step"
      open={open}
      onOpenChange={setOpen}
      summaryLabel={
        open ? t("Hide the {p0} note", { p0: chrome.label }) : `${chrome.label}: ${summary}`
      }
      summary={label}
    >
      {open ? (
        <div className="min-w-0 px-2 pb-2">
          <pre className={INTERJECTION_BODY}>{block.text}</pre>
        </div>
      ) : null}
    </Disclosure>
  );
}

/**
 * The line that keeps a long think from reading as a stall. Opening the fold
 * around it does not open the thought itself — reasoning is only ever read on
 * purpose, one line until you ask for it.
 */
export function ActivityThinkingRow({
  block,
  cwd,
  expandable = false,
  bare = false,
  onOpenFile,
}: {
  block: Block;
  cwd?: string;
  expandable?: boolean;
  bare?: boolean;
  onOpenFile?: (path: string) => void;
}) {
  const t = useT();
  const [open, setOpen] = useRetainedDisclosure<boolean>(`ActivityThinkingRow:${block.id}`, false);
  // A finished thought is past: only reasoning still streaming in reads as thinking.
  const idle = block.streaming ? t("Thinking…") : t("Thought");
  const text = open ? idle : proseSummary(block.text) || idle;
  // While reasoning streams in, the line itself carries the shared sweep. Brain, as on the
  // turn's activity line, so thinking wears one mark wherever it shows.
  const icon = bare ? null : (
    <Brain className="icon-sm shrink-0 text-(--transcript-ink-chrome)" strokeWidth={1.5} />
  );
  const label = block.streaming ? (
    <WorkingIndicator
      className="min-w-0 flex-1"
      text={{ size: "body", weight: "regular" }}
      truncate
      glyph={false}
    >
      {text}
    </WorkingIndicator>
  ) : (
    <span className="min-w-0 flex-1 truncate font-sans text-ui-body font-normal text-(--transcript-ink-chrome)">
      {text}
    </span>
  );

  if (!expandable) {
    return (
      <div
        aria-label={t("Thinking: {p0}", { p0: text })}
        className="flex min-w-0 items-center gap-1.5 py-1"
      >
        {icon}
        {label}
      </div>
    );
  }

  return (
    <Disclosure
      variant="step"
      chevron="end"
      className="transcript-step"
      open={open}
      onOpenChange={setOpen}
      summaryLabel={open ? t("Hide thinking") : t("Show thinking: {p0}", { p0: text })}
      summary={
        <>
          {icon}
          {label}
        </>
      }
    >
      {open ? (
        <div className={`min-w-0 pe-2 pb-2 ${bare ? "ps-2" : "transcript-step-body"}`}>
          <AgentMarkdown
            className="agent-reasoning"
            text={block.text}
            cwd={cwd}
            onOpenFile={onOpenFile}
          />
        </div>
      ) : null}
    </Disclosure>
  );
}

/**
 * A line the agent wrote mid-run, kept to one line. It opens on click, so
 * folding the work never costs you a paragraph you wanted to read.
 */
function ActivityNoteRow({
  block,
  cwd,
  bare = false,
  expandable = false,
  onOpenFile,
}: {
  block: Block;
  cwd?: string;
  bare?: boolean;
  expandable?: boolean;
  onOpenFile?: (path: string) => void;
}) {
  const t = useT();
  const [open, setOpen] = useRetainedDisclosure<boolean>(`ActivityNoteRow:${block.id}`, false);
  const text = proseSummary(block.text);
  // Closed, the note is cut to two lines: any match in it may be out of sight.
  useOpenForSearch(block.id, () => setOpen(true), { shown: "", hidden: [block.text] });
  const icon = bare ? null : (
    <ChatNote className="icon-sm shrink-0 text-(--transcript-ink-chrome)" strokeWidth={1.5} />
  );

  if (!expandable) {
    return (
      <div
        aria-label={t("Agent said: {p0}", { p0: text })}
        className="flex min-w-0 items-center gap-1.5 py-1"
      >
        {icon}
        <span className="line-clamp-2 min-w-0 flex-1 font-sans text-ui-body font-normal text-(--transcript-ink-chrome)">
          {text}
        </span>
      </div>
    );
  }

  return (
    <Disclosure
      variant="step"
      chevron="end"
      className="transcript-step"
      open={open}
      onOpenChange={setOpen}
      summaryLabel={open ? t("Hide the full note") : t("Agent said: {p0}", { p0: text })}
      summary={
        <>
          {icon}
          <span className="line-clamp-2 min-w-0 flex-1 text-start font-sans text-ui-body font-normal text-(--transcript-ink-chrome)">
            {text}
          </span>
        </>
      }
    >
      {open ? (
        <div className="min-w-0 transcript-step-body pe-2 pb-2">
          <AgentMarkdown text={block.text} cwd={cwd} onOpenFile={onOpenFile} />
        </div>
      ) : null}
    </Disclosure>
  );
}

/** The verb of a file or search call: present while it runs, past once it is done. */
function toolActionText(
  translate: ReturnType<typeof useT>,
  action: string,
  working: boolean,
): string {
  switch (action) {
    case "Read":
      // "Read" itself names an access mode elsewhere, which other languages word differently.
      return working ? translate("Reading") : translate("Read (done)");
    case "Find":
      return working ? translate("Searching") : translate("Searched");
    case "Skill":
      return translate("Skill");
    case "List":
      return working ? translate("Listing") : translate("Listed");
    case "Edit":
      return working ? translate("Editing") : translate("Edited");
    case "Write":
      return working ? translate("Editing") : translate("Wrote");
    default:
      return action;
  }
}

/** How long a closing row's body stays mounted so the shared Disclosure collapse (standard motion duration) can play. */
const DISCLOSURE_CLOSE_MS = 200;

/** The collapse only plays where the stylesheet animates it; elsewhere the body unmounts at once. */
function closeIsAnimated(): boolean {
  return (
    typeof CSS !== "undefined" &&
    CSS.supports("interpolate-size", "allow-keywords") &&
    window.matchMedia("(prefers-reduced-motion: no-preference)").matches
  );
}

/**
 * Whether a disclosure body is mounted: while open, and for the length of the close transition
 * afterwards. Closed rows keep nothing mounted, so long transcripts stay cheap.
 */
function useClosingMount(open: boolean): boolean {
  const [lingering, setLingering] = useState(false);
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    setLingering(!open && closeIsAnimated());
  }
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- timer that ends the lingering mount after the CSS collapse; cleared on reopen and unmount
  useEffect(() => {
    if (!lingering) return;
    const timer = window.setTimeout(() => setLingering(false), DISCLOSURE_CLOSE_MS);
    return () => window.clearTimeout(timer);
  }, [lingering]);
  return open || lingering;
}

function ActivityToolRow({
  block,
  cwd,
  live = false,
  bare = false,
  onInspect,
  onApproval,
  onOpenFile,
  onOpenDiff,
}: {
  block: Block;
  cwd?: string;
  live?: boolean;
  bare?: boolean;
  onInspect?: (open: boolean) => void;
  onApproval?: (requestId: number, decision: ApprovalDecision) => void;
  onOpenFile?: (path: string) => void;
  onOpenDiff?: (path: string) => void;
}) {
  const t = useT();
  const [errorOpen, setErrorOpen] = useRetainedDisclosure<boolean>(
    `ActivityToolRow:${block.id}`,
    false,
  );
  const appCall = bycodaToolCall(block);
  const wait = pendingAgentWait(block);
  const label = wait
    ? wait.runIds.length === 1
      ? t("Subagent")
      : t("{p0} subagents", { p0: wait.runIds.length })
    : toolCallLabel(block, cwd);
  useOpenForSearch(block.id, () => setErrorOpen(true), toolSearchText(block, label));
  const state = toolCallState(block);
  const pending = needsApproval(block);
  const errorDetail = !pending && state === "rejected" ? block.tool?.detail?.trim() : undefined;
  const hasResult = !pending && hasToolInspection(block);
  const command =
    block.tool?.preview?.kind === "shell" ||
    isExecuteTool(block.tool?.kind, block.text || block.tool?.title);
  const bodyMounted = useClosingMount(errorOpen);
  if (appCall) {
    return <BycodaCallRow block={block} call={appCall} live={live} onApproval={onApproval} />;
  }
  const sessionWrite = sessionWriteCall(block);
  if (sessionWrite) {
    return <SessionWriteCallRow block={block} call={sessionWrite} live={live} bare={bare} />;
  }
  const mcpExecute = mcpExecuteCall(block);
  if (mcpExecute) {
    return <McpExecuteCallRow block={block} call={mcpExecute} live={live} bare={bare} />;
  }
  // A web search reads as its own pill and source cards; a failed or waiting one stays a plain row.
  if (isWebSearchBlock(block) && !pending && state !== "rejected") {
    return <WebSearchRow block={block} working={live && state === "pending"} />;
  }
  const summary = wait ? (
    <span className="flex min-w-0 flex-1 items-center gap-2 font-sans">
      <Text size="body" tone="secondary" truncate>
        {label}
      </Text>
      {live ? (
        <WorkingIndicator text={{ size: "caption" }} glyph={false}>
          {t("Waiting")}
        </WorkingIndicator>
      ) : (
        <Text size="caption" tone="muted">
          {t("Waiting")}
        </Text>
      )}
    </span>
  ) : (
    <ToolCallSummary
      label={label}
      command={command}
      preview={block.tool?.preview}
      cwd={cwd}
      chip={bare}
      status={state}
      working={live && state === "pending" && !pending}
      onOpenFile={onOpenFile}
      onOpenDiff={onOpenDiff}
    />
  );

  const editCounts = editLineCounts(block.tool?.preview);
  const rowContent = (
    <span className="flex min-w-0 flex-1 items-center gap-1.5">
      {wait ? (
        <WaitProviders runIds={wait.runIds} bare={bare} />
      ) : bare ? null : (
        <ActivityToolIcon
          block={block}
          label={label}
          state={state}
          stopped={isStoppedBlock(block)}
          waiting={pending}
        />
      )}
      {summary}
      {pending ? null : <ToolCallResult state={state} stopped={isStoppedBlock(block)} />}
      {hasResult && block.tool?.preview?.kind === "write" && !errorDetail ? (
        editCounts ? (
          <DiffStat
            additions={editCounts.additions}
            deletions={editCounts.deletions}
            size="caption"
            className="shrink-0"
          />
        ) : (
          <span className="shrink-0 text-ui-caption text-(--transcript-ink-faint)">
            {t("Changes")}
          </span>
        )
      ) : null}
    </span>
  );

  // Every row shares one height and inset, so the trail keeps a single rhythm
  // whether or not a row can open.
  return (
    <div className="transcript-tool-row flex min-w-0 flex-col">
      {hasResult ? (
        <Disclosure
          variant="step"
          chevron="end"
          open={errorOpen}
          onOpenChange={(next) => {
            setErrorOpen(next);
            onInspect?.(next);
          }}
          summaryLabel={
            errorOpen
              ? errorDetail
                ? t("Hide error details for {p2}", { p2: label })
                : t("Hide output for {p2}", { p2: label })
              : errorDetail
                ? t("Show error details for {p2}", { p2: label })
                : block.tool?.preview?.kind === "write"
                  ? t("Show changes for {p2}", { p2: label })
                  : t("Show output for {p2}", { p2: label })
          }
          summary={rowContent}
        >
          {bodyMounted ? (
            <div className={`min-w-0 pt-1 pb-2 pe-2 ${bare ? "ps-2" : "transcript-step-body"}`}>
              {wait ? (
                <WaitDetails block={block} seconds={wait.timeoutSeconds} />
              ) : (
                <ToolInspectionPanel block={block} active={errorOpen} />
              )}
            </div>
          ) : null}
        </Disclosure>
      ) : (
        <Disclosure
          variant="step"
          collapsible={false}
          summaryLabel={t("Tool call: {p0}", { p0: label })}
          summary={rowContent}
        />
      )}
      {pending ? (
        <div className="px-2">
          <ApprovalControls block={block} onApproval={onApproval} />
        </div>
      ) : null}
      {errorDetail && !errorOpen ? (
        <p
          className={`m-0 line-clamp-2 min-w-0 break-words pb-1.5 font-mono text-ui-caption text-(--transcript-ink-chrome) ${bare ? "px-2" : "transcript-step-body pe-2"}`}
        >
          {errorSummaryLine(errorDetail)}
        </p>
      ) : null}
    </div>
  );
}

/** What Find can match in a tool row: its one-line label, and the body it keeps closed. */
function toolSearchText(block: Block, shown: string) {
  return {
    shown,
    hidden: [
      block.text,
      block.tool?.detail,
      block.tool?.preview?.title,
      block.tool?.preview?.output,
    ],
  };
}

/** `+N −M` for an edit row: the preview's own counts, else counted from its changed lines. */
function editLineCounts(
  preview?: ToolPreview,
): { additions: number; deletions: number } | undefined {
  if (!preview) return undefined;
  const additions =
    preview.additions ?? preview.lines?.filter((line) => line.kind === "add").length ?? 0;
  const deletions =
    preview.deletions ?? preview.lines?.filter((line) => line.kind === "del").length ?? 0;
  return additions > 0 || deletions > 0 ? { additions, deletions } : undefined;
}

/** First readable line of a failure; full output stays in the inspection panel. */
function errorSummaryLine(detail: string): string {
  return stripAnsi(detail).trim().split("\n", 1)[0]!.trim();
}

function BycodaMark({ className = "size-4" }: { className?: string }) {
  useLocale();
  return <BrandMark className={`shrink-0 ${className}`} />;
}

/** Bycoda commands keep both successful results and failures available on demand. */
function BycodaCallRow({
  block,
  call,
  live = false,
  onApproval,
}: {
  block: Block;
  call: BycodaToolCall;
  live?: boolean;
  onApproval?: (requestId: number, decision: ApprovalDecision) => void;
}) {
  const t = useT();
  const state = toolCallState(block);
  const [errorOpen, setErrorOpen] = useRetainedDisclosure<boolean>(
    `BycodaCallRow:${block.id}`,
    false,
  );
  const bodyMounted = useClosingMount(errorOpen);
  const pendingApproval = needsApproval(block);
  const hasResult = !pendingApproval && hasToolInspection(block);
  const hasError = state === "rejected" && hasResult;
  const command = `${PRODUCT_IDENTITY.displayName} app ${call.action}`;
  useOpenForSearch(block.id, () => setErrorOpen(true), toolSearchText(block, command));
  const verb = pendingApproval
    ? approvalTitle(block, t)
    : state === "pending"
      ? t("Running")
      : t("Ran");
  const summary = (
    <span className="flex min-w-0 flex-1 items-center gap-1.5">
      {live && state === "pending" && !pendingApproval ? (
        <WorkingIndicator className="shrink-0 font-sans" text={{ size: "body" }} glyph={false}>
          {verb}
        </WorkingIndicator>
      ) : (
        <span className="shrink-0 font-sans text-ui-body text-(--transcript-ink-chrome)">
          {verb}
        </span>
      )}
      <span className="flex min-w-0 flex-1 items-center gap-1 font-mono text-ui-secondary text-(--transcript-tool-ink)">
        <BycodaMark className="size-3.5" />
        <OverflowTooltip label={command}>
          <span className="min-w-0 truncate">{command}</span>
        </OverflowTooltip>
      </span>
      <ToolCallResult state={state} stopped={isStoppedBlock(block)} />
    </span>
  );
  return (
    <div data-bycoda-tool-call={call.action} className="transcript-tool-row min-w-0">
      {hasResult ? (
        <Disclosure
          variant="step"
          chevron="end"
          open={errorOpen}
          onOpenChange={setErrorOpen}
          summaryLabel={
            hasError
              ? errorOpen
                ? t("Hide error details for {p1}: {p2}", {
                    p1: PRODUCT_IDENTITY.displayName,
                    p2: call.label,
                  })
                : t("Show error details for {p1}: {p2}", {
                    p1: PRODUCT_IDENTITY.displayName,
                    p2: call.label,
                  })
              : errorOpen
                ? t("Hide output for {p1}: {p2}", {
                    p1: PRODUCT_IDENTITY.displayName,
                    p2: call.label,
                  })
                : t("Show output for {p1}: {p2}", {
                    p1: PRODUCT_IDENTITY.displayName,
                    p2: call.label,
                  })
          }
          summary={summary}
        >
          {bodyMounted ? (
            <div className="min-w-0 px-2 pt-1 pb-2">
              <ToolInspectionPanel block={block} active={errorOpen} />
            </div>
          ) : null}
        </Disclosure>
      ) : (
        <Disclosure variant="step" collapsible={false} summary={summary} />
      )}
      {hasError && block.tool?.detail?.trim() ? (
        <p className="m-0 line-clamp-2 min-w-0 break-words px-2 pb-1.5 font-mono text-ui-caption text-(--transcript-ink-chrome)">
          {errorSummaryLine(block.tool.detail)}
        </p>
      ) : null}
      {pendingApproval ? (
        <div className="px-2">
          <ApprovalControls block={block} onApproval={onApproval} />
        </div>
      ) : null}
    </div>
  );
}

function WaitProviders({ runIds, bare }: { runIds: string[]; bare: boolean }) {
  const parent = useContext(DelegatedRunOwner);
  const agents = useShellSessionsSelector(
    (sessions) => {
      if (!parent) return [];
      const byRun = new Map(
        delegatedChildren(sessions, parent).map((child) => [
          delegationParentOf(child)?.runId,
          child,
        ]),
      );
      return runIds.map((blockId) => {
        const child = byRun.get(blockId);
        return {
          blockId,
          harness: child?.runningModelTarget?.harness ?? child?.harness,
          model: child?.runningModelTarget?.model || child?.model,
          status: child ? delegatedStatus(child) : undefined,
        };
      });
    },
    (a, b) =>
      a.length === b.length &&
      a.every(
        (agent, i) =>
          agent.blockId === b[i].blockId &&
          agent.harness === b[i].harness &&
          agent.model === b[i].model &&
          agent.status === b[i].status,
      ),
  );
  if (!agents.some((agent) => agent.harness))
    return bare ? null : <ChatAgent className="icon-sm shrink-0" tone="secondary" aria-hidden />;
  return <SubagentAvatarStack agents={agents} />;
}

function WaitDetails({ block, seconds }: { block: Block; seconds?: number }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <>
      {seconds ? (
        <Text as="div" size="caption" tone="secondary">
          {t("Time limit")} ·{" "}
          {seconds % 60 === 0 ? t("{p0} min", { p0: seconds / 60 }) : t("{p0}s", { p0: seconds })}
        </Text>
      ) : null}
      <Disclosure
        variant="compact"
        open={open}
        onOpenChange={setOpen}
        summary={t("Technical details")}
      >
        {open ? <ToolInspectionPanel block={block} /> : null}
      </Disclosure>
    </>
  );
}

/** A step's lead mark: how it ended once it is over, what it is while it runs or waits. */
function ActivityToolIcon({
  block,
  label,
  state,
  stopped,
  waiting,
}: {
  block: Block;
  label: string;
  state: ToolCallState;
  stopped: boolean;
  /** Waits on the reader's approval, so it has no outcome yet. */
  waiting: boolean;
}) {
  useLocale();
  const preview = block.tool?.preview;
  const kind = block.tool?.kind?.toLowerCase();
  const props = {
    className: "icon-sm shrink-0 text-(--transcript-ink-chrome)",
    strokeWidth: 1.5,
  };
  if (!waiting) {
    if (state === "rejected")
      return <X {...props} className="icon-sm shrink-0 text-(--ui-tone-danger-fg)" />;
    if (stopped) return <Square {...props} />;
    if (state === "accepted") return <Check {...props} />;
  }
  if (preview?.kind === "write" || isEditTool(kind, label, preview)) {
    return <ChatEdit {...props} />;
  }
  if (preview?.kind === "read" || /^read\b/i.test(label) || isReadTool(kind, label, preview)) {
    return <Eye {...props} />;
  }
  if (
    preview?.kind === "search" ||
    /^(?:find|search|grep|glob|list)\b/i.test(label) ||
    isSearchTool(kind, label, preview)
  ) {
    return <Search {...props} />;
  }
  if (kind === "execute" || kind === "shell" || (preview?.kind === "shell" && kind !== "other")) {
    return <Terminal {...props} />;
  }
  if (state === "pending") {
    return <ChatPending className="icon-sm shrink-0" tone="secondary" strokeWidth={1.5} />;
  }
  return <Wrench {...props} />;
}

/** How a call ended, in a word at the row's end. Running and success add nothing. */
function ToolCallResult({ state, stopped = false }: { state: ToolCallState; stopped?: boolean }) {
  const t = useT();
  // A call cut short on purpose settles as accepted, so mark it instead of reading as done.
  if (stopped && state !== "rejected") {
    return (
      <span className="shrink-0 font-sans text-ui-caption text-(--transcript-ink-chrome)">
        {t("Stopped by you")}
      </span>
    );
  }
  if (state === "rejected") {
    return (
      <span className="shrink-0 font-sans text-ui-caption text-(--ui-tone-danger-fg)">
        {t("Failed")}
      </span>
    );
  }
  return null;
}

type Translator = typeof t;

export function formatWorkingDuration(
  t: Translator,
  format: Pick<BoundFormat, "formatElapsed">,
  elapsedMs: number | null,
  modelName?: string,
  done = false,
): string {
  const who = modelName?.trim();
  const elapsed = format.formatElapsed(elapsedMs);
  if (elapsed == null) {
    if (done) return who ? t("{p0} worked", { p0: who }) : t("Worked");
    return who ? t("{p0} working…", { p0: who }) : t("Working…");
  }
  if (done)
    return who
      ? t("{p0} worked for {p1}", { p0: who, p1: elapsed })
      : t("Worked for {p0}", { p0: elapsed });
  return who
    ? t("{p0} working for {p1}", { p0: who, p1: elapsed })
    : t("Working for {p0}", { p0: elapsed });
}

export function ToolCall({
  block,
  cwd,
  onApproval,
  onOpenFile,
  onOpenDiff,
  embedded,
}: {
  block: Block;
  cwd?: string;
  onApproval?: (requestId: number, decision: ApprovalDecision) => void;
  onOpenFile?: (path: string) => void;
  onOpenDiff?: (path: string) => void;
  embedded?: boolean;
}) {
  const preview = block.tool?.preview;
  const label = toolCallLabel(block, cwd);
  const state = toolCallState(block);
  const frame = embedded ? "py-0.5" : "px-4 py-1";
  const pending = needsApproval(block);
  const editTool = isEditTool(block.tool?.kind, block.text || block.tool?.title, preview);

  // A pending edit shows its proposed change; every other step is one row.
  if (pending && editTool && !bycodaToolCall(block)) {
    return (
      <div className={frame}>
        <FilePreview
          preview={preview ?? stubFilePreview(block.tool?.kind, label)}
          status={state}
          cwd={cwd}
          onOpenFile={onOpenDiff ?? onOpenFile}
        />
        <ApprovalControls block={block} onApproval={onApproval} />
      </div>
    );
  }
  if (!bycodaToolCall(block) && isIncompleteTool(block, label, state)) return null;
  return (
    <div className={frame}>
      <ActivityToolRow
        block={block}
        cwd={cwd}
        onApproval={onApproval}
        onOpenFile={onOpenFile}
        onOpenDiff={onOpenDiff}
      />
    </div>
  );
}

/** An MCP tool call: the tool in the value ink, its server a step back in the chrome ink. */
function McpCallText({ call }: { call: { tool: string; server: string } }) {
  return (
    <>
      <span className="text-(--transcript-tool-ink)">{call.tool}</span>{" "}
      <span className="text-(--transcript-ink-chrome)">{call.server}</span>
    </>
  );
}

function ToolCallSummary({
  label,
  command,
  preview,
  cwd,
  onOpenFile,
  onOpenDiff,
  interactive = true,
  chip = false,
  status = "accepted",
  working = false,
}: {
  label: string;
  command: boolean;
  preview?: ToolPreview;
  cwd?: string;
  onOpenFile?: (path: string) => void;
  onOpenDiff?: (path: string) => void;
  interactive?: boolean;
  /** Sets the file off in a chip, for rows that lean on a rail for structure. */
  chip?: boolean;
  status?: ToolCallState;
  /** The call is running in the live turn: its words carry the shared sweep. */
  working?: boolean;
}) {
  const t = useT();
  const { action, target, fileName, filePath, isFile, previewMatchesFile } = useToolCallDisplay(
    label,
    preview,
    cwd,
  );
  // An MCP call reads as its tool in words with the server after it; the raw id and arguments stay in the tooltip and details.
  const mcp = command ? undefined : mcpToolDisplay(label);
  // A running command or search reads as one live line: verb and command sweep together.
  if (working && (!action || !target || !isFile)) {
    const summary = (
      <span className="flex min-w-0 flex-1 font-sans">
        <WorkingIndicator className="min-w-0 flex-1" text={{ size: "body" }} truncate glyph={false}>
          {action && target ? (
            <>
              {toolActionText(t, action, true)}{" "}
              <span className="font-mono text-ui-secondary">{target}</span>
            </>
          ) : (
            <>
              {command ? <>{t("Running")} </> : null}
              {mcp ? (
                <McpCallText call={mcp} />
              ) : (
                <span className="font-mono text-ui-secondary">{label}</span>
              )}
            </>
          )}
        </WorkingIndicator>
      </span>
    );
    return command ? summary : <OverflowTooltip label={label}>{summary}</OverflowTooltip>;
  }
  if (!action || !target) {
    const summary = mcp ? (
      <span className="min-w-0 flex-1 truncate font-sans">
        <McpCallText call={mcp} />
      </span>
    ) : (
      <span className="min-w-0 flex-1 truncate font-mono text-ui-secondary text-(--transcript-tool-ink)">
        {label}
      </span>
    );
    return command ? summary : <OverflowTooltip label={label}>{summary}</OverflowTooltip>;
  }
  const openFile =
    action === "Edit" || action === "Write" ? (onOpenDiff ?? onOpenFile) : onOpenFile;
  const canOpen = interactive && !!openFile && !!filePath;
  const canPreview =
    interactive &&
    preview?.kind === "write" &&
    previewMatchesFile &&
    (preview.contentOnly || preview.lines?.some((line) => line.kind !== "context"));
  // The verb is chrome; the file, query or command it acted on is what a reader scans for.
  const toolTone = "text-(--transcript-tool-ink)";

  return (
    <span className="flex min-w-0 flex-1 items-center gap-1.5 font-mono text-ui-secondary">
      {working ? (
        <WorkingIndicator className="shrink-0 font-sans" text={{ size: "body" }} glyph={false}>
          {toolActionText(t, action, true)}
        </WorkingIndicator>
      ) : (
        <span className="shrink-0 font-sans text-ui-body text-(--transcript-ink-chrome)">
          {toolActionText(t, action, false)}
        </span>
      )}
      {isFile ? (
        canPreview ? (
          <ToolDiffPreview
            preview={preview}
            label={target}
            status={status}
            cwd={cwd}
            onOpen={openFile && filePath ? () => openFile(filePath) : undefined}
            onOpenFile={onOpenFile}
            // The chip hugs its path: the rest of the row stays the disclosure's toggle.
            className={`-my-0.5 flex min-w-0 max-w-full cursor-pointer items-center gap-1 rounded py-0.5 text-start hover:text-(--ui-tone-info-fg) ${toolTone}`}
          >
            <FileTypeIcon name={fileName} isDir={false} />
            <span className="min-w-0 truncate">{target}</span>
          </ToolDiffPreview>
        ) : canOpen ? (
          <Button
            motion="none"
            size="xs"
            controlHeight="content"
            padding={{ inline: "xs", block: "none" }}
            className="-ms-1 w-auto min-w-0 max-w-full text-start"
            variant="item"
            type="button"
            tooltip={target}
            tooltipWhen="overflow"
            onClick={(event) => {
              event.stopPropagation();
              openFile?.(filePath);
            }}
          >
            <FileTypeIcon name={fileName} isDir={action === "List"} />
            <span className="min-w-0 truncate">{target}</span>
          </Button>
        ) : (
          <OverflowTooltip label={target}>
            <span
              className={`flex min-w-0 items-center gap-1 ${
                chip ? `max-w-full ${toolTone}` : `flex-1 ${toolTone}`
              }`}
            >
              <FileTypeIcon name={fileName} isDir={action === "List"} />
              <span className="min-w-0 truncate">{target}</span>
            </span>
          </OverflowTooltip>
        )
      ) : (
        <OverflowTooltip label={target}>
          {preview?.kind === "search" ? (
            // The query is plain text in the value ink, so a search reads as a question asked, not a command run.
            <span className="flex min-w-0 flex-1">
              <span className={`min-w-0 max-w-full truncate font-sans text-ui-body ${toolTone}`}>
                {target}
              </span>
            </span>
          ) : (
            <span className={`flex min-w-0 flex-1 items-center gap-1.5 ${toolTone}`}>
              <span className="min-w-0 truncate">{target}</span>
            </span>
          )}
        </OverflowTooltip>
      )}
    </span>
  );
}

function ApprovalControls({
  block,
  onApproval,
}: {
  block: Block;
  onApproval?: (requestId: number, decision: ApprovalDecision) => void;
}) {
  const context = useApprovalDecisionContext();
  const approval = block.approval;
  if (!approval || approval.decided || !onApproval) return null;
  if (!context) return <ApprovalContextUnavailable />;
  return <ConnectedApprovalControls block={block} context={context} />;
}

function ApprovalContextUnavailable() {
  const t = useT();
  return (
    <Text size="caption" tone="secondary">
      {t("Open this request in its conversation to respond.")}
    </Text>
  );
}

function ConnectedApprovalControls({
  block,
  context,
}: {
  block: Block;
  context: NonNullable<ReturnType<typeof useApprovalDecisionContext>>;
}) {
  const t = useT();
  const decision = useApprovalDecisionControl(
    context.session,
    block.approval!.requestId,
    context.dispatch,
    block,
  );
  const cardRef = useReportApprovalCardOnScreen<HTMLElement>(
    context.session.id,
    block.approval!.requestId,
  );
  // A bare MCP tool id reads as words with its server beside it; the exact id stays in the tooltip.
  const detail = approvalDetail(block);
  const mcp = mcpToolDisplay(detail);
  return (
    <Surface
      ref={cardRef}
      as="div"
      variant="card"
      frame="card"
      radius="card"
      padding="sm"
      className="mt-1.5 min-w-0"
    >
      <ApprovalRequest
        title={mcp ? t("Allow {p0}?", { p0: mcp.tool }) : approvalTitle(block, t)}
        path={context.session.cwd}
        scope={decision.sessionAction ? undefined : t("This request only")}
        actions={decision.sessionAction ? [decision.sessionAction] : undefined}
        detail={detail}
        summary={
          mcp ? (
            <OverflowTooltip label={detail}>
              <Text as="div" size="caption" tone="secondary" truncate>
                {mcp.server}
              </Text>
            </OverflowTooltip>
          ) : undefined
        }
        details={
          approvalHasInspection(block, detail)
            ? { label: t("Details"), content: <ToolInspectionPanel block={block} /> }
            : undefined
        }
        allow={{
          label: t("Allow"),
          pending:
            decision.pending && !decision.allowForSessionPending && decision.decision === "allow",
          disabled: decision.blocked,
          onClick: () => void decision.decide("allow"),
        }}
        deny={{
          label: t("Deny"),
          pending: decision.pending && decision.decision === "deny",
          disabled: decision.blocked,
          onClick: () => void decision.decide("deny"),
        }}
      />
      {decision.feedback ? (
        decision.danger ? (
          <InlineError>{decision.feedback}</InlineError>
        ) : (
          <InlineMessage tone="neutral" live="polite" className="mt-1.5">
            {decision.feedback}
          </InlineMessage>
        )
      ) : null}
    </Surface>
  );
}

export function HandoffDivider({
  block,
  model,
  embedded = false,
}: {
  block: Block;
  /** The model of the message that followed the switch, once it was sent. */
  model?: Block["turnModel"];
  /** True when the parent surface already provides the horizontal gutter. */
  embedded?: boolean;
}) {
  const t = useT();
  const gutter = embedded ? "" : "px-4 ";
  const meta = block.handoff;
  const phase = useSyncExternalStore(
    subscribeHandoffPhase,
    () => (meta ? handoffPhaseOf(meta.from) : undefined),
    () => undefined,
  );
  const catalogName = useModelDisplayName(model?.id ?? "", model?.harness);
  if (!meta) return null;

  // A failed switch is one failure notice, not a divider: the transcript hides this block when the
  // failed prompt's own notice follows, so it only shows for a history that has no such notice.
  if (meta.status === "failed") {
    return (
      <div className={`${gutter}py-2`}>
        <SessionErrorNotice text={meta.error ?? t("The last turn failed")} />
      </div>
    );
  }

  const preparing = meta.status === "preparing";
  const cancelled = meta.status === "cancelled";
  const terminal = cancelled;
  // The name recorded at the switch wins: an alias such as `opus` may mean a newer model today.
  const recorded = model && !model.id.endsWith(model.name) ? model.name : catalogName;
  const modelName =
    model?.harness === meta.to && recorded ? modelNameBesideIcon(recorded) : undefined;
  const label = preparing
    ? phase === "summarizing"
      ? t("Asking {p0} for a summary…", { p0: HARNESS_TITLE[meta.from] })
      : phase === "stopping"
        ? t("Stopping {p0}…", { p0: HARNESS_TITLE[meta.from] })
        : t("Preparing a handoff")
    : terminal
      ? `${HARNESS_TITLE[meta.to]} · ${t("Cancelled")}`
      : (modelName ?? HARNESS_TITLE[meta.to]);

  return (
    <div className={`${gutter}py-2`}>
      <div className="flex items-center justify-center">
        <div
          role={terminal ? "status" : "separator"}
          aria-label={
            preparing
              ? t("Preparing a handoff to {p0}", { p0: HARNESS_TITLE[meta.to] })
              : terminal
                ? `${t("Handoff")} · ${label}`
                : t("Continued with {p0}", {
                    p0: modelName ? `${HARNESS_TITLE[meta.to]}, ${modelName}` : label,
                  })
          }
          className={`flex max-w-[min(100%,20rem)] items-center gap-1.5 px-1.5 font-sans text-ui-caption ${preparing ? "text-(--transcript-ink-faint)" : "text-(--transcript-ink-chrome)"}`}
        >
          {preparing ? (
            <>
              {/* The target's mark holds still; the sweep on the label is the only motion. */}
              <HarnessIcon harness={meta.to} />
              <WorkingIndicator glyph={false}>{label}</WorkingIndicator>
            </>
          ) : terminal ? (
            <>
              <ChatFailed aria-hidden="true" className="icon-sm shrink-0" />
              <span>{label}</span>
            </>
          ) : (
            <>
              <HarnessIcon harness={meta.to} />
              <span>{label}</span>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/** The label and severity chrome an interjection wears, wherever it sits. */
function interjectionChrome(
  meta: InterjectionMeta,
  t: (message: string) => string,
): {
  label: string;
  severityText?: string;
} {
  const label =
    meta.customType === "advisor"
      ? t("Advisor")
      : meta.customType === "custom"
        ? t("Notice")
        : meta.customType;
  const severityText =
    meta.severity === "blocker"
      ? t("Blocker")
      : meta.severity === "concern"
        ? t("Concern")
        : meta.severity === "nit"
          ? t("Nit")
          : undefined;
  return { label, severityText };
}

/** Severity pills: the Surface tone behind the tone's own text colour. */
const INTERJECTION_TONE = {
  blocker: "danger",
  concern: "warning",
  nit: "neutral",
} as const;

/** The advisory body under an interjection, wherever the note is surfaced. */
const INTERJECTION_BODY =
  "min-w-0 whitespace-pre-wrap break-words font-sans text-ui-secondary leading-5 text-(--transcript-ink-chrome)";

/** A mid-turn interjection, e.g. OMP advisor notes: a labeled boundary with
 * a collapsible advisory body below it. */
export function InterjectionDivider({
  block,
  embedded = false,
}: {
  block: Block;
  /** True when the parent surface already provides the horizontal gutter. */
  embedded?: boolean;
}) {
  const t = useT();
  const [expanded, setExpanded] = useRetainedDisclosure<boolean>(`interjection:${block.id}`, false);

  const meta = block.interjection;
  if (!meta) return null;
  const { label, severityText } = interjectionChrome(meta, t);
  return (
    <div className={embedded ? "py-2" : "px-4 py-2"}>
      <div
        role="separator"
        aria-label={t("Interjection: {p0}", { p0: label })}
        {...surfaceAttributes(
          { variant: "card", frame: "card", radius: "card" },
          "min-w-0 px-3 py-2.5",
        )}
      >
        <div className="flex items-center gap-2 font-sans text-ui-caption text-(--transcript-ink-chrome)">
          <span>{label}</span>
          {severityText ? (
            <Badge size="xs" appearance="subtle" tone={INTERJECTION_TONE[meta.severity ?? "nit"]}>
              {severityText}
            </Badge>
          ) : null}
        </div>
        {block.text ? (
          <Disclosure
            variant="step"
            chevron="end"
            open={expanded}
            onOpenChange={setExpanded}
            summaryLabel={
              expanded
                ? t("Hide the {p0} note", { p0: label })
                : `${label}: ${proseSummary(block.text)}`
            }
            summary={
              <span className="min-w-0 flex-1 truncate font-sans text-ui-body text-(--transcript-ink-body)">
                {proseSummary(block.text)}
              </span>
            }
          >
            {expanded ? (
              <div className="min-w-0 pb-1">
                <pre className={`${INTERJECTION_BODY} text-(--transcript-ink-body)`}>
                  {block.text}
                </pre>
              </div>
            ) : null}
          </Disclosure>
        ) : null}
      </div>
    </div>
  );
}
