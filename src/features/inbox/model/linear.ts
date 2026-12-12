import { invoke } from "@tauri-apps/api/core";
import { recordInboxSelfActivity } from "./inboxSelfActivity";
import {
  createWorkItemReads,
  noteWorkItemMutation,
  type WorkItemReadOptions,
} from "./workItemReads";

export type LinearTeam = {
  id: string;
  key: string;
  name: string;
};

export type LinearIssue = {
  provider: "linear";
  kind: "linear";
  id: string;
  identifier: string;
  number: number;
  title: string;
  url: string;
  state: string;
  stateType: string;
  updatedAt: string;
  labels: { name: string; color: string }[];
  assignees: { login: string; avatarUrl?: string }[];
  draft: boolean;
  repo: string;
  teamId: string;
  teamName: string;
  projectId: string;
  projectName: string;
  projectPath: string;
};

export type LinearIssueDetails = {
  body: string;
  author: string;
  authorAvatarUrl?: string;
};

export type LinearIssueComment = {
  id: string;
  kind: string;
  author: string;
  authorAvatarUrl?: string;
  body: string;
  createdAt: string;
  url: string;
  state: string;
  path: string;
  line: number | null;
  resolved: boolean;
  threadId: string;
  replies: LinearIssueComment[];
};

export type LinearIssueThread = {
  comments: LinearIssueComment[];
  truncated: boolean;
  reviewDecision: string;
  baseRefName: string;
  headRefName: string;
};

export type LinearStatus = {
  connected: boolean;
};

const TEAM_IDS_KEY = "bycoda.linearHiddenTeams";
export const LINEAR_CHANGE_EVENT = "bycoda:linear-change";

const details = createWorkItemReads<LinearIssueDetails>();
const threads = createWorkItemReads<LinearIssueThread>();

/** Drops cached issue text and supersedes in-flight reads so a token or workspace change never shows the previous account's data. */
export function clearLinearCache() {
  details.clear();
  threads.clear();
}

export function linearConnected(): Promise<LinearStatus> {
  return invoke<LinearStatus>("linear_status");
}

export async function saveLinearToken(token: string): Promise<LinearStatus> {
  const status = await invoke<LinearStatus>("linear_set_token", { token: token.trim() });
  clearLinearCache();
  return status;
}

export async function disconnectLinear(): Promise<LinearStatus> {
  const status = await invoke<LinearStatus>("linear_set_token", { token: "" });
  clearLinearCache();
  return status;
}

export function listLinearTeams(): Promise<LinearTeam[]> {
  return invoke<LinearTeam[]>("linear_list_teams");
}

/** `null` means do not filter by team. `[]` means every known team is hidden. */
export function linearTeamIdsForFetch(
  teams: readonly LinearTeam[],
  hiddenIds: readonly string[],
): string[] | null {
  if (hiddenIds.length === 0) return null;
  const hidden = new Set(hiddenIds);
  const visible = teams.filter((team) => !hidden.has(team.id)).map((team) => team.id);
  if (visible.length === teams.length) return null;
  return visible;
}

export function listLinearIssues(query: {
  assignedToMe: boolean;
  state: "open" | "all";
  teamIds: string[];
  limit?: number;
}): Promise<LinearIssue[]> {
  return invoke<LinearIssue[]>("linear_list_issues", {
    assignedToMe: query.assignedToMe,
    state: query.state,
    teamIds: query.teamIds,
    limit: query.limit,
  });
}

export function peekLinearIssueDetails(id: string): LinearIssueDetails | null {
  return details.peek(id);
}

export function linearIssueDetails(
  id: string,
  options?: WorkItemReadOptions,
): Promise<LinearIssueDetails> {
  return details.read(
    id,
    () => invoke<LinearIssueDetails>("linear_issue_details", { id }),
    options,
  );
}

export function peekLinearIssueThread(id: string): LinearIssueThread | null {
  return threads.peek(id);
}

export function linearIssueThread(
  id: string,
  options?: WorkItemReadOptions,
): Promise<LinearIssueThread> {
  return threads.read(id, () => invoke<LinearIssueThread>("linear_issue_thread", { id }), options);
}

export async function linearIssueComment(
  id: string,
  body: string,
  options?: { parentId?: string },
): Promise<string> {
  const url = await invoke<string>("linear_issue_comment", {
    id,
    body: body.trim(),
    parentId: options?.parentId?.trim() ?? "",
  });
  details.invalidate(id);
  threads.invalidate(id);
  noteWorkItemMutation();
  recordInboxSelfActivity({ provider: "linear", kind: "linear", id });
  return url;
}

/** Distinguishes an empty saved scope from one that cannot be read: `null` means
 * unreadable or corrupt, and callers must not treat it as "hide nothing". */
export function readHiddenLinearTeamIds(): string[] | null {
  try {
    const raw = localStorage.getItem(TEAM_IDS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return null;
    return parsed.filter((id): id is string => typeof id === "string" && id.length > 0);
  } catch {
    return null;
  }
}

/** Fails closed so an unreadable saved scope never widens what Linear fetches. */
export function requireHiddenLinearTeamIds(): string[] {
  const ids = readHiddenLinearTeamIds();
  if (!ids)
    throw new Error("Saved Linear team scope is unavailable, so Linear results are paused.");
  return ids;
}

/** Returns whether the new scope was read back from storage. */
export function saveHiddenLinearTeamIds(ids: string[]): boolean {
  let persisted = false;
  try {
    localStorage.setItem(TEAM_IDS_KEY, JSON.stringify(ids));
    const stored = readHiddenLinearTeamIds();
    persisted = !!stored && stored.length === ids.length && ids.every((id) => stored.includes(id));
  } catch {
    // private mode / quota
  }
  notifyLinearChange();
  return persisted;
}

/** Same-window changes and sibling-window storage changes to Linear scope. */
export function subscribeLinearScope(onChange: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const onStorage = (event: StorageEvent) => {
    if (event.storageArea && event.storageArea !== localStorage) return;
    if (event.key === null || event.key === TEAM_IDS_KEY) onChange();
  };
  window.addEventListener(LINEAR_CHANGE_EVENT, onChange);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(LINEAR_CHANGE_EVENT, onChange);
    window.removeEventListener("storage", onStorage);
  };
}

export function notifyLinearChange() {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(LINEAR_CHANGE_EVENT));
}
