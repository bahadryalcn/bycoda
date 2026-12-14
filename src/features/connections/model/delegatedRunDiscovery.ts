import type { Session } from "../../sessions";
import { sessionDelegationParent } from "../../../shared/model/host-contracts/delegation";
import type { HostSession, HostSessionSummary, RemoteMachine } from "./protocol";
import { hostSessionCopy } from "./hostSessionCopy";
import { sameProjectPath } from "../../projects/public/recents";
import { isLocalSyncMachine } from "./localSync";
import { sameLocalHostFolder } from "./localHostState";
import { hostSessionBinding, saveHostSessionBinding } from "./sessionExecutionBinding";
import { remoteSessionFor, remoteShellBoundTo, rememberRemoteSession } from "./connections";

// Only an unchanged Host etag reuses the same summary object. A fresh list, a
// different snapshot or an active child must go back through the sync reader.
const settledReads = new WeakMap<HostSession, { summary: HostSessionSummary; child: Session }>();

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
 */
export async function discoverDelegatedRuns(
  parent: Session,
  port: DelegatedDiscoveryPort,
  known: Map<string, HostSession>,
  isCurrent: () => boolean,
  nestedListed: Map<string, number> = new Map(),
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
  const children: Session[] = [];
  // A yielded subagent still needs polling while one of its children runs.
  const runningParents = new Set<string>();
  for (const other of known.values()) {
    if (other.status !== "running") continue;
    const owner = sessionDelegationParent(other.session);
    if (owner) runningParents.add(owner.parentSessionId);
  }
  const nested: { id: string; revision: number; running: boolean }[] = [];
  const adopt = async (ownerId: string): Promise<boolean> => {
    const summaries = await port.list(machine.id, projectId, ownerId);
    for (const summary of summaries) {
      if (!isCurrent()) return false;
      const previous = known.get(summary.id);
      const cached = previous && settledReads.get(previous);
      const reuse =
        previous &&
        previous.status === "idle" &&
        summary.status === "idle" &&
        previous.projectId === projectId &&
        previous.revision === summary.revision &&
        !previous.historyLoading &&
        !previous.session.pendingQuestion &&
        cached?.summary === summary;
      const host = reuse ? previous : await port.read(machine.id, summary.id, previous);
      if (!isCurrent()) return false;
      // Remembered before the filter: a listed session that is not this parent's child
      // is still asked for by revision on the next poll, never as a full snapshot again.
      known.set(summary.id, host);
      const link = sessionDelegationParent(host.session);
      if (host.projectId !== projectId || link?.parentSessionId !== ownerId) continue;
      const child = adoptChild(host, reuse ? cached.child : undefined);
      if (host.status === "idle" && (!reuse || cached.child !== child))
        settledReads.set(host, { summary, child });
      children.push(child);
      const running = host.status === "running" || runningParents.has(host.session.id);
      if (
        ownerId === hostParentId &&
        link.kind === "subagent" &&
        (running || nestedListed.get(host.session.id) !== host.revision)
      ) {
        nested.push({ id: host.session.id, revision: host.revision, running });
      }
    }
    return true;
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
  if (!(await adopt(hostParentId))) return [];
  for (const { id, revision, running } of nested) {
    if (!(await adopt(id))) return [];
    if (running) nestedListed.delete(id);
    else nestedListed.set(id, revision);
  }
  return children;
}
