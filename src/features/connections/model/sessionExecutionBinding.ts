import type { Session } from "../../sessions";
import { PROJECTLESS_PROJECT_ID } from "../../../shared/model/host-contracts/projectless-sessions";
import type { RemoteProject } from "./remoteProjects";
import {
  isLocalProjectCwd,
  localHostIdentity,
  localHostProject,
  localHostRevision,
  localHostSessionRow,
  subscribeLocalHost,
} from "./localHostState";

/**
 * The Host owner of a session. Every session whose project is local belongs to this computer's
 * Host; the owner is derived from the project and the Host's session index, never stored.
 */
export type HostSessionBinding = {
  kind: "local-host";
  machineId: string;
  environmentId: string;
  projectId: string;
  sessionId: string;
  /** Null until the Host reports a migration floor for the session. */
  authorityGeneration: number | null;
  /** True once the Host has the session (listed, or its first turn was acknowledged). */
  created: boolean;
};

export type SessionScope = Pick<Session, "id" | "hostBinding"> &
  Partial<Pick<Session, "cwd" | "remoteExecutionEnvironmentId">>;

/** Owners recorded in memory for sessions the Host index does not list yet. */
const known = new Map<string, HostSessionBinding>();
let ownRevision = 0;
const listeners = new Set<() => void>();

function publish(): void {
  ownRevision += 1;
  for (const listener of Array.from(listeners)) listener();
}

/** Current owner revision: moves when the local Host, its index or a recorded owner changes. */
export function hostSessionBindingRevision(): number {
  return localHostRevision() * 1_000_000 + ownRevision;
}

/** Subscribe to owner changes, for the binding hooks. */
export function subscribeHostSessionBindings(listener: () => void): () => void {
  listeners.add(listener);
  const stop = subscribeLocalHost(listener);
  return () => {
    listeners.delete(listener);
    stop();
  };
}

/** Finds the folder of an open session by id; set by the workspace that holds the sessions. */
let openSessionFolder: (sessionId: string) => string | undefined = () => undefined;
export function registerOpenSessionFolders(lookup: (sessionId: string) => string | undefined) {
  openSessionFolder = lookup;
}

function cwdOf(session: SessionScope): string | undefined {
  if (session.cwd !== undefined) return session.cwd;
  return localHostSessionRow(session.id)?.cwd ?? openSessionFolder(session.id);
}

/** The Host project id a local session belongs to, when the Host has confirmed it. */
function projectIdOf(session: SessionScope, cwd: string | undefined): string | undefined {
  const row = localHostSessionRow(session.id);
  if (row) return row.projectId;
  if (cwd === "~" && !session.remoteExecutionEnvironmentId) return PROJECTLESS_PROJECT_ID;
  return isLocalProjectCwd(cwd) ? localHostProject(cwd)?.id : undefined;
}

export function hostSessionBinding(session: SessionScope): HostSessionBinding | undefined {
  const identity = localHostIdentity();
  const recorded = known.get(session.id) ?? session.hostBinding;
  if (recorded && !isLocalOwner(recorded, identity)) return recorded;
  const cwd = cwdOf(session);
  const local =
    isLocalProjectCwd(cwd) || (cwd === "~" && !session.remoteExecutionEnvironmentId) || !!recorded;
  if (!local || !identity) return undefined;
  // A session the Host has acknowledged keeps its own recorded project until the index lists it:
  // the folder's first row may differ from the row it lives under.
  const projectId =
    localHostSessionRow(session.id)?.projectId ??
    (recorded?.created ? recorded.projectId : undefined) ??
    projectIdOf(session, cwd) ??
    recorded?.projectId;
  if (!projectId) return undefined;
  const row = localHostSessionRow(session.id);
  return {
    kind: "local-host",
    machineId: identity.machineId,
    environmentId: identity.environmentId,
    projectId,
    sessionId: session.id,
    authorityGeneration: row?.summary.authorityGeneration ?? recorded?.authorityGeneration ?? null,
    created: !!row || !!recorded?.created,
  };
}

function isLocalOwner(
  binding: HostSessionBinding,
  identity: ReturnType<typeof localHostIdentity>,
): boolean {
  return !!identity && binding.environmentId === identity.environmentId;
}

/**
 * Whether the session works on this computer, so the app itself can reach its folder. A
 * Host-backed session may belong to any computer's Host, so being Host-backed never says this.
 */
export function sessionRunsHere(session: SessionScope): boolean {
  const here = localHostIdentity()?.environmentId;
  const owner = hostSessionBinding(session)?.environmentId;
  if (owner && owner !== here) return false;
  const target = session.remoteExecutionEnvironmentId;
  return isLocalProjectCwd(session.cwd) || (session.cwd === "~" && (!target || target === here));
}

const bindingReads = new Map<
  string,
  {
    hostBinding: HostSessionBinding | undefined;
    cwd: string | undefined;
    value: HostSessionBinding | undefined;
  }
>();
let bindingReadsRevision = -1;

/** `hostSessionBinding` with one result identity per state, so a snapshot read stays stable. */
export function hostSessionBindingSnapshot(session: SessionScope): HostSessionBinding | undefined {
  const revision = hostSessionBindingRevision();
  if (bindingReadsRevision !== revision) {
    bindingReads.clear();
    bindingReadsRevision = revision;
  }
  const cached = bindingReads.get(session.id);
  if (cached && cached.hostBinding === session.hostBinding && cached.cwd === session.cwd)
    return cached.value;
  const value = hostSessionBinding(session);
  bindingReads.set(session.id, { hostBinding: session.hostBinding, cwd: session.cwd, value });
  return value;
}

/** Records a session's owner (a delegated child, a branch) before the Host index lists it. */
export function saveHostSessionBinding(shell: Session, binding: HostSessionBinding): Session {
  // Stream deltas re-save the same owner; publishing then re-renders every binding subscriber.
  if (!sameBinding(known.get(shell.id), binding)) {
    known.set(shell.id, binding);
    publish();
  }
  return sameBinding(shell.hostBinding, binding) ? shell : { ...shell, hostBinding: binding };
}

function sameBinding(a: HostSessionBinding | undefined, b: HostSessionBinding): boolean {
  return (
    !!a &&
    a.kind === b.kind &&
    a.machineId === b.machineId &&
    a.environmentId === b.environmentId &&
    a.projectId === b.projectId &&
    a.sessionId === b.sessionId &&
    a.authorityGeneration === b.authorityGeneration &&
    a.created === b.created
  );
}

/**
 * Drops the owner recorded for an unsent session before it moves to another folder, so its owner
 * comes from the new folder. An owner the Host acknowledged stays.
 */
export function forgetUnsentHostSessionBinding(sessionId: string): void {
  const recorded = known.get(sessionId);
  if (!recorded || recorded.created) return;
  known.delete(sessionId);
  publish();
}

/**
 * The binding a Host receipt or snapshot acknowledges. Pure validation: it throws when the Host
 * returned another session or moved its authority generation backwards.
 */
export function acknowledgedHostSessionBinding(
  shell: SessionScope,
  sessionId: string,
  authorityGeneration: number | undefined,
): HostSessionBinding | undefined {
  const binding = hostSessionBinding(shell);
  if (!binding) return undefined;
  if (
    binding.sessionId !== sessionId ||
    (authorityGeneration !== undefined &&
      (!Number.isSafeInteger(authorityGeneration) || authorityGeneration < 1)) ||
    (binding.authorityGeneration !== null &&
      (authorityGeneration === undefined || authorityGeneration < binding.authorityGeneration))
  )
    throw new Error("The Host returned a different session owner.");
  return { ...binding, created: true, authorityGeneration: authorityGeneration ?? null };
}

export function acknowledgeHostSessionBinding(
  shell: Session,
  sessionId: string,
  authorityGeneration: number | undefined,
): void {
  const binding = acknowledgedHostSessionBinding(shell, sessionId, authorityGeneration);
  if (binding) saveHostSessionBinding(shell, binding);
}

export function hostExecutionProject(shell: Session): RemoteProject | undefined {
  const binding = hostSessionBinding(shell);
  return binding
    ? {
        key: shell.cwd,
        cwd: shell.cwd,
        environmentId: binding.environmentId,
        projectId: binding.projectId,
      }
    : undefined;
}
