import { remoteSessionFor } from "../../../connections/public/connections";
import {
  delegatedChildren,
  delegatedDockAgents,
  delegationParentOf,
  sessionSubagents,
  sessionWait,
  waitStillWorking,
  type DockAgent,
} from "../../../sessions/public/liveSubagents";
import {
  sessionDisplayTitle,
  sessionNeedsInput,
  type HarnessId,
  type Session,
} from "../../../sessions/public/session";

export type VoiceLiveState = "needs-input" | "working" | "waiting";

export type VoiceLiveSession = {
  id: string;
  cwd: string;
  title: string;
  state: VoiceLiveState;
  /** Running runs only: native subagents and delegated children, at any depth. */
  subagents: readonly DockAgent[];
};

export type VoiceLiveSummary = {
  sessions: readonly VoiceLiveSession[];
  working: number;
  needsInput: number;
  subagents: number;
};

/** A session another window runs or a Host lists without it being open here (`LiveAgent` fits). */
export type VoiceElsewhereSession = {
  id: string;
  cwd: string;
  title: string;
  harness: HarnessId;
  done: boolean;
  needsApproval: boolean;
  issue?: unknown;
  waiting?: unknown;
};

const stateOrder: Record<VoiceLiveState, number> = { "needs-input": 0, working: 1, waiting: 2 };

/**
 * Running subagent rows of one session; a mounted child's own status beats its transcript card.
 * A delegated child always works in its parent's project, so the parent's scope check covers it.
 */
function runningSubagents(
  sessions: readonly Session[],
  owner: Session,
  visited = new Set<string>(),
): { rows: DockAgent[]; children: Session[] } {
  visited.add(owner.id);
  const children = delegatedChildren(sessions, owner.id).filter((child) => !visited.has(child.id));
  const delegated = delegatedDockAgents(children, undefined);
  const delegatedIds = new Set(delegated.map((agent) => agent.blockId));
  const native = (owner.busy ? sessionSubagents(owner.blocks, true) : []).filter(
    (agent) => !delegatedIds.has(agent.blockId),
  );
  const rows = [...native, ...delegated].filter((agent) => agent.status === "running");
  for (const child of children) rows.push(...runningSubagents(sessions, child, visited).rows);
  return { rows, children };
}

/**
 * What runs right now inside the voice scope. A session counts once: delegated children and
 * orchestration workers belong to their lead, never to the session count. Queued messages and
 * finished runs are not running work.
 */
export function voiceLiveSessions(
  sessions: readonly Session[],
  {
    visible,
    elsewhere = [],
  }: {
    /** Locked, private and out-of-scope projects answer false. */
    visible: (cwd: string) => boolean;
    elsewhere?: readonly VoiceElsewhereSession[];
  },
): VoiceLiveSummary {
  const rows: VoiceLiveSession[] = [];
  const known = new Set<string>();
  const eligible = sessions.filter((session) => !session.worktreeRemoved && visible(session.cwd));
  for (const session of sessions) {
    known.add(session.id);
    const hostId = remoteSessionFor(session.id);
    if (hostId) known.add(hostId);
  }
  for (const session of eligible) {
    if (session.orchestrationLeadId || delegationParentOf(session)) continue;
    const { rows: subagents, children } = runningSubagents(eligible, session);
    const wait = sessionWait(session, children);
    const working =
      (session.busy || session.continuingElsewhere) && (!wait || waitStillWorking(wait));
    const state: VoiceLiveState | undefined = sessionNeedsInput(session)
      ? "needs-input"
      : working
        ? "working"
        : wait || subagents.length
          ? "waiting"
          : undefined;
    if (!state) continue;
    rows.push({
      id: session.id,
      cwd: session.cwd,
      title: sessionDisplayTitle(session.title, session.harness),
      state,
      subagents,
    });
  }
  for (const agent of elsewhere) {
    if (known.has(agent.id) || agent.done || agent.issue || !visible(agent.cwd)) continue;
    known.add(agent.id);
    rows.push({
      id: agent.id,
      cwd: agent.cwd,
      title: sessionDisplayTitle(agent.title, agent.harness),
      state: agent.needsApproval ? "needs-input" : agent.waiting ? "waiting" : "working",
      subagents: [],
    });
  }
  rows.sort((a, b) => stateOrder[a.state] - stateOrder[b.state]);
  return {
    sessions: rows,
    working: rows.filter((row) => row.state === "working").length,
    needsInput: rows.filter((row) => row.state === "needs-input").length,
    subagents: rows.reduce((total, row) => total + row.subagents.length, 0),
  };
}
