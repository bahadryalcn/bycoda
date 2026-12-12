import { invoke } from "@tauri-apps/api/core";
import { recordInboxSelfActivity } from "./inboxSelfActivity";
import {
  createWorkItemReads,
  noteWorkItemMutation,
  type WorkItemReadOptions,
} from "./workItemReads";
import { normalizeProjectPath } from "../../projects/model/recents";

export type AzureDevOpsKind = "issue" | "pr";

export type AzureDevOpsStatus = {
  connected: boolean;
  url: string;
  organization: string;
};

export type AzureDevOpsWorkItem = {
  kind: AzureDevOpsKind;
  number: number;
  title: string;
  url: string;
  state: string;
  updatedAt: string;
  labels: { name: string; color: string }[];
  assignees: { login: string; avatarUrl?: string }[];
  draft: boolean;
  repo: string;
  attentionReason: string;
};

export type AzureDevOpsWorkItemDetails = {
  body: string;
  author: string;
  authorAvatarUrl?: string;
  baseRefName?: string;
  headRefName?: string;
  reviewDecision?: string;
};

export type AzureDevOpsWorkItemComment = {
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
  replies: AzureDevOpsWorkItemComment[];
};

export type AzureDevOpsWorkItemThread = {
  comments: AzureDevOpsWorkItemComment[];
  truncated: boolean;
  reviewDecision: string;
  baseRefName: string;
  headRefName: string;
};

export type AzureDevOpsMrDiff = {
  additions: number;
  deletions: number;
  files: { path: string; additions: number; deletions: number }[];
  patch: string;
  truncated: boolean;
};

export const AZUREDEVOPS_CHANGE_EVENT = "bycoda:azuredevops-change";

const repoByPath = new Map<string, string>();
const details = createWorkItemReads<AzureDevOpsWorkItemDetails>();
const threads = createWorkItemReads<AzureDevOpsWorkItemThread>();
/** Patches can be megabytes, so the diff cache is also bounded by their total size. */
const diffs = createWorkItemReads<AzureDevOpsMrDiff>({
  weigh: (diff) => diff.patch?.length ?? 0,
  maxWeight: 8_000_000,
});

function itemKey(repo: string, kind: AzureDevOpsKind, number: number): string {
  return `${repo.trim().toLowerCase()}:${kind}:${number}`;
}

export function clearAzureDevOpsCache() {
  repoByPath.clear();
  details.clear();
  threads.clear();
  diffs.clear();
}

export function azureDevOpsConnected(): Promise<AzureDevOpsStatus> {
  return invoke<AzureDevOpsStatus>("azure_devops_status");
}

export async function saveAzureDevOpsConfig(
  url: string,
  token: string,
): Promise<AzureDevOpsStatus> {
  const status = await invoke<AzureDevOpsStatus>("azure_devops_set_config", {
    url: url.trim(),
    token: token.trim(),
  });
  clearAzureDevOpsCache();
  notifyAzureDevOpsChange();
  return status;
}

export async function disconnectAzureDevOps(url: string): Promise<AzureDevOpsStatus> {
  const status = await invoke<AzureDevOpsStatus>("azure_devops_set_config", {
    url: url.trim(),
    token: "",
  });
  clearAzureDevOpsCache();
  notifyAzureDevOpsChange();
  return status;
}

export async function azureDevOpsRepo(cwd: string): Promise<string> {
  const key = normalizeProjectPath(cwd);
  const cached = repoByPath.get(key);
  if (cached !== undefined) return cached;
  const repo = await invoke<string>("azure_devops_repo", { cwd });
  repoByPath.set(key, repo);
  return repo;
}

export function listAzureDevOpsWorkItems(
  cwd: string,
  query: {
    kind: AzureDevOpsKind;
    assignedToMe: boolean;
    state: "open" | "all";
    limit?: number;
  },
): Promise<AzureDevOpsWorkItem[]> {
  return invoke<AzureDevOpsWorkItem[]>("azure_devops_list_work_items", {
    cwd,
    kind: query.kind,
    assignedToMe: query.assignedToMe,
    state: query.state,
    limit: query.limit,
  });
}

export function listAzureDevOpsTodos(query: {
  kind: AzureDevOpsKind;
  limit?: number;
}): Promise<AzureDevOpsWorkItem[]> {
  return invoke<AzureDevOpsWorkItem[]>("azure_devops_list_todos", {
    kind: query.kind,
    limit: query.limit,
  });
}

export function peekAzureDevOpsWorkItemDetails(
  repo: string,
  kind: AzureDevOpsKind,
  number: number,
): AzureDevOpsWorkItemDetails | null {
  return details.peek(itemKey(repo, kind, number));
}

export function azureDevOpsWorkItemDetails(
  repo: string,
  kind: AzureDevOpsKind,
  number: number,
  options?: WorkItemReadOptions,
): Promise<AzureDevOpsWorkItemDetails> {
  return details.read(
    itemKey(repo, kind, number),
    () =>
      invoke<AzureDevOpsWorkItemDetails>("azure_devops_work_item_details", { repo, kind, number }),
    options,
  );
}

export function peekAzureDevOpsWorkItemThread(
  repo: string,
  kind: AzureDevOpsKind,
  number: number,
): AzureDevOpsWorkItemThread | null {
  return threads.peek(itemKey(repo, kind, number));
}

export function azureDevOpsWorkItemThread(
  repo: string,
  kind: AzureDevOpsKind,
  number: number,
  options?: WorkItemReadOptions,
): Promise<AzureDevOpsWorkItemThread> {
  return threads.read(
    itemKey(repo, kind, number),
    () =>
      invoke<AzureDevOpsWorkItemThread>("azure_devops_work_item_thread", { repo, kind, number }),
    options,
  );
}

export async function azureDevOpsWorkItemComment(
  repo: string,
  kind: AzureDevOpsKind,
  number: number,
  body: string,
): Promise<string> {
  const url = await invoke<string>("azure_devops_work_item_comment", {
    repo,
    kind,
    number,
    body: body.trim(),
  });
  const key = itemKey(repo, kind, number);
  details.invalidate(key);
  threads.invalidate(key);
  noteWorkItemMutation();
  recordInboxSelfActivity({ provider: "azuredevops", kind, repo, number });
  return url;
}

export function peekAzureDevOpsMrDiff(repo: string, number: number): AzureDevOpsMrDiff | null {
  return diffs.peek(itemKey(repo, "pr", number));
}

export function azureDevOpsMrDiff(
  repo: string,
  number: number,
  options?: WorkItemReadOptions,
): Promise<AzureDevOpsMrDiff> {
  return diffs.read(
    itemKey(repo, "pr", number),
    () => invoke<AzureDevOpsMrDiff>("azure_devops_mr_diff", { repo, number }),
    options,
  );
}

export function notifyAzureDevOpsChange() {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(AZUREDEVOPS_CHANGE_EVENT));
}
