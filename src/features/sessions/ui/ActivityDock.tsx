import { surfaceAttributes } from "../../../shared/ui/Surface";
import { Text, type TextTone } from "../../../shared/ui/Text";
import { Tooltip } from "../../../shared/ui/Tooltip";
import { LiveText } from "../../../shared/ui/LiveText";
import { Divider } from "../../../shared/ui/Divider";
import { StatusDot } from "../../../shared/ui/StatusDot";
import { Button } from "../../../shared/ui/Button";
import { useFormat, useLocale, useT } from "../../../shared/i18n";
import { memo, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useLockOverscroll } from "../../../shared/hooks/useLockOverscroll";
import { WorkingIndicator } from "../../../shared/ui/WorkingIndicator";
import { useDelegatedRunDiscovery } from "../../connections/public/delegatedRuns";
import { InlineError } from "../../../shared/ui/InlineError";
import {
  DEFAULT_PROVIDER_ACCOUNT_ID,
  providerAccounts,
  subscribeProviderAccounts,
  supportsProviderAccounts,
  type ProviderAccount,
} from "../../providers/public/providerAccounts";
import {
  Bot,
  Check,
  ChevronRight,
  ChevronUp,
  CircleAlert,
  CircleDashed,
  CircleHelp,
  RotateCcw,
  Square,
  Terminal,
  X,
} from "../../../shared/ui/icons";
import { motionAttributes } from "../../../shared/ui/Motion";
import {
  useActivityDock,
  useAdvisorModelName,
  useDockFigures,
  useStopAllControl,
} from "../model/reactiveReads";
import { useSession } from "../model/sessionsStore";
import {
  groupDockAgents,
  type ActivityDock as ActivityDockModel,
  type DockAgent,
  type DockFigure,
} from "../model/activityDock";
import { canStopAgent } from "../model/backgroundStop";
import { hasPendingApproval, type Block, type HarnessId } from "../model/session";
import { executionUserIndex } from "../model/executionTurn";
import { useTurnClockInTranscript, useTurnClockOrigin } from "../model/turnActivity";
import { AgentStatusDot } from "./AgentStatusDot";
import { DockAgentCard } from "./DockAgentCard";
import { lifecycleLabel, providerAccountLabel } from "./SubagentAnatomy";
import { useElapsedFrom } from "./useElapsedFrom";
import { STOP_ALL, useStopRequests } from "./useStopRequests";
import { PacingUncle } from "./PacingUncle";
import { DockApprovalActions } from "./ActivityDockApproval";
import { DockStopAll } from "./ActivityDockStopAll";
import { SubagentAvatarStack } from "./SubagentAvatarStack";
import {
  retainSubagentDrawerSession,
  setSubagentDrawerOpen,
  useSubagentDrawerOpen,
} from "./subagentDrawerStore";
import {
  buildLoopAssistDraft,
  DecisionAssistTrigger,
  detectRepeatedAgentActions,
} from "../../decision-assist/public/decisionAssist";
import "./chat-controls.css";

type Props = {
  sessionId: string;
  cwd?: string;
  harness?: HarnessId;
  model?: string;
  blocks: Block[];
  busy: boolean;
  pendingQuestion: boolean;
  pendingOwnerApproval?: boolean;
  /** A visible question form already owns its status; keep only additional activity here. */
  questionPresented?: boolean;
  /** The previous turn ended, but a queued send still has no delivery acknowledgement. */
  deliveryUnconfirmed?: boolean;
  backgroundTasks?: string[];
  backgroundAgents?: number;
  /** False while another tab is in front; nothing counts as seen then. */
  visible?: boolean;
  /** The transcript is scrolled to its last line. */
  atEnd: boolean;
  /**
   * A row was clicked: open the subagent trail or background command details.
   */
  onOpenAgent: (agent: DockAgent) => void;
  /** Opens the model picker when the user applies a switch-model loop suggestion. */
  onSwitchModel?: () => void;
  /** The harness can stop one row on its own; otherwise only the whole turn. */
  perItemStop?: boolean;
  /** Stops one running subagent or command (`perItemStop` harnesses only). */
  onStopAgent?: (agent: DockAgent) => Promise<void>;
  /** Stops all background work, or interrupts the turn when it cannot be split. */
  onStopAll?: () => Promise<void>;
  /** Cross-provider children of this session, already mapped to rows. */
  delegatedAgents?: DockAgent[];
  /** All subagents of this session (past and running), shown in the unified dock drawer. */
  sessionSubagents?: readonly DockAgent[];
  goalControl?: React.ReactNode;
};

/**
 * Turn state that stays beside the input. The transcript's own status line and
 * agent rows scroll away with the turn they belong to; this reads the same
 * data (one `deriveActivityDock`) from the one place the reader always is.
 */
// oxlint-disable-next-line bycoda/compiler-owns-memo -- The dock re-renders with every streamed block of its composer; this boundary predates the compiler and stays until its callers are confirmed compiled.
export const ActivityDock = memo(function ActivityDock({
  sessionId,
  cwd,
  harness,
  model,
  blocks,
  busy,
  pendingQuestion,
  pendingOwnerApproval,
  questionPresented = false,
  deliveryUnconfirmed = false,
  backgroundTasks,
  backgroundAgents,
  visible = true,
  atEnd,
  onOpenAgent,
  onSwitchModel,
  perItemStop = false,
  onStopAgent,
  onStopAll,
  delegatedAgents,
  sessionSubagents,
  goalControl,
}: Props) {
  useLocale();
  const t = useT();
  const discovery = useDelegatedRunDiscovery(sessionId, visible);
  const stops = useStopRequests();
  const root = useRef<HTMLDivElement>(null);
  const drawerOpen = useSubagentDrawerOpen(sessionId);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Counts this mounted dock in the module-level drawer session registry until unmount.
  useEffect(() => retainSubagentDrawerSession(sessionId), [sessionId]);
  let turnId: string | undefined;
  let turnHasActivity = false;
  for (let index = blocks.length - 1; index >= 0; index--) {
    if (blocks[index].role === "user") {
      turnId = blocks[index].id;
      turnHasActivity = index < blocks.length - 1;
      break;
    }
  }
  const [completedTurn, setCompletedTurn] = useState<string>();
  const previous = useRef({
    busy,
    turnId,
    sessionId,
    dockState: "idle" as ActivityDockModel["state"],
  });

  const { dock, label } = useActivityDock({
    blocks,
    busy,
    pendingQuestion,
    pendingOwnerApproval,
    backgroundTasks,
    backgroundAgents,
    delegatedAgents,
    // A new user block may arrive before the provider's busy acknowledgement.
    // Never label that new turn with the previous turn's completion state.
    unseenDone:
      turnHasActivity && !!completedTurn && completedTurn === turnId && !(visible && atEnd),
  });

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Marks the turn that just finished and collapses a live dock drawer when returning to idle by comparing against the previous render's state in a ref.
  useEffect(() => {
    const prior = previous.current;
    if (busy || (visible && atEnd) || prior.turnId !== turnId || prior.sessionId !== sessionId) {
      setCompletedTurn(undefined);
    } else if (prior.busy) {
      setCompletedTurn(turnId);
    }
    if (prior.sessionId === sessionId && prior.dockState !== "idle" && dock.state === "idle") {
      setSubagentDrawerOpen(sessionId, false);
    }
    previous.current = { busy, turnId, sessionId, dockState: dock.state };
  }, [busy, turnId, sessionId, visible, atEnd, dock.state]);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Listens for focus entering the composer DOM node to acknowledge the finished turn while mounted.
  useEffect(() => {
    const composer = root.current?.closest("[data-composer]");
    if (!composer) return;
    const acknowledge = () => setCompletedTurn(undefined);
    composer.addEventListener("focusin", acknowledge);
    return () => composer.removeEventListener("focusin", acknowledge);
  }, []);

  const displayLabel =
    dock.state === "done" && deliveryUnconfirmed
      ? `${t("Turn activity")}: ${t("Finished")}`
      : label;
  // The transcript's activity line shows the same clock while the turn has
  // nothing else to show; with the reader at the end it is on screen, so the
  // dock keeps its state, controls and figure but leaves the number out.
  const clockInTranscript = useTurnClockInTranscript(sessionId) && visible && atEnd;
  const clockOrigin = useTurnClockOrigin(busy ? blocks[executionUserIndex(blocks)] : undefined);
  const questionOnlyNotice =
    questionPresented &&
    pendingQuestion &&
    !pendingOwnerApproval &&
    dock.state === "needs-input" &&
    !hasPendingApproval(blocks) &&
    dock.agents.every((agent) => agent.kind === "advisor") &&
    dock.backgroundCount === 0 &&
    !backgroundAgents;

  return (
    <div ref={root} className="activity-dock-root">
      {discovery.error ? (
        <InlineError details={discovery.error} retry={{ onRetry: discovery.retry }}>
          {t("Could not load background work.")}
        </InlineError>
      ) : null}
      {/* Always mounted, so a state change is announced rather than the dock
          appearing. The ticking clock stays out of it. */}
      <LiveText className="sr-only" text={questionOnlyNotice ? "" : displayLabel} />
      {dock.state === "idle" || questionOnlyNotice ? (
        !questionOnlyNotice && drawerOpen && sessionSubagents?.length ? (
          <IdleSubagentsDock
            sessionId={sessionId}
            harness={harness}
            agents={sessionSubagents}
            onOpenAgent={onOpenAgent}
            goalControl={goalControl}
            stop={{
              ...stops,
              perItem: perItemStop && !!onStopAgent,
              onAgent: onStopAgent,
              onAll: onStopAll,
            }}
          />
        ) : goalControl ? (
          <div className="flex justify-end px-3">{goalControl}</div>
        ) : null
      ) : (
        <DockBody
          key={dock.state === "done" ? "done" : "live"}
          sessionId={sessionId}
          cwd={cwd}
          harness={harness}
          model={model}
          blocks={blocks}
          dock={dock}
          sessionSubagents={sessionSubagents}
          visible={visible}
          label={displayLabel}
          clockOrigin={clockOrigin ?? dock.startedAt}
          clockInTranscript={clockInTranscript}
          onOpenAgent={onOpenAgent}
          onSwitchModel={onSwitchModel}
          goalControl={goalControl}
          stop={{
            ...stops,
            perItem: perItemStop && !!onStopAgent,
            onAgent: onStopAgent,
            onAll: onStopAll,
          }}
        />
      )}
    </div>
  );
});

type DockStop = ReturnType<typeof useStopRequests> & {
  perItem: boolean;
  onAgent?: (agent: DockAgent) => Promise<void>;
  onAll?: () => Promise<void>;
};

function IdleSubagentsDock({
  sessionId,
  harness,
  agents,
  onOpenAgent,
  goalControl,
  stop,
}: {
  sessionId: string;
  harness?: HarnessId;
  agents: readonly DockAgent[];
  onOpenAgent: (agent: DockAgent) => void;
  goalControl?: React.ReactNode;
  stop: DockStop;
}) {
  const t = useT();
  const lockList = useLockOverscroll<HTMLDivElement>();
  const advisorModel = useAdvisorModelName(useSession(sessionId)?.modelSettings);
  const listId = `activity-dock-agents-${sessionId}`;
  const running = agents.filter((agent) => agent.status === "running").length;
  const toggleLabel =
    running > 0
      ? t("Session subagents: {p0} running of {p1}", { p0: running, p1: agents.length })
      : t("Session subagents: {p0}", { p0: agents.length });
  return (
    <Text
      as="section"
      tone="inherit"
      aria-label={t("Session subagents")}
      data-activity-dock="history"
      data-dock-subagents=""
      {...surfaceAttributes(
        { radius: "card", variant: "floating", material: "glass" },
        "activity-dock overflow-hidden font-sans",
      )}
    >
      <Text as="div" size="inherit" tone="secondary" className="relative" data-activity-status-row>
        <div className="relative grid min-h-8 min-w-0 grid-cols-[minmax(0,1fr)_auto_auto] items-center">
          {/* oxlint-disable-next-line bycoda/transcript-row-trigger -- the dock header is composer chrome, not a transcript row */}
          <Button
            variant="item"
            type="button"
            stretch
            aria-expanded={true}
            aria-controls={listId}
            data-dock-toggle=""
            aria-label={`${toggleLabel}. ${t("Hide background work")}`}
            onClick={() => setSubagentDrawerOpen(sessionId, false)}
            className="activity-dock-toggle col-span-full row-start-1 w-full"
          />
          <div className="pointer-events-none relative col-start-1 row-start-1 flex min-w-0 items-center gap-x-2 py-1 ps-3 pe-2">
            <span className="activity-dock-summary">
              <SubagentAvatarStack agents={agents} fallbackHarness={harness} />
              <Text as="span" size="inherit" tone="secondary" truncate data-dock-label="">
                {t("Subagents")}
              </Text>
            </span>
          </div>
          {goalControl ? (
            <span className="relative col-start-2 row-start-1 me-1 flex shrink-0 items-center">
              {goalControl}
            </span>
          ) : null}
          <ChevronUp
            data-dock-chevron=""
            {...motionAttributes(
              { transition: "transform", duration: "standard" },
              "pointer-events-none relative col-start-3 row-start-1 me-2 icon-sm shrink-0 self-center rotate-180",
            )}
            tone="secondary"
            strokeWidth={1.5}
            aria-hidden
          />
        </div>
      </Text>
      <div id={listId} className="flex min-h-0 flex-col">
        <Divider inset="md" decorative />
        <div
          ref={lockList}
          className="activity-dock-list flex max-h-[min(26rem,45vh)] flex-col gap-0.5 overflow-x-hidden overflow-y-auto overscroll-none px-1 py-1"
        >
          {renderDockAgentGroups(agents, t("Workflow"), (agent) => (
            <DockAgentRow
              key={agent.blockId}
              agent={agent}
              harness={harness}
              advisorModel={advisorModel}
              onOpen={onOpenAgent}
              stop={stop}
            />
          ))}
        </div>
      </div>
    </Text>
  );
}

function DockBody({
  sessionId,
  cwd,
  harness,
  model,
  blocks,
  dock,
  sessionSubagents,
  visible,
  label,
  clockOrigin,
  clockInTranscript,
  onOpenAgent,
  onSwitchModel,
  goalControl,
  stop,
}: {
  sessionId: string;
  cwd?: string;
  harness?: HarnessId;
  model?: string;
  blocks: Block[];
  dock: ActivityDockModel;
  sessionSubagents?: readonly DockAgent[];
  visible: boolean;
  label: string;
  clockOrigin?: number;
  clockInTranscript: boolean;
  onOpenAgent: (agent: DockAgent) => void;
  onSwitchModel?: () => void;
  goalControl?: React.ReactNode;
  stop: DockStop;
}) {
  const t = useT();
  const expanded = useSubagentDrawerOpen(sessionId);
  const setExpanded = (next: boolean) => setSubagentDrawerOpen(sessionId, next);
  const lockList = useLockOverscroll<HTMLDivElement>();
  // Children the transcript shows as cards are listed too, along with past session subagents:
  // the dock list is the one place that gathers every run, and the composer's trigger steps aside.
  const { listed, running, outcomes } = useDockFigures(dock, sessionSubagents);
  const hasSubagents = listed.some((item) => item.kind === "agent");
  // Waiting and settled runs already have their own figures in the header.
  const stackAgents = listed.filter(
    (item) => item.kind === "agent" && item.status === "running" && !item.needsInput,
  );
  const advisorModel = useAdvisorModelName(useSession(sessionId)?.modelSettings);
  const hasAgents = listed.length > 0;
  const open = expanded && hasAgents;
  const listId = `activity-dock-agents-${sessionId}`;
  const runningAgentsFigure = running.find((figure) => figure.key === "agents")?.count ?? 0;
  const extraOpaqueAgents = Math.max(0, runningAgentsFigure - stackAgents.length);
  const nonAgentRunning = stackAgents.length
    ? running.filter((figure) => figure.key !== "agents")
    : running;
  const counts = [...running, ...outcomes].map((figure) => figure.label).join(", ");
  // The running figures already say what the dock would spell out; a waiting one keeps its single
  // word, so it reads as live as a working one.
  const wordless = dock.state === "background" && running.length > 0;
  const shownLabel = dock.state === "waiting" && running.length > 0 ? t("Waiting") : label;
  const clock = (dock.state === "working" || dock.state === "waiting") && !clockInTranscript;
  const stopAllWhenWired = useStopAllControl(dock, stop.perItem);
  const stopAll = stop.onAll ? stopAllWhenWired : null;
  const repeated = dock.state !== "done" ? detectRepeatedAgentActions(blocks) : null;
  const loopAssist = repeated?.hasLoop ? (
    <DecisionAssistTrigger
      kind="loop"
      iconOnly
      size="xs"
      tone="warning"
      label={t("Review repeated action")}
      cwd={cwd}
      scopeKey={sessionId}
      buildDraft={() =>
        buildLoopAssistDraft({
          blocks,
          busy: !dock.turnEnded && (dock.state === "working" || dock.state === "waiting"),
          harness,
          model,
          labels: {
            stopAndRedirect: t("Stop and redirect"),
            switchModel: t("Switch model"),
            inspectToolOutput: t("Inspect tool activity"),
            continueWaiting: t("Continue waiting"),
          },
        })
      }
      canApply={(choiceId) => {
        if (choiceId === "stop_and_redirect") return Boolean(stop.onAll);
        if (choiceId === "switch_model") return Boolean(onSwitchModel);
        if (choiceId === "inspect_tool_output") return listed.length > 0 || hasAgents;
        return choiceId === "continue_waiting";
      }}
      onApply={async (choiceId) => {
        if (choiceId === "stop_and_redirect") {
          if (stop.onAll) await stop.onAll();
        } else if (choiceId === "switch_model") {
          if (stop.onAll) await stop.onAll();
          onSwitchModel?.();
        } else if (choiceId === "inspect_tool_output") {
          const target = listed.find((agent) => agent.status === "running") ?? listed[0];
          if (target) onOpenAgent(target);
          else if (hasAgents) setExpanded(true);
        }
      }}
    />
  ) : null;

  const summary = (
    <span className="activity-dock-summary">
      <DockMark state={dock.state} />
      {wordless ? null : (
        <Text
          as="span"
          size="inherit"
          tone={
            dock.state === "needs-input"
              ? "feature"
              : dock.state === "done"
                ? "success"
                : "secondary"
          }
          truncate
          data-dock-label=""
        >
          {shownLabel}
        </Text>
      )}
      {stackAgents.length > 0 ? (
        <SubagentAvatarStack
          agents={stackAgents}
          fallbackHarness={harness}
          extraCount={extraOpaqueAgents}
        />
      ) : null}
      {nonAgentRunning.length ? (
        <span className="pointer-events-auto flex shrink-0 items-center">
          <DockFigures group="running" figures={nonAgentRunning} />
        </span>
      ) : null}
      {clock ? <DockClock startedAt={clockOrigin} /> : null}
      {hasAgents && outcomes.length ? <DockFigures group="outcomes" figures={outcomes} /> : null}
      {/* Inside the summary so it stays on the label's row. In a narrow dock it takes no
            width of its own and walks behind the controls. */}
      {dock.state === "working" || dock.state === "waiting" ? (
        <span
          data-pacing-track="reserved"
          className="pointer-events-none relative ms-auto -me-1 block h-8 w-20 shrink-0 overflow-clip"
        >
          <PacingUncle visible={visible} />
        </span>
      ) : null}
    </span>
  );
  const toggleLabel = counts
    ? `${label}. ${
        open
          ? t("Background work, {p0}. Hide list", { p0: counts })
          : t("Background work, {p0}. Show list", { p0: counts })
      }`
    : open
      ? t("Hide background work")
      : t("Show background work");
  const hasRightCluster =
    outcomes.length > 0 ||
    dock.state === "needs-input" ||
    !!stopAll ||
    !!goalControl ||
    !!loopAssist;

  return (
    <Text
      as="section"
      tone="inherit"
      aria-label={t("Turn activity")}
      data-activity-dock={dock.state}
      data-dock-subagents={hasSubagents ? "" : undefined}
      {...surfaceAttributes(
        { radius: "card", variant: "floating", material: "glass" },
        `activity-dock overflow-hidden font-sans ${
          dock.state === "done" ? "activity-dock-done" : ""
        }`,
      )}
    >
      {/* Announces a failed stop; the button itself only reads "Retry stop". */}
      <LiveText
        className="sr-only"
        text={stop.failed.has(STOP_ALL) ? t("Could not stop it. Try again.") : ""}
      />
      <Text as="div" size="inherit" tone="secondary" className="relative" data-activity-status-row>
        {hasAgents ? (
          <div className="relative grid min-h-8 min-w-0 grid-cols-[minmax(0,1fr)_auto_auto] items-center">
            {/* Full-header disclosure trigger so clicking the avatar stack, status or chevron toggles the list. */}
            {/* oxlint-disable-next-line bycoda/transcript-row-trigger -- the dock header is composer chrome, not a transcript row */}
            <Button
              variant="item"
              type="button"
              stretch
              aria-expanded={open}
              aria-controls={listId}
              data-dock-toggle=""
              aria-label={toggleLabel}
              onClick={() => setExpanded(!open)}
              padding={{ inline: "none", block: "none" }}
              className="activity-dock-toggle static! col-start-1 row-start-1 w-full min-w-0 before:absolute before:inset-0"
            >
              <span className="relative flex w-full min-w-0 items-center gap-x-2 py-1 ps-3 pe-2 [@container_activity-dock_(inline-size<18rem)]:ps-1.5">
                {summary}
              </span>
            </Button>
            {hasRightCluster ? (
              <span
                className="pointer-events-none relative col-start-2 row-start-1 me-1 flex shrink-0 items-center gap-x-2"
                data-dock-controls
              >
                {dock.state === "needs-input" ? (
                  <span className="pointer-events-auto flex shrink-0 items-center">
                    <DockApprovalActions blocks={blocks} />
                  </span>
                ) : null}
                {stopAll ? (
                  <span className="pointer-events-auto flex shrink-0 items-center">
                    {/* Keyed so a confirmation armed in one session cannot carry into another. */}
                    <DockStopAll
                      key={sessionId}
                      control={stopAll}
                      stopping={stop.stopping.has(STOP_ALL)}
                      failed={stop.failed.has(STOP_ALL)}
                      onStop={() => stop.request(STOP_ALL, () => stop.onAll!())}
                    />
                  </span>
                ) : null}
                {goalControl ? (
                  <span className="pointer-events-auto flex shrink-0 items-center">
                    {goalControl}
                  </span>
                ) : null}
                {loopAssist ? (
                  <span className="pointer-events-auto flex shrink-0 items-center">
                    {loopAssist}
                  </span>
                ) : null}
              </span>
            ) : null}
            <ChevronUp
              data-dock-chevron=""
              {...motionAttributes(
                { transition: "transform", duration: "standard" },
                `pointer-events-none relative col-start-3 row-start-1 me-2 icon-sm shrink-0 self-center ${open ? "rotate-180" : ""}`,
              )}
              tone="secondary"
              strokeWidth={1.5}
              aria-hidden
            />
          </div>
        ) : (
          <div className="relative flex min-h-8 min-w-0 flex-wrap items-center gap-x-2 gap-y-1 px-3 py-1">
            {summary}
            {dock.state === "needs-input" ? <DockApprovalActions blocks={blocks} /> : null}
            {outcomes.length || stopAll || loopAssist ? (
              <span className="ms-auto flex shrink-0 items-center gap-x-2" data-dock-controls>
                <DockFigures group="outcomes" figures={outcomes} />
                {outcomes.length && stopAll ? (
                  <Divider
                    orientation="vertical"
                    decorative
                    className="h-3.5 shrink-0 self-center"
                  />
                ) : null}
                {stopAll ? (
                  <DockStopAll
                    key={sessionId}
                    control={stopAll}
                    stopping={stop.stopping.has(STOP_ALL)}
                    failed={stop.failed.has(STOP_ALL)}
                    onStop={() => stop.request(STOP_ALL, () => stop.onAll!())}
                  />
                ) : null}
                {loopAssist}
              </span>
            ) : null}
            {goalControl}
          </div>
        )}
      </Text>
      {open ? (
        <div id={listId} className="flex min-h-0 flex-col">
          <Divider inset="md" decorative />
          <div
            ref={lockList}
            className="activity-dock-list flex max-h-[min(26rem,45vh)] flex-col gap-0.5 overflow-x-hidden overflow-y-auto overscroll-none px-1 py-1"
          >
            {/* Running rows lead, so their Stop buttons are not buried under
              finished ones. The sort is stable: transcript order otherwise. */}
            {renderDockAgentGroups(listed, t("Workflow"), (agent) => (
              <DockAgentRow
                key={agent.blockId}
                agent={agent}
                harness={harness}
                advisorModel={advisorModel}
                onOpen={onOpenAgent}
                stop={stop}
              />
            ))}
          </div>
        </div>
      ) : null}
    </Text>
  );
}

function renderDockAgentGroups(
  agents: readonly DockAgent[],
  workflowLabel: string,
  row: (agent: DockAgent) => React.ReactNode,
) {
  const { standalone, phases } = groupDockAgents(
    [...agents].sort((a, b) => Number(b.status === "running") - Number(a.status === "running")),
  );
  return (
    <>
      {standalone.map(row)}
      {phases.map(({ id, phase, agents }) => (
        <div key={id}>
          <Text size="caption" tone="muted" className="px-2 py-1">
            {phase ? `${workflowLabel}, ${phase}` : workflowLabel}
          </Text>
          {agents.map(row)}
        </div>
      ))}
    </>
  );
}

/** Its own component so only the clock re-renders each second. */
function DockClock({ startedAt }: { startedAt?: number }) {
  const { formatElapsed } = useFormat();
  const elapsed = formatElapsed(useElapsedFrom(startedAt, false));
  return (
    <Text
      as="span"
      size="inherit"
      className="activity-dock-clock shrink-0 whitespace-nowrap tabular-nums"
    >
      {elapsed}
    </Text>
  );
}

function DockMark({ state }: { state: ActivityDockModel["state"] }) {
  const t = useT();
  if (state === "background") return <WorkingIndicator size="xs" />;
  if (state === "done") {
    return <Check className="icon-sm shrink-0 activity-dock-check" tone="success" />;
  }
  if (state === "needs-input") {
    return (
      <CircleHelp
        className="icon-sm shrink-0 activity-dock-waiting"
        tone="feature"
        strokeWidth={1.5}
      />
    );
  }
  return (
    <StatusDot
      label={state === "working" ? t("Working") : t("Waiting")}
      aria-hidden
      tone={state === "working" ? "accent" : "neutral"}
    />
  );
}

/**
 * Keep ordinary outcomes quiet in the summary. The glyphs and tooltips distinguish them.
 * Reserve the strongest colors for a decision or a failure.
 */
const FIGURE_MARK: Record<DockFigure["key"], { Icon: typeof Bot; tone: TextTone }> = {
  agents: { Icon: Bot, tone: "accent" },
  commands: { Icon: Terminal, tone: "accent" },
  tasks: { Icon: CircleDashed, tone: "accent" },
  waiting: { Icon: CircleHelp, tone: "feature" },
  done: { Icon: Check, tone: "muted" },
  failed: { Icon: X, tone: "danger" },
  stopped: { Icon: Square, tone: "muted" },
  interrupted: { Icon: CircleAlert, tone: "muted" },
};

/** Header numbers as a mark and a count; the list trigger's name reads their wording out. */
function DockFigures({
  group,
  figures,
}: {
  group: "running" | "outcomes";
  figures: readonly DockFigure[];
}) {
  if (!figures.length) return null;
  return (
    <span className="flex shrink-0 items-center gap-3" aria-hidden="true" data-dock-figures={group}>
      {figures.map(({ key, count, label }) => {
        const { Icon, tone } = FIGURE_MARK[key];
        return (
          <Tooltip key={key} label={label} describe={false}>
            <Text
              as="span"
              size="inherit"
              // Work under way is counted in the reading ink; its mark alone carries the accent.
              tone={tone === "accent" ? "neutral" : tone}
              weight="medium"
              className="inline-flex items-center gap-1 tabular-nums"
              data-dock-figure={key}
            >
              <Icon className="icon-sm shrink-0" tone={tone} strokeWidth={1.5} />
              {count}
            </Text>
          </Tooltip>
        );
      })}
    </span>
  );
}

function accountSnapshot(provider: HarnessId | undefined, accountId: string | undefined): string {
  if (!provider || !accountId || !supportsProviderAccounts(provider)) return "";
  const accounts = providerAccounts(provider);
  if (accounts.length <= 1) return "";
  const account = accounts.find((item) => item.id === accountId);
  return account ? JSON.stringify(account) : "";
}

function DockAgentRow({
  agent,
  harness,
  advisorModel,
  onOpen,
  stop,
}: {
  agent: DockAgent;
  harness?: HarnessId;
  /** The session's built-in advisor model, named on its advisor rows. */
  advisorModel?: string;
  onOpen: (agent: DockAgent) => void;
  stop: DockStop;
}) {
  const t = useT();
  const needsInput = agent.status === "running" && agent.needsInput;
  const statusWord = needsInput ? t("Needs input") : lifecycleLabel(agent.status, t);
  const statusTone = {
    running: "accent",
    done: "success",
    failed: "danger",
    stopped: "warning",
    interrupted: "warning",
    unanswered: "muted",
  } as const;
  const provider = agent.harness ?? harness;
  // The account list lives in storage; a string snapshot keeps the subscription value-stable.
  const accountJson = useSyncExternalStore(subscribeProviderAccounts, () =>
    accountSnapshot(provider, agent.providerAccountId),
  );
  const account: ProviderAccount | undefined = accountJson ? JSON.parse(accountJson) : undefined;
  const accountLabel =
    account?.label ??
    (agent.providerAccountId && agent.providerAccountId !== DEFAULT_PROVIDER_ACCOUNT_ID
      ? agent.providerAccountId
      : undefined);
  const advisor = agent.kind === "advisor";
  const card = agent.kind !== "command";
  const commandDetail =
    !card && agent.detail && agent.status !== "stopped" && agent.status !== "interrupted"
      ? agent.detail
      : undefined;
  // An advisor row opens only once its text arrived; there is nothing else behind it.
  const openable = !advisor || !!agent.advice;
  const name = advisor ? (advisorModel ?? agent.name) : agent.name;
  const summary = [
    name,
    advisor ? t("Advisor") : agent.model,
    card ? providerAccountLabel(provider, { accountLabel }, t) : accountLabel,
    card ? agent.detail : commandDetail,
    statusWord,
  ]
    .filter(Boolean)
    .join(", ");
  const key = agent.callId ?? agent.blockId;
  const stoppable = canStopAgent(agent, stop.perItem) && !!stop.onAgent;
  const stopping = stop.stopping.has(key);
  const stopFailed = stoppable && stop.failed.has(key);
  return (
    // One grid row: the row button spans it, Stop and the chevron sit on its end in their own
    // columns, so every Stop stands just left of its arrow and the whole row still opens the item.
    <div className="activity-dock-item grid min-w-0 grid-cols-[minmax(0,1fr)_auto_auto] items-center py-0.5">
      <Button
        variant="item"
        type="button"
        aria-label={
          agent.kind === "command"
            ? t("Show {p0}", { p0: summary })
            : openable
              ? t("Open {p0}", { p0: summary })
              : summary
        }
        disabled={!openable}
        disabledReason={
          openable || agent.status === "done"
            ? undefined
            : agent.status === "unanswered"
              ? t("Claude continued without the advisor's answer")
              : t("No advice to show yet")
        }
        data-dock-agent={agent.blockId}
        data-dock-agent-kind={agent.kind}
        data-dock-agent-state={agent.status}
        onClick={() => onOpen(agent)}
        className="activity-dock-agent col-span-full row-start-1 min-w-0 items-center text-start"
      >
        {card ? (
          <DockAgentCard agent={agent} provider={provider} advisorModel={advisorModel} />
        ) : (
          <>
            <span
              className="flex w-6 shrink-0 justify-center"
              aria-hidden="true"
              data-dock-agent-lead
            >
              <Terminal className="icon-md" tone="secondary" />
            </span>
            <Text
              as="span"
              size="inherit"
              tone="neutral"
              weight="medium"
              truncate
              className="min-w-0 flex-1"
              data-dock-agent-title
            >
              {agent.name}
            </Text>
            {commandDetail ? (
              <Text size="caption" tone="muted" truncate className="shrink-0">
                {commandDetail}
              </Text>
            ) : null}
          </>
        )}
        <span
          className="activity-dock-agent-status ms-auto flex min-w-0 shrink-0 items-center justify-end gap-1"
          data-dock-agent-status
        >
          {needsInput ? (
            <CircleHelp className="icon-xs shrink-0" tone="feature" />
          ) : (
            <AgentStatusDot status={agent.status} />
          )}
          <Text size="inherit" tone={needsInput ? "feature" : statusTone[agent.status]} truncate>
            {statusWord}
          </Text>
        </span>
        {/* Keeps the row's text clear of the Stop and arrow that sit over its end. */}
        <span aria-hidden="true" className={stoppable ? "w-11 shrink-0" : "w-6 shrink-0"} />
      </Button>
      {stoppable ? (
        <Button
          className="col-start-2 row-start-1 me-1 shrink-0 self-center"
          iconOnly
          variant="ghost"
          tone={stopFailed ? "danger" : "neutral"}
          type="button"
          loading={stopping}
          label={
            stopping ? t("Stopping {p0}", { p0: agent.name }) : t("Stop {p0}", { p0: agent.name })
          }
          tooltip={
            stopFailed
              ? t("Retry stop")
              : stopping
                ? t("Stopping…")
                : agent.kind === "agent"
                  ? t("Stop this subagent")
                  : t("Stop this command")
          }
          onClick={() => stop.request(key, () => stop.onAgent!(agent))}
        >
          {stopFailed ? (
            <RotateCcw className="icon-xs" aria-hidden />
          ) : (
            <Square className="icon-xs" strokeWidth={1.5} aria-hidden />
          )}
        </Button>
      ) : null}
      {stopFailed ? (
        <InlineError className="col-span-full justify-end mx-2">
          {t("Could not stop it. Try again.")}
        </InlineError>
      ) : null}
      {openable ? (
        <ChevronRight
          className="pointer-events-none col-start-3 row-start-1 me-2 icon-xs shrink-0 self-center"
          tone="secondary"
          strokeWidth={1.5}
          aria-hidden
        />
      ) : null}
    </div>
  );
}
