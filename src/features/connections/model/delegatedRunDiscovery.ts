import type { Session } from "../../sessions";
import { sessionDelegationParent } from "../../../shared/model/host-contracts/delegation";
import { forEachConcurrent } from "../../../shared/lib/concurrent";
import type { HostSession, HostSessionSummary, RemoteMachine } from "./protocol";
import { hostSessionCopy } from "./hostSessionCopy";
import { sameProjectPath } from "../../projects/public/recents";
import { isLocalSyncMachine } from "./localSync";
import { sameLocalHostFolder } from "./localHostState";
import { hostSessionBinding, saveHostSessionBinding } from "./sessionExecutionBinding";
import { remoteSessionFor, remoteShellBoundTo, rememberRemoteSession } from "./connections";
import { settledRunBlocks } from "../../sessions/public/settledRunBlocks";

/** A finished child as its rows need it. `host` has no command output, so it is no sync base. */
type SettledRun = { host: HostSession; child: Session };

/**
 * The finished children of each owner, by Host id. They outlive one discovery: a chat that is
 * shown again must not read hundreds of unchanged transcripts from the Host once more.
 */
const settledRuns = new Map<string, Map<string, SettledRun>>();
const SETTLED_OWNERS = 32;

function settledRunsOf(owner: string, summaries: HostSessionSummary[]): Map<string, SettledRun> {
  const runs = settledRuns.get(owner) ?? new Map<string, SettledRun>();
  const listed = new Set(summaries.map((summary) => summary.id));
  for (const id of runs.keys()) if (!listed.has(id)) runs.delete(id);
  settledRuns.delete(owner);
  // Most children own none: their empty lists must not push out a real one.
  if (!listed.size) return runs;
  settledRuns.set(owner, runs);
  while (settledRuns.size > SETTLED_OWNERS) settledRuns.delete(settledRuns.keys().next().value!);
  return runs;
}

/** Whether the Host still lists this exact finished child. Older Hosts omit some fields. */
function stillSettled({ host }: SettledRun, summary: HostSessionSummary): boolean {
  const same = <T>(listed: T | undefined, read: T | undefined) =>
    listed === undefined || read === undefined || listed === read;
  return (
    host.status === summary.status &&
    host.revision === summary.revision &&
    same(summary.sourceEpoch, host.sourceEpoch) &&
    same(summary.authorityGeneration, host.authorityGeneration)
  );
}

/** The Host's snapshot of a finished child without what only its opened panel shows. */
function settledHost(host: HostSession, summary: HostSessionSummary): HostSession | undefined {
  if (
    host.status === "running" ||
    host.revision !== summary.revision ||
    host.historyLoading ||
    host.session.pendingQuestion
  )
    return undefined;
  return { ...host, session: { ...host.session, blocks: settledRunBlocks(host.session.blocks) } };
}

/** Requests one discovery keeps open at a time, the same as a machine's cold-sync budget. */
const READS_AT_ONCE = 3;

export type DelegatedDiscoveryPort = {
  host(cwd: string): Promise<{ machine: RemoteMachine; projectId: string }>;
  list(
    machineId: string,
    projectId: string,
    parentSessionId: string,
  ): Promise<HostSessionSummary[]>;
  read(machineId: string, id: string, known?: HostSession): Promise<HostSession>;
};

/**
 * Internal hydration only: callers never open a tab or change active selection.
 * A subagent's own subagents (one level, the Host's limit) are read while that
 * subtree runs and once it settles. A later parent revision can add another child.
 * `onChild` gets each child as soon as it is read, running ones first: a conversation
 * can own dozens of finished subagents, and the live ones must not wait for them.
 */
export async function discoverDelegatedRuns(
  parent: Session,
  port: DelegatedDiscoveryPort,
  known: Map<string, HostSession>,
  isCurrent: () => boolean,
  nestedListed: Map<string, number> = new Map(),
  onChild?: (child: Session) => void,
): Promise<Session[]> {
  const binding = hostSessionBinding(parent);
  // A conversation the Host has never created cannot have subagents: no request, no error.
  if (binding?.created === false) return [];
  const hostParentId = binding?.sessionId ?? remoteSessionFor(parent.id) ?? parent.id;
  const { machine, projectId: folderProjectId } = await port.host(parent.cwd);
  if (
    binding &&
    (machine.environmentId !== binding.environmentId ||
      machine.id !== binding.machineId ||
      // The session may live under another row of the same folder; any other project is a change.
      (folderProjectId !== binding.projectId &&
        !(isLocalSyncMachine(machine) && sameLocalHostFolder(binding.projectId, folderProjectId))))
  )
    throw new Error(
      "The parent conversation's Host changed. Reconnect before loading its subagents.",
    );
  // Children live under the parent's own project, not the folder's first row.
  const projectId = binding?.projectId ?? folderProjectId;
  // A yielded subagent still needs polling while one of its children runs.
  const runningParents = new Set<string>();
  for (const other of known.values()) {
    if (other.status !== "running") continue;
    const owner = sessionDelegationParent(other.session);
    if (owner) runningParents.add(owner.parentSessionId);
  }
  const nested: { id: string; revision: number; running: boolean }[] = [];
  /** The owner's children in the Host's order, whatever order their reads finished in. */
  const adopt = async (ownerId: string, readsAtOnce: number): Promise<Session[]> => {
    const summaries = await port.list(machine.id, projectId, ownerId);
    const settled = settledRunsOf(
      JSON.stringify([machine.environmentId, projectId, ownerId]),
      summaries,
    );
    const adopted = new Map<HostSessionSummary, Session>();
    const urgentFirst = [...summaries].sort(
      (a, b) =>
        Number(b.status === "running") - Number(a.status === "running") ||
        (b.updatedAt || 0) - (a.updatedAt || 0),
    );
    const readChild = async (summary: HostSessionSummary) => {
      const kept = settled.get(summary.id);
      const reused = kept && stillSettled(kept, summary) ? kept : undefined;
      const read =
        reused?.host ?? (await port.read(machine.id, summary.id, known.get(summary.id)));
      if (!isCurrent()) return;
      const link = sessionDelegationParent(read.session);
      if (read.projectId !== projectId || link?.parentSessionId !== ownerId) {
        // A listed session that is not this parent's child is still asked for by revision
        // on the next poll, never as a full snapshot again.
        known.set(summary.id, read);
        return;
      }
      const finished = reused?.host ?? settledHost(read, summary);
      const host = finished ?? read;
      const child = adoptChild(host, reused?.child);
      // A shortened transcript has no place to continue from.
      if (finished) child.adoptedBase = undefined;
      if (finished) {
        settled.set(summary.id, { host: finished, child });
        known.delete(summary.id);
      } else {
        settled.delete(summary.id);
        known.set(summary.id, read);
      }
      adopted.set(summary, child);
      const running = host.status === "running" || runningParents.has(host.session.id);
      if (
        ownerId === hostParentId &&
        link.kind === "subagent" &&
        (running || nestedListed.get(host.session.id) !== host.revision)
      ) {
        nested.push({ id: host.session.id, revision: host.revision, running });
      }
      onChild?.(child);
    };
    await forEachConcurrent(urgentFirst, readsAtOnce, readChild, isCurrent);
    return summaries.flatMap((summary) => adopted.get(summary) ?? []);
  };
  const adoptChild = (host: HostSession, cached?: Session): Session => {
    // Always revalidate bindings, even when the displayed snapshot is unchanged.
    let child =
      cached?.cwd === parent.cwd &&
      !host.session.submittedQuestions &&
      !!cached.hostBinding === isLocalSyncMachine(machine)
        ? cached
        : hostSessionCopy(host, parent.cwd, sameProjectPath);
    if (child !== cached) {
      // Copy input requests so local UI state cannot mutate Host data.
      child.pendingQuestion = host.session.pendingQuestion
        ? structuredClone(host.session.pendingQuestion)
        : undefined;
      child.submittedQuestions = host.session.submittedQuestions
        ? structuredClone(host.session.submittedQuestions)
        : undefined;
    }
    if (isLocalSyncMachine(machine)) {
      child = saveHostSessionBinding(child, {
        kind: "local-host",
        machineId: machine.id,
        environmentId: machine.environmentId,
        projectId,
        sessionId: host.session.id,
        authorityGeneration: host.authorityGeneration ?? null,
        created: true,
      });
    } else {
      const existing = remoteSessionFor(child.id);
      if (
        (existing && existing !== host.session.id) ||
        remoteShellBoundTo(host.session.id, child.id)
      )
        throw new Error("The delegated conversation is bound to another session.");
      if (!existing) rememberRemoteSession(child.id, host.session.id);
      if (remoteSessionFor(child.id) !== host.session.id)
        throw new Error("The delegated conversation binding could not be saved.");
    }
    // The pane groups by its local parent identity while all commands retain Host IDs.
    return child;
  };
  const children = await adopt(hostParentId, READS_AT_ONCE);
  const grandchildren: Session[][] = [];
  await forEachConcurrent(
    nested,
    READS_AT_ONCE,
    async ({ id, revision, running }, index) => {
      // One read each: the subagents already share the budget between them.
      grandchildren[index] = await adopt(id, 1);
      if (!isCurrent()) return;
      if (running) nestedListed.delete(id);
      else nestedListed.set(id, revision);
    },
    isCurrent,
  );
  return isCurrent() ? [...children, ...grandchildren.flat()] : [];
}
