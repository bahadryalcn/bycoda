import type { SessionSummary } from "../../features/sessions/data/sessionStore";
import { globalSessionKey } from "../../features/sessions/model/globalRecentSessions";
import { listedSessionTurnStatus } from "../../features/sessions/model/sessionIssue";
import type { LiveAgent } from "../../features/sessions/model/liveAgents";
import type { RemoteRailSession } from "../../features/connections/model/remoteRailSessions";
import { pathKey, sameProjectPath } from "../../shared/lib/paths";
import type { HostSessionSummary } from "../../features/connections/model/protocol";
import { parseRemotePath, remotePath } from "../../features/connections/model/remoteProjects";
import {
  isListedConversation,
  sessionBackgroundOwner,
  sessionDelegationParent,
} from "../../shared/model/host-contracts/delegation";

export function projectSessionCollection(
  remote: boolean,
  remoteSessions: readonly HostSessionSummary[],
  sessions: SessionSummary[],
  cwd: string,
  showBackground = false,
): SessionSummary[] {
  const listed = (session: unknown) => isListedConversation(session, showBackground);
  return remote
    ? remoteSessions.filter(listed).map((session) => remoteSessionSummary(session, cwd))
    : sessions.filter(listed);
}

export function remoteSessionSummary(session: HostSessionSummary, cwd: string): SessionSummary {
  const project = parseRemotePath(cwd);
  const projectHostCwd = project ? project.hostPath : cwd;
  const rawWorktree =
    session.worktreeCwd ??
    (session.cwd &&
    !sameProjectPath(session.cwd, projectHostCwd) &&
    !sameProjectPath(session.cwd, cwd)
      ? session.cwd
      : undefined);
  const checkout =
    rawWorktree &&
    !sameProjectPath(rawWorktree, projectHostCwd) &&
    !sameProjectPath(rawWorktree, cwd)
      ? rawWorktree
      : undefined;
  return {
    id: session.id,
    delegationParent: sessionDelegationParent(session) ?? null,
    backgroundOwner: sessionBackgroundOwner(session),
    startedBy: session.startedBy,
    cwd,
    harness: session.harness,
    providerHistory: session.providerHistory,
    managedBy: session.managedBy,
    model: session.model ?? "",
    runtimeMode: session.runtimeMode ?? "supervised",
    providerSessionId: session.providerSessionId ?? undefined,
    title: session.title,
    createdAt: session.createdAt ?? session.updatedAt,
    updatedAt: session.updatedAt,
    lastActivityAt: session.lastActivityAt ?? session.updatedAt,
    workedMs: session.workedMs,
    interrupted: session.status === "interrupted",
    archived: session.archived,
    issue: listedSessionTurnStatus(session),
    pinned: session.pinned,
    linkedWorkItem: session.linkedWorkItem,
    draft: session.draft,
    // Match local rows: another device's unsent composer text does not travel here, so unsent
    // drafts come only from this computer's composer draft cache or a Host-saved `draft`.
    unsentDraft: undefined,
    repo: session.repo,
    branch: session.branch,
    workspaceId: session.workspaceId,
    workspaceRevision: session.workspaceRevision,
    worktreeCwd:
      project && checkout && !parseRemotePath(checkout)
        ? remotePath(project.environmentId, checkout)
        : checkout,
  };
}

/** Open conversations that saved folders may surface; delegated children stay in their parent. */
export function folderCandidates(
  remote: boolean,
  open: readonly SessionSummary[],
  showBackground = false,
) {
  return remote ? [] : open.filter((session) => isListedConversation(session, showBackground));
}

export function freshRemoteProjects(rows: readonly Pick<RemoteRailSession, "project" | "fresh">[]) {
  const projects = new Set<string>();
  for (const row of rows) {
    if (row.fresh) projects.add(row.project);
  }
  return projects;
}

/** A row may use the tab id or its Host id. Only a current list can supply live details. */
export function sessionRowDetails(
  agents: readonly LiveAgent[],
  sessionFor: (shellId: string) => string | undefined,
  listed: readonly RemoteRailSession[],
  project: readonly HostSessionSummary[],
) {
  const details = new Map<string, Pick<LiveAgent, "startedAt" | "inputKind">>();
  for (const agent of agents) {
    if (agent.done) continue;
    details.set(agent.id, agent);
    const hostId = agent.listedRemote ? undefined : sessionFor(agent.id);
    if (hostId) details.set(hostId, agent);
  }
  const add = (session: HostSessionSummary) => {
    if (!session.needsInput && session.status !== "running") return;
    const tab = details.get(session.id);
    details.set(session.id, {
      startedAt: tab?.startedAt ?? session.widgetContext?.startedAt,
      inputKind: session.inputKind ?? tab?.inputKind,
    });
  };
  for (const row of listed) if (row.fresh) add(row.session);
  for (const session of project) add(session);
  return details;
}

/** A live desktop tab and its Host alias both refer to work in that tab's project. */
export function workingAgentIdsByProject(
  agents: readonly Pick<LiveAgent, "id" | "cwd" | "done" | "needsApproval">[],
  sessionFor: (shellId: string) => string | undefined,
) {
  const byProject = new Map<string, Set<string>>();
  for (const agent of agents) {
    if (agent.done || agent.needsApproval) continue;
    const key = pathKey(agent.cwd);
    const ids = byProject.get(key) ?? new Set<string>();
    ids.add(agent.id);
    const hostId = sessionFor(agent.id);
    if (hostId !== undefined) ids.add(hostId);
    byProject.set(key, ids);
  }
  return byProject;
}

/** A Host session id alone is ambiguous across projects. Keep visible order for bulk actions. */
export function globalSessionsForActionKeys(
  rows: readonly SessionSummary[],
  keys: readonly string[],
) {
  const selected = new Set(keys);
  return rows.filter((row) => selected.has(globalSessionKey(row)));
}

export function sessionsForActionIds(rows: readonly SessionSummary[], ids: readonly string[]) {
  if (ids.length === 0) return [];
  if (ids.length === 1) {
    const row = rows.find((entry) => entry.id === ids[0]);
    return row ? [row] : [];
  }
  // Preserve the first listed record and the menu's selection order for a batch action.
  const firstById = new Map<string, SessionSummary>();
  for (const row of rows) {
    if (!firstById.has(row.id)) firstById.set(row.id, row);
  }
  return ids.flatMap((id) => {
    const row = firstById.get(id);
    return row ? [row] : [];
  });
}
