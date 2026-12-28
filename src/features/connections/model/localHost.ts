import { invoke, isTauri } from "@tauri-apps/api/core";
import { PROJECTLESS_PROJECT_ID } from "../../../shared/model/host-contracts/projectless-sessions";
import { forEachConcurrent } from "../../../shared/lib/concurrent";
import { FAILURE_RETRY_DELAYS_MS } from "../../../shared/ui/reportFailure";
import {
  COMPOSER_DRAFTS_LIST_METHOD,
  COMPOSER_DRAFTS_SCOPED_CAPABILITY,
} from "../../../shared/model/host-contracts/composer-drafts";
import { loadRemoteCapabilities, remoteRequest } from "./connections";
import { isLocalSyncMachine } from "./localSync";
import { isTransientTransportError } from "./remoteFailure";
import {
  forgetLocalHostProject,
  isLocalProjectCwd,
  localHostChanged,
  localHostIdentity,
  localHostProject,
  localHostProjectKey,
  pruneLocalHostSessions,
  replaceLocalHostProjects,
  setLocalHostMachine,
  setLocalHostProject,
  setLocalHostProjectSessions,
  type LocalHostIdentity,
} from "./localHostState";
import type { HostProject, HostSessionSummary, MachineChanges, RemoteMachine } from "./protocol";

/**
 * Talks to this computer's Host for every local project, through the same RPCs a remote machine
 * answers. The state it fills lives in `localHostState`.
 */
let identityPending: Promise<LocalHostIdentity> | undefined;
const projectPending = new Map<string, Promise<HostProject>>();
const etags = new Map<string, string>();
let refreshing: Promise<void> | undefined;
let indexed = false;
/** Whether the last read left out a project the Host could not list. */
let incomplete = false;
/** Projects whose session list the last read confirmed; the others are unknown, not empty. */
const readProjects = new Set<string>();
const unreadProject = (project: HostProject | undefined): boolean =>
  !!project && !readProjects.has(project.id);

/** Resolves this computer's Host once; later calls share the result. */
export function ensureLocalHost(): Promise<LocalHostIdentity> {
  const known = localHostIdentity();
  if (known) return Promise.resolve(known);
  identityPending ??= (async () => {
    if (!isTauri()) throw new Error("This computer's Host is unavailable.");
    const found = await invoke<RemoteMachine | null>("local_host_connect");
    if (!found || !isLocalSyncMachine(found))
      throw new Error("This computer's Host is unavailable.");
    return setLocalHostMachine(found);
  })().finally(() => {
    identityPending = undefined;
  });
  return identityPending;
}

/**
 * One Host RPC on this computer's Host. The renderer owns no data: notes, drafts, reminders,
 * usage, checkpoints and provider probes all go through here, like a remote machine.
 */
export async function localHostRequest<T>(
  method: string,
  params: unknown = {},
  userInitiated = false,
): Promise<T> {
  const host = await ensureLocalHost();
  if (
    method === COMPOSER_DRAFTS_LIST_METHOD &&
    params &&
    typeof params === "object" &&
    "scope" in params
  ) {
    const capabilities = await loadRemoteCapabilities(host.environmentId).catch(() => undefined);
    if (!capabilities?.includes(COMPOSER_DRAFTS_SCOPED_CAPABILITY)) params = {};
  }
  return remoteRequest<T>(host.machineId, method, params, false, userInitiated, host.environmentId);
}

/** Registers (or finds) the Host project for a local folder. */
export function ensureLocalHostProject(cwd: string): Promise<HostProject> {
  const key = localHostProjectKey(cwd);
  const known = localHostProject(cwd);
  if (known) return Promise.resolve(known);
  let pending = projectPending.get(key);
  if (!pending) {
    pending = (async () => {
      const host = await ensureLocalHost();
      const project = await remoteRequest<HostProject>(
        host.machineId,
        "projects.open",
        { cwd },
        false,
        true,
        host.environmentId,
      );
      if (!project?.id || !project.cwd) throw new Error("The Host did not confirm this project.");
      setLocalHostProject(project);
      localHostChanged();
      return project;
    })().finally(() => projectPending.delete(key));
    projectPending.set(key, pending);
  }
  return pending;
}

type SessionListReply =
  | HostSessionSummary[]
  | { unchanged: true; etag: string }
  | { etag: string; sessions: HostSessionSummary[] };

/** Chats without a project: the Host lists their sessions, but never the scope as a project. */
const PROJECTLESS: HostProject = { id: PROJECTLESS_PROJECT_ID, cwd: "~", name: "~" };
const SESSION_LIST_CONCURRENCY = 8;

let changeInstance: string | undefined;

/** The local Host uses the same per-project etag for machine.changes and sessions.list.
 * Only skip scopes explicitly covered by an unchanged poll. Changed scopes still use
 * the regular list reader, including its retry, projectless and pruning rules. */
async function unchangedProjects(host: LocalHostIdentity, scopes: HostProject[]) {
  const cached = scopes.filter(({ id }) => etags.has(id));
  const unchanged = new Set<string>();
  if (cached.length < SESSION_LIST_CONCURRENCY) return unchanged;
  try {
    const poll = (projects: HostProject[]) =>
      remoteRequest<MachineChanges>(
        host.machineId,
        "machine.changes",
        {
          instanceId: changeInstance,
          projectIndexRead: true,
          sessions: [],
          projects: projects.map(({ id }) => ({ projectId: id, known: etags.get(id) })),
          waitMs: 0,
        },
        false,
        false,
        host.environmentId,
      );
    // Establish the instance without requesting a reset snapshot of every project.
    if (!changeInstance) {
      // An empty subscription means release on the native control lane.
      const initial = await poll(cached.slice(0, 1));
      if (!initial?.instanceId) return unchanged;
      changeInstance = initial.instanceId;
    }
    for (let i = 0; i < cached.length; i += 32) {
      const batch = cached.slice(i, i + 32);
      const reply = await poll(batch);
      if (
        reply.reset !== false ||
        reply.instanceId !== changeInstance ||
        !Array.isArray(reply.projects)
      ) {
        changeInstance = undefined;
        unchanged.clear();
        break;
      }
      const changed = new Set(reply.projects.map(({ projectId }) => projectId));
      for (const { id } of batch) {
        if (reply.checkedProjects && !reply.checkedProjects.includes(id)) continue;
        if (!changed.has(id)) unchanged.add(id);
      }
    }
  } catch {
    // Older Hosts and failed change reads fall back to the existing per-project path.
    changeInstance = undefined;
    unchanged.clear();
  }
  return unchanged;
}

/** Retry a single index read while the local Host restarts or drains its startup work. */
async function readLocalIndex<T>(read: () => Promise<T>): Promise<T> {
  for (const delay of FAILURE_RETRY_DELAYS_MS) {
    try {
      return await read();
    } catch (error) {
      if (!isTransientTransportError(error)) throw error;
      await new Promise<void>((resolve) => setTimeout(resolve, delay));
    }
  }
  return read();
}

/**
 * Re-reads the project list and every project's session list from the Host, and the chats
 * without a project. A quiet poll checks up to 32 cached projects per request.
 */
export function refreshLocalHostSessions(): Promise<void> {
  refreshing ??= (async () => {
    const host = await ensureLocalHost();
    const projects = await readLocalIndex(() =>
      remoteRequest<HostProject[]>(
        host.machineId,
        "projects.list",
        {},
        false,
        false,
        host.environmentId,
      ),
    );
    // One whole-list replace: the folder's first row wins in the Host's order, never the last.
    let dirty = replaceLocalHostProjects(projects);
    const scopes = [...projects, PROJECTLESS];
    const unchanged = await unchangedProjects(host, scopes);
    const readProject = async (project: HostProject) => {
      if (unchanged.has(project.id)) {
        readProjects.add(project.id);
        return;
      }
      const reply = await readLocalIndex(() =>
        remoteRequest<SessionListReply>(
          host.machineId,
          "sessions.list",
          // "" asks for an etag. Without `known` the Host answers the bare list, which names
          // none, so every later read would transfer and replace the whole list again.
          { projectId: project.id, known: etags.get(project.id) ?? "" },
          false,
          false,
          host.environmentId,
        ),
      );
      readProjects.add(project.id);
      if (!Array.isArray(reply) && "unchanged" in reply) return;
      let list = Array.isArray(reply) ? reply : reply.sessions;
      if (!Array.isArray(reply)) etags.set(project.id, reply.etag);
      // The Host names each chat's private scratch folder; here it belongs to no folder.
      if (project === PROJECTLESS)
        list = list.map((summary) => ({ ...summary, cwd: PROJECTLESS.cwd }));
      if (setLocalHostProjectSessions(project, list)) dirty = true;
    };
    try {
      const failures: unknown[] = [];
      // Every list is read even after a failure, and all settle before `refreshing` is released,
      // so a retry cannot overlap them. A hung read holds only its own slot.
      await forEachConcurrent(scopes, SESSION_LIST_CONCURRENCY, (project) =>
        readProject(project).catch((reason: unknown) => {
          readProjects.delete(project.id);
          failures.push(reason);
        }),
      );
      // One unreadable project must not hide the others: the first index shows what loaded.
      // Totals over the lists change their meaning with it, even when no row changes.
      if (incomplete !== failures.length > 0) {
        incomplete = failures.length > 0;
        dirty = true;
      }
      if (!indexed && (!failures.length || !projects.every(unreadProject))) {
        indexed = true;
        dirty = true;
      }
      // An incomplete read proves nothing about what is gone.
      if (failures.length) throw failures[0];
      const listed = new Set(scopes.map((scope) => scope.id));
      if (pruneLocalHostSessions(listed)) dirty = true;
      // The rows of an unlisted project are gone: listed again, it is read in full.
      for (const id of etags.keys()) if (!listed.has(id)) etags.delete(id);
      for (const id of readProjects) if (!listed.has(id)) readProjects.delete(id);
    } finally {
      if (dirty) localHostChanged();
    }
  })().finally(() => {
    refreshing = undefined;
  });
  return refreshing;
}

/**
 * A project folder moved: the Host files its sessions under the new folder. Needs the Host RPC
 * `projects.rebase` (see temp/local/single-owner/host-gaps.md).
 */
export async function rebaseLocalHostProject(fromCwd: string, toCwd: string): Promise<void> {
  const host = await ensureLocalHost();
  await remoteRequest(
    host.machineId,
    "projects.rebase",
    { fromCwd, toCwd },
    false,
    true,
    host.environmentId,
  );
  forgetLocalHostProject(fromCwd);
  indexed = false;
  await whenLocalHostIndexed(toCwd);
}

/** Whether this computer's Host sessions were read; a project the Host could not list is missing. */
export function localHostIndexed(): boolean {
  return indexed;
}

/** Whether the last read missed a project: an unknown session may then still exist on the Host. */
export function localHostIncomplete(): boolean {
  return incomplete;
}

/**
 * Resolves once the Host's sessions were read; rejects while the Host is down. A project the Host
 * could not list does not hold back the others, so name the folder when a missing session would
 * count as deleted: then its own list must have been read.
 */
export async function whenLocalHostIndexed(cwd?: string): Promise<void> {
  const missing = () => cwd !== undefined && unreadProject(localHostProject(cwd));
  if (indexed && !missing()) return;
  await refreshLocalHostSessions().catch((error: unknown) => {
    if (!indexed || missing()) throw error;
  });
}

const RETRY_MS = 2000;
const UNREAD_RETRY_MS = 30_000;

/**
 * Keeps this computer's Host resolved and indexed while the workspace is mounted, and makes sure
 * every open local folder has its Host project, so a session's owner is known before it sends.
 * `openFolders` returns the cwd of each open session; `subscribe` fires when that set changes.
 */
export function startLocalHostIndex(
  openFolders: () => readonly string[],
  subscribe: (listener: () => void) => () => void,
): () => void {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let refusedEnvironmentId: string | undefined;
  const refused = new Set<string>();
  const syncProjects = () => {
    const environmentId = localHostIdentity()?.environmentId;
    if (!environmentId) return;
    if (refusedEnvironmentId !== environmentId) {
      refusedEnvironmentId = environmentId;
      refused.clear();
    }
    const open = new Set(openFolders());
    const openKeys = new Set<string>();
    for (const cwd of open) {
      if (isLocalProjectCwd(cwd)) openKeys.add(localHostProjectKey(cwd));
    }
    for (const key of refused) {
      if (!openKeys.has(key)) refused.delete(key);
    }
    for (const cwd of open) {
      if (!isLocalProjectCwd(cwd) || localHostProject(cwd)) continue;
      const key = localHostProjectKey(cwd);
      if (refused.has(key)) continue;
      // A refused folder stays unowned; the send path reports it with the Host's reason.
      // Remember non-transient refusals so shell updates do not repeat doomed opens.
      void ensureLocalHostProject(cwd).catch((error: unknown) => {
        if (!stopped && !isTransientTransportError(error) && refusedEnvironmentId === environmentId)
          refused.add(key);
      });
    }
  };
  let retryMs = RETRY_MS;
  const connect = () => {
    timer = undefined;
    const read =
      indexed && incomplete
        ? refreshLocalHostSessions().catch(() => undefined)
        : whenLocalHostIndexed();
    void read
      .then(() => {
        if (stopped) return;
        syncProjects();
        if (!incomplete) return;
        // The rest is shown already; ask again for what the Host could not list, less and less often.
        timer = setTimeout(connect, retryMs);
        retryMs = Math.min(retryMs * 2, UNREAD_RETRY_MS);
      })
      .catch(() => {
        // The Host may still be starting; try again until it answers.
        if (!stopped) timer = setTimeout(connect, RETRY_MS);
      });
  };
  connect();
  const unsubscribe = subscribe(() => {
    if (localHostIdentity()) syncProjects();
  });
  return () => {
    stopped = true;
    clearTimeout(timer);
    unsubscribe();
  };
}
