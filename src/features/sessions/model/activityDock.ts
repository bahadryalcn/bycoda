import { subagentStepStrip, type SubagentStepStrip } from "./subagentStepStrip";
import { formatNumber, localeRevision, t } from "../../../shared/i18n/core";
import { getModelSnapshot } from "./models";
import { formatBytes, formatDuration } from "../../../shared/i18n/format";
import type { CrewMemberChild } from "../../../shared/model/host-contracts/delegation";
import {
  mcpExecuteCall,
  mcpExecuteLabel,
  mcpExecuteMetricItems,
  type McpExecuteCall,
  mcpProgressStage,
} from "./mcpExecuteCall";
import {
  hasPendingApproval,
  type Block,
  type HarnessId,
  type WorkflowAgentParent,
} from "./session";
import { executionUserIndex } from "./executionTurn";
import { delegatedChildIdOf } from "./delegatedBlockId";
import {
  lastTurn,
  isAdvisorBlock,
  isSupersededUnansweredAdvisor,
  isHiddenTool,
  isNoticeBlock,
  isStoppedBlock,
  isSubagentBlock,
  isToolBlock,
  subagentModelName,
  subagentName,
  subagentStatusLine,
  subagentStatusParts,
  type SubagentStatusPart,
  toolCallLabel,
  toolCallState,
} from "./transcriptActivity";

/**
 * What the turn is doing, from the reader's side of the glass:
 * - `working`: the agent itself is at it.
 * - `waiting`: the agent yielded or its turn ended, and subagents are still working for it.
 * - `background`: the agent has finished; only commands it left running (a
 *   dev server, a watcher) keep the turn open, and they may never end.
 * - `needs-input`: an approval or a question is waiting on the user.
 * - `done`: work finished since the user last looked.
 * - `idle`: nothing to say.
 */
export type DockState = "working" | "waiting" | "background" | "needs-input" | "done" | "idle";

/**
 * True when the agent's own work is over and the turn is only held open by
 * background commands. A provider that cannot tell commands from subagents
 * (`agents` undefined) never counts, so real work is never reported finished.
 */
export function isBackgroundOnly(
  busy: boolean,
  backgroundTasks: string[] | undefined,
  backgroundAgents: number | undefined,
): boolean {
  return busy && (backgroundTasks?.length ?? 0) > 0 && backgroundAgents === 0;
}

/**
 * The turn the dock describes is open: running here, or run by another
 * computer's Host and held open there by background work it reported.
 */
export function dockTurnOpen(session: {
  busy?: boolean;
  continuingElsewhere?: boolean;
  backgroundTasks?: string[];
}): boolean {
  return !!session.busy || (!!session.continuingElsewhere && !!session.backgroundTasks?.length);
}

/**
 * `stopped` is the user's doing, so it counts as neither done nor failed.
 * `interrupted` is a call still marked in flight after the session went idle:
 * its real outcome was never reported, so it is neither done nor running.
 * `unanswered` is a built-in advisor call the provider went on without; nobody stopped it.
 */
export type DockAgentStatus =
  | "running"
  | "done"
  | "failed"
  | "stopped"
  | "interrupted"
  | "unanswered";

/** Every state but the advisor's own; commands and delegated runs are never `unanswered`. */
export type BlockLifecycle = Exclude<DockAgentStatus, "unanswered">;

/**
 * The one lifecycle rule for a delegated run or command, shared by the dock and
 * the details sheet so they cannot disagree. Provider/session state only; it is
 * not an OS process liveness check.
 */
export function blockLifecycle(block: Block, busy: boolean): BlockLifecycle {
  if (isStoppedBlock(block)) return "stopped";
  if (block.tool?.status?.toLowerCase() === "interrupted") return "interrupted";
  const state = toolCallState(block);
  if (state === "rejected") return "failed";
  if (state === "pending") return busy || delegatedChildIdOf(block.id) ? "running" : "interrupted";
  return "done";
}

export type AdvisorPhase = "running" | "done" | "failed" | "interrupted" | "unanswered";

/**
 * The built-in advisor's state, for live and stored calls alike. Only the Claude adapter writes
 * `interrupted` on an advisor call, when Claude went on without an answer. A real stop or restart
 * leaves the call pending with its stream ended, or cancelled when a quit sealed the turn; both
 * stay interrupted while a later turn runs.
 */
export function advisorPhase(block: Block, busy: boolean): AdvisorPhase {
  const stored = block.tool?.status?.toLowerCase();
  if (stored === "interrupted") return "unanswered";
  if (stored === "cancelled") return "interrupted";
  const status = blockLifecycle(block, busy && block.streaming !== false);
  return status === "stopped" ? "interrupted" : status;
}

/** One delegated run, built-in advisor call or background command in the latest turn. */
export type DockAgent = {
  /** The transcript block that owns the row, for jumping to it. */
  blockId: string;
  /** Subagent token usage from the owning block, when reported. */
  contextUsed?: number;
  /** The provider's id for the call, which is how a stop request finds it. */
  callId?: string;
  workflow?: WorkflowAgentParent;
  name: string;
  /** The Crew member a delegated child runs; its portrait and @handle replace the generic marks. */
  crewMember?: CrewMemberChild;
  /**
   * Subagents open onto their own trail; commands only have a row. A built-in advisor call is
   * listed for reference only: it never counts toward the dock's totals or state and has no Stop.
   */
  kind: "agent" | "command" | "advisor";
  /** Advisor only: its text arrived, so the row opens it. */
  advice?: boolean;
  /** A delegated child session (cross-provider subagent); its own session id. */
  sessionId?: string;
  /** Actual child provider; native runs inherit their owning session's provider. */
  harness?: HarnessId;
  providerAccountId?: string;
  /** A delegated child, or one of its own subagents, waits for approval or an answer. */
  needsInput?: boolean;
  /** How many subagents a delegated child started itself; listed in its sheet. */
  nested?: number;
  status: DockAgentStatus;
  model?: string;
  /** "46 steps, 1 failed", worded exactly as on the transcript row. */
  detail: string;
  detailParts?: SubagentStatusPart[];
  /** The run's recent steps for its card; commands have none. */
  stepStrip?: SubagentStepStrip;
  /** Epoch ms the run began and ended; absent on older sessions. */
  startedAt?: number;
  endedAt?: number;
  /** A delegated child's round, shown from the second on. */
  round?: number;
  /** The transcript already shows this child as a card, so the dock keeps it to a count. */
  inline?: boolean;
};

export type ActivityDock = {
  state: DockState;
  /** The turn itself is over; only delegated children can still run. */
  turnEnded: boolean;
  /** Epoch ms the latest turn started or, once it ended, its longest-running child. */
  startedAt?: number;
  /** Background tasks the turn is held open by, as the provider reported them. */
  backgroundCount: number;
  /** How many of those are subagents; undefined when the provider cannot tell. */
  backgroundAgents?: number;
  agents: DockAgent[];
  running: number;
  /**
   * What runs now, by kind: subagents that move on their own, commands, reported work of a kind
   * the provider cannot tell, and subagents that wait on the user.
   */
  runningByKind: { agents: number; commands: number; tasks: number; waiting: number };
  finished: number;
  failed: number;
  stopped: number;
  interrupted: number;
};

export type ActivityDockInput = {
  blocks: Block[];
  busy: boolean;
  pendingQuestion: boolean;
  pendingOwnerApproval?: boolean;
  backgroundTasks?: string[];
  backgroundAgents?: number;
  /** Work finished since the user last looked; see `nextUnseenDone`. */
  unseenDone: boolean;
  /** Delegated child sessions of this session, already mapped to dock rows. */
  delegatedAgents?: DockAgent[];
};

/**
 * The one place the dock's counts, per-agent status and overall state come
 * from, so the lines it shows cannot disagree with each other.
 */
export function deriveActivityDock({
  blocks,
  busy,
  pendingQuestion,
  pendingOwnerApproval,
  backgroundTasks,
  backgroundAgents,
  unseenDone,
  delegatedAgents = [],
}: ActivityDockInput): ActivityDock {
  // A steer is another user message in the same execution. Keep the original
  // run's rows and clock visible until a genuinely new execution starts.
  const ownerIndex = executionUserIndex(blocks, (block) => !block.internal);
  const execution =
    ownerIndex < 0 ? lastTurn(blocks) : blocks.slice(ownerIndex).filter((block) => !block.internal);
  // Provider handoffs still fence activity, including imported/recovered data.
  let handoff = execution.length - 1;
  while (handoff >= 0 && execution[handoff].role !== "handoff") handoff--;
  const turn =
    handoff < 0
      ? execution
      : execution.slice(handoff === execution.length - 1 ? handoff : handoff + 1);
  // Keep turn state and stop controls scoped to this execution. The drawer adds session
  // history separately when building its list and header.
  const executionStartedAt = blocks[ownerIndex]?.startedAt;
  const currentDelegated =
    executionStartedAt === undefined
      ? delegatedAgents
      : delegatedAgents.filter(
          (agent) =>
            agent.status === "running" ||
            agent.needsInput ||
            agent.startedAt === undefined ||
            agent.startedAt >= executionStartedAt,
        );
  const agents = [
    ...turn.flatMap((block, index) =>
      isSupersededUnansweredAdvisor(turn, index) ? [] : dockAgent(block, busy),
    ),
    ...currentDelegated,
  ];
  // An advisor call is part of the main agent's own answer: listed, never counted.
  const counted = agents.filter((agent) => agent.kind !== "advisor");
  const runningRows = counted.filter((agent) => agent.status === "running");
  const running = runningRows.length;
  // Delegated children run in their own sessions. Once the parent turn has
  // ended, the ones still running are what keeps the dock open.
  const delegatedRuns = delegatedAgents.filter((agent) => agent.status === "running");
  const delegatedRunning = delegatedRuns.length;
  const backgroundCount = busy ? (backgroundTasks?.length ?? 0) : delegatedRunning;
  const childStarts = busy ? [] : delegatedRuns.flatMap((agent) => agent.startedAt ?? []);
  const startedAt = childStarts.length
    ? Math.min(...childStarts)
    : turn.find((block) => block.role === "user")?.startedAt;

  // The provider reports its own tasks while the turn is open, some before their row exists, and
  // rows include work it does not report (a subagent the turn waits on in the foreground): per
  // kind the larger number is the truer one. Delegated children run in their own sessions, so
  // they are never part of that report and count on top of it.
  const delegatedRows = runningRows.filter((agent) => agent.sessionId !== undefined).length;
  const commandRows = runningRows.filter((agent) => agent.kind === "command").length;
  const agentRows = running - delegatedRows - commandRows;
  const reported = busy ? (backgroundTasks?.length ?? 0) : 0;
  const reportedAgents = busy ? backgroundAgents : 0;
  const waiting = runningRows.filter((agent) => agent.needsInput).length;
  const runningByKind = {
    agents:
      (reportedAgents === undefined ? agentRows : Math.max(agentRows, reportedAgents)) +
      delegatedRows -
      waiting,
    commands:
      reportedAgents === undefined ? commandRows : Math.max(commandRows, reported - reportedAgents),
    // A provider that cannot tell subagents from commands reports only a total.
    tasks: reportedAgents === undefined ? Math.max(0, reported - agentRows - commandRows) : 0,
    waiting,
  };

  let state: DockState = "idle";
  const childNeedsInput = delegatedAgents.some(
    (agent) => agent.needsInput && agent.status === "running",
  );
  if (pendingOwnerApproval) {
    state = "needs-input";
  } else if (busy) {
    state =
      pendingQuestion || hasPendingApproval(blocks) || childNeedsInput
        ? "needs-input"
        : isBackgroundOnly(busy, backgroundTasks, backgroundAgents)
          ? "background"
          : backgroundCount > 0
            ? "waiting"
            : "working";
  } else if (delegatedRunning > 0) {
    state = childNeedsInput ? "needs-input" : "waiting";
  } else if (unseenDone && !turn.some(isNoticeBlock)) {
    // A turn cut short or ended on an error has not "finished" anything.
    state = "done";
  }

  return {
    state,
    turnEnded: !busy,
    startedAt,
    backgroundCount,
    backgroundAgents:
      backgroundCount > 0 ? (busy ? backgroundAgents : delegatedRunning) : undefined,
    agents,
    running,
    runningByKind,
    ...dockOutcomeCounts(agents),
  };
}

/** Count only known outcomes. Advisors appear in the list for reference. */
export function dockOutcomeCounts(rows: readonly DockAgent[]) {
  const counts = { finished: 0, failed: 0, stopped: 0, interrupted: 0 };
  for (const { kind, status } of rows) {
    if (kind === "advisor" || status === "running" || status === "unanswered") continue;
    counts[status === "done" ? "finished" : status]++;
  }
  return counts;
}

const dockFormat = { formatNumber, formatBytes, formatDuration };

function mcpExecuteDockDetail(call: McpExecuteCall): string {
  if (call.phase === "running" && call.progress) {
    const parts: string[] = [];
    if (call.progress.stage) parts.push(mcpProgressStage(call.progress.stage, t));
    if (call.progress.completed !== undefined && call.progress.total !== undefined) {
      parts.push(
        t("{p0} of {p1}", {
          p0: formatNumber(call.progress.completed),
          p1: formatNumber(call.progress.total),
        }),
      );
    }
    for (const item of mcpExecuteMetricItems(call, t, dockFormat)) {
      if (
        item.key === "processedRows" ||
        (item.key === "sourcePages" && call.progress.total === undefined)
      )
        parts.push(`${item.label}: ${item.value}`);
    }
    if (parts.length) return parts.join(", ");
  }
  const items = mcpExecuteMetricItems(call, t, dockFormat).slice(0, 3);
  return items.map((item) => (item.value ? `${item.label}: ${item.value}` : item.label)).join(", ");
}

const nativeRows = new WeakMap<Block, { locale: number; catalog: number; row: DockAgent }>();

/** The dock row of one transcript block (native subagent or background command), if it has one. */
export function dockAgent(block: Block, busy: boolean): DockAgent[] {
  const advisor = isAdvisorBlock(block);
  const agent = !advisor && isSubagentBlock(block);
  if (!advisor && !agent && !(isToolBlock(block) && block.tool?.background)) return [];
  if (!advisor && isHiddenTool(block)) return [];
  // Busy affects pending calls, but the dock and history can share a finished row.
  const status = advisor ? advisorPhase(block, busy) : blockLifecycle(block, busy);
  const cached = nativeRows.get(block);
  const locale = localeRevision();
  const catalog = getModelSnapshot();
  if (
    cached &&
    cached.row.status === status &&
    cached.locale === locale &&
    cached.catalog === catalog
  )
    return [cached.row];
  let row: DockAgent;
  if (advisor) {
    // No callId: the advisor runs inside the main agent's API call and cannot be stopped alone.
    row = {
      blockId: block.id,
      name: t("Advisor"),
      kind: "advisor",
      // The built-in advisor is Claude Code's, whatever provider the dock falls back to.
      harness: "claude",
      status,
      advice: !!block.tool?.detail?.trim(),
      detail: status === "interrupted" ? t("Interrupted") : "",
    };
  } else {
    const mcpExecute = agent ? undefined : mcpExecuteCall(block);
    row = {
      blockId: block.id,
      ...(agent && block.tool?.agentContext ? { contextUsed: block.tool.agentContext.used } : {}),
      ...(block.agentRun?.workflow ? { workflow: block.agentRun.workflow } : {}),
      ...(block.tool?.callId && !block.agentRun?.workflow ? { callId: block.tool.callId } : {}),
      name: agent
        ? subagentName(block)
        : mcpExecute
          ? mcpExecuteLabel(mcpExecute)
          : toolCallLabel(block),
      kind: agent ? "agent" : "command",
      status,
      model: agent ? subagentModelName(block) : undefined,
      ...(agent
        ? { stepStrip: subagentStepStrip(block.agentRun?.steps ?? [], status === "running") }
        : {}),
      ...(agent && status !== "interrupted"
        ? { detailParts: subagentStatusParts(block, block.agentRun?.steps ?? [], t) }
        : {}),
      detail:
        status === "interrupted"
          ? t("Interrupted")
          : agent
            ? subagentStatusLine(block, block.agentRun?.steps ?? [], t)
            : status === "stopped"
              ? t("stopped by you")
              : mcpExecute
                ? mcpExecuteDockDetail(mcpExecute)
                : "",
      ...(agent && block.agentRun?.startedAt !== undefined
        ? { startedAt: block.agentRun.startedAt }
        : {}),
      ...(agent && block.agentRun?.endedAt !== undefined
        ? { endedAt: block.agentRun.endedAt }
        : {}),
    };
  }
  nativeRows.set(block, { locale, catalog, row });
  return [row];
}

export function groupDockAgents(agents: readonly DockAgent[]) {
  const standalone: DockAgent[] = [];
  const phases = new Map<string, { id: string; phase?: string; agents: DockAgent[] }>();
  for (const agent of agents) {
    if (!agent.workflow) {
      standalone.push(agent);
      continue;
    }
    const { callId, phase } = agent.workflow;
    const id = JSON.stringify([callId, phase]);
    const existing = phases.get(id);
    if (existing) existing.agents.push(agent);
    else phases.set(id, { id, phase, agents: [agent] });
  }
  return { standalone, phases: [...phases.values()] };
}

/**
 * Tracks "finished since you last looked" across renders. Going from busy to
 * idle arms it; new work or the user looking (cleared by the caller) disarms
 * it. A session that was idle when first seen never arms it.
 */
export function nextUnseenDone(unseen: boolean, wasBusy: boolean, busy: boolean): boolean {
  if (busy) return false;
  return unseen || wasBusy;
}

/**
 * One number of the dock header, drawn as a mark and a count. `label` is its wording, for the
 * hint and the accessible name.
 */
export type DockFigure = {
  key: "agents" | "commands" | "tasks" | "waiting" | "done" | "failed" | "stopped" | "interrupted";
  count: number;
  label: string;
};

/**
 * What runs now, by kind, so a count of commands never reads as a count of subagents. A subagent
 * that waits on the user is counted apart: it still runs, but nothing moves until the answer.
 */
export function dockRunningFigures(dock: ActivityDock): DockFigure[] {
  const { agents, commands, tasks, waiting } = dock.runningByKind;
  // Whole sentences per kind and number: a verb wrapped around a noun phrase agrees in English
  // and reads wrong in most other languages.
  const figures: DockFigure[] = [
    {
      key: "agents",
      count: agents,
      label:
        agents === 1
          ? t("{p0} subagent running", { p0: agents })
          : t("{p0} subagents running", { p0: agents }),
    },
    {
      key: "commands",
      count: commands,
      label:
        commands === 1
          ? t("{p0} command running", { p0: commands })
          : t("{p0} commands running", { p0: commands }),
    },
    {
      key: "tasks",
      count: tasks,
      label:
        tasks === 1
          ? t("{p0} background task running", { p0: tasks })
          : t("{p0} background tasks running", { p0: tasks }),
    },
    { key: "waiting", count: waiting, label: t("{p0} waiting for you", { p0: waiting }) },
  ];
  return figures.filter((figure) => figure.count > 0);
}

/** How the rest ended: done, failed, stopped by the user and interrupted, each on its own. */
export function dockOutcomeFigures(dock: ReturnType<typeof dockOutcomeCounts>): DockFigure[] {
  const figures: DockFigure[] = [
    { key: "done", count: dock.finished, label: t("{p0} done", { p0: dock.finished }) },
    { key: "failed", count: dock.failed, label: t("{p0} failed", { p0: dock.failed }) },
    { key: "stopped", count: dock.stopped, label: t("{p0} stopped", { p0: dock.stopped }) },
    {
      key: "interrupted",
      count: dock.interrupted,
      label: t("{p0} interrupted", { p0: dock.interrupted }),
    },
  ];
  return figures.filter((figure) => figure.count > 0);
}

/** "2 agents running, 1 command running, 1 done, 1 failed", leaving out what is zero. */
export function dockCountLabel(dock: ActivityDock): string {
  return [...dockRunningFigures(dock), ...dockOutcomeFigures(dock)]
    .map((figure) => figure.label)
    .join(", ");
}

/** The state line's words, without the clock. */
export function dockStateLabel(dock: ActivityDock): string {
  switch (dock.state) {
    case "working":
      return t("Working");
    case "waiting": {
      if (dock.backgroundAgents === undefined) {
        return t("Waiting on {p0}", { p0: plural(dock.backgroundCount, "background task") });
      }
      const commands = dock.backgroundCount - dock.backgroundAgents;
      const agents = t("Waiting on {p0}", {
        p0: plural(dock.backgroundAgents, "background agent"),
      });
      return commands > 0
        ? t("{p0} and {p1} running", { p0: agents, p1: plural(commands, "command") })
        : agents;
    }
    case "background":
      return t("{p0} running", {
        p0:
          dock.backgroundAgents === dock.backgroundCount
            ? plural(dock.backgroundCount, "background agent")
            : plural(dock.backgroundCount, "background command"),
      });
    case "needs-input":
      return t("Needs your input");
    case "done":
      return t("Done");
    case "idle":
      return "";
  }
}

function plural(count: number, noun: string): string {
  if (noun === "background task")
    return count === 1
      ? t("{p0} background task", { p0: count })
      : t("{p0} background tasks", { p0: count });
  if (noun === "background agent")
    return count === 1
      ? t("{p0} background agent", { p0: count })
      : t("{p0} background agents", { p0: count });
  if (noun === "background command")
    return count === 1
      ? t("{p0} background command", { p0: count })
      : t("{p0} background commands", { p0: count });
  return count === 1 ? t("{p0} command", { p0: count }) : t("{p0} commands", { p0: count });
}
