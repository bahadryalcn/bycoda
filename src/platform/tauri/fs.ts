import { createWorkspacePathMutations } from "./fs/pathMutations";
import {
  downloadRemoteChunks,
  isTransientFinishError,
  retryTransient,
  type RemoteChunk,
} from "./fs/remoteFileCopy";
export type { MovePathResult } from "./fs/pathMutations";
import { invoke as invokeLocal } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { open } from "@tauri-apps/plugin-dialog";
import { t } from "../../shared/i18n/core";
import { bytesToBase64, decodeBase64 } from "../../shared/lib/base64";
import { parentPath, slash, joinPath } from "../../shared/lib/paths";
import { REMOTE_PATH_PREFIX } from "../../shared/lib/remotePaths";
import { localExplorerPath } from "../../shared/lib/remoteExplorerPaths";
import { requestFolderPicker } from "./folderPicker";
import { createGitWatchCoalescer, sameCheckout, type GitWatchReport } from "./gitWatchCoalesce";
import type { InterjectionMeta } from "../../shared/model/interjection";

export { REMOTE_PATH_PREFIX } from "../../shared/lib/remotePaths";

const PROJECT_IMAGE_MAX_BYTES = 20 * 1024 * 1024;
const PROJECT_IMAGE_TOO_LARGE = "Document image exceeds 20 MB";

/** Read only a project-contained image; the backend checks symlink containment. */
export async function readProjectImage(root: string, path: string): Promise<Uint8Array> {
  if (root.startsWith(REMOTE_PATH_PREFIX)) {
    const remotePath = joinPath(root, path);
    // Stat first so an oversized remote image is refused before any bytes (or base64) move.
    const info = await invokeWorkspace<{ size: number }>("read_file_info", { path: remotePath });
    if (!Number.isSafeInteger(info.size) || info.size < 0)
      throw new Error("Document image size is unknown");
    if (info.size > PROJECT_IMAGE_MAX_BYTES) throw new Error(PROJECT_IMAGE_TOO_LARGE);
    // shortcut: the read is still unbounded and the size can change after the stat;
    // the byte check below is the hard limit, add a read cap when read_binary_file takes one.
    const bytes = await readBinaryFile(remotePath);
    if (bytes.byteLength > PROJECT_IMAGE_MAX_BYTES) throw new Error(PROJECT_IMAGE_TOO_LARGE);
    return bytes;
  }
  const bytes = new Uint8Array(
    await invokeLocal<ArrayBuffer>("read_project_image", { root, path }),
  );
  if (bytes.byteLength > PROJECT_IMAGE_MAX_BYTES) throw new Error(PROJECT_IMAGE_TOO_LARGE);
  return bytes;
}

type RemoteCommandRunner = (command: string, args: Record<string, unknown>) => Promise<unknown>;
let remoteRunner: RemoteCommandRunner | undefined;
type RemoteMachineResolver = (environmentId: string) => Promise<{ id: string } | undefined>;
let remoteMachineResolver: RemoteMachineResolver | undefined;

/** App composition supplies recorded-machine resolution without a React import. */
export function setRemoteMachineResolver(resolver: RemoteMachineResolver): void {
  remoteMachineResolver = resolver;
}

/** Set once by the connections feature, which knows the connected machines. */
export function setRemoteCommandRunner(runner: RemoteCommandRunner) {
  remoteRunner = runner;
}

/** Watches a remote checkout's `.git` through its machine; returns the release. */
type RemoteGitWatcher = (
  cwd: string,
  report: (index: boolean, refs: boolean) => void,
  setWatching: (on: boolean) => void,
) => () => void;
let remoteGitWatcher: RemoteGitWatcher | undefined;

/** Set once by the connections feature, which can reach the host's `.git` watcher. */
export function setRemoteGitWatcher(watcher: RemoteGitWatcher) {
  remoteGitWatcher = watcher;
}

const isRemotePath = (value: unknown): boolean =>
  typeof value === "string"
    ? value.startsWith(REMOTE_PATH_PREFIX)
    : Array.isArray(value) && value.some(isRemotePath);
const PATH_ARGS = ["path", "cwd", "parent", "from", "destParent", "paths"];

/** Runs a command on the machine that owns its paths, so the same file and
 * Git UI works for a local project and one on a connected machine. */
export function invokeWorkspace<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  const options = args?.options;
  const remoteOptions =
    options && typeof options === "object" && !Array.isArray(options)
      ? isRemotePath((options as Record<string, unknown>).cwd)
      : false;
  if (args && (PATH_ARGS.some((key) => isRemotePath(args[key])) || remoteOptions)) {
    if (!remoteRunner)
      return Promise.reject(new Error("Connect this project’s machine to open its files."));
    return remoteRunner(command, args) as Promise<T>;
  }
  return invokeLocal<T>(command, args);
}

const invoke = invokeWorkspace;

export type OmpInterjectionAnchor = InterjectionMeta & {
  id: string;
  afterAssistantText: string;
  /** One-based occurrence among assistant messages with exactly this text. */
  afterOccurrence: number;
  /** Direct-concat live representation, with its own exact-text occurrence. */
  afterAssistantTextConcat?: string;
  afterConcatOccurrence?: number;
  text: string;
  /** Full text of a directly following text-only answer, if present. */
  followingAssistantText?: string | null;
  followingAssistantTextConcat?: string | null;
};

export function ompSessionInterjections(
  providerSessionId: string,
): Promise<OmpInterjectionAnchor[]> {
  return invoke<OmpInterjectionAnchor[]>("omp_session_interjections", {
    providerSessionId,
  });
}

/** One active-path assistant message in source order. Its newline and concat
 * representations are alternative forms of the same message, not two messages.
 */
export interface OmpAssistantText {
  text: string;
  concat: string;
}

export function ompActiveAssistantTexts(providerSessionId: string): Promise<OmpAssistantText[]> {
  return invoke<OmpAssistantText[]>("omp_active_assistant_texts", { providerSessionId });
}

export function claudeShellCommands(
  providerSessionId: string,
  providerAccountId: string | undefined,
  toolIds: string[],
): Promise<Record<string, string>> {
  return invoke<Record<string, string>>("claude_shell_commands", {
    providerSessionId,
    providerAccountId,
    toolIds,
  });
}

export type FsEntry = {
  name: string;
  path: string;
  isDir: boolean;
  ignored: boolean;
};

export type ProjectLocation = {
  path: string;
  identity: string;
};

export function resolveProjectLocation(
  path: string,
  identity?: string,
  canonicalOnly?: boolean,
): Promise<ProjectLocation | null> {
  return invoke<ProjectLocation | null>("resolve_project_location", {
    path,
    identity: identity ?? null,
    ...(canonicalOnly ? { canonicalOnly } : {}),
  });
}

export function revokeFileAccess(path: string): Promise<void> {
  return invokeLocal<void>("revoke_file_access", { path });
}

export type ExternalEditor = {
  id: string;
  name: string;
};

export function listExternalEditors(): Promise<ExternalEditor[]> {
  return invoke<ExternalEditor[]>("list_external_editors");
}

export async function openHtmlInChrome(path: string): Promise<void> {
  if (path.startsWith(REMOTE_PATH_PREFIX)) {
    return invokeLocal<void>("remote_open_html_in_chrome", await owningMachinePath(path, "file"));
  }
  return invokeLocal<void>("open_html_in_chrome", { path });
}

export function openInExternalEditor(editorId: string, cwd: string): Promise<void> {
  return invoke<void>("open_in_external_editor", { editorId, cwd });
}

export type ProjectFile = {
  name: string;
  path: string;
  relative: string;
  isDir?: boolean;
};

/** A Claude Code conversation stored on disk for the current project. */
export type ClaudeSessionSummary = {
  id: string;
  path: string;
  title: string;
  updatedAt: number;
  messageCount: number;
};

/**
 * Conversations Claude Code recorded for this working directory, newest first.
 * Summarized in Rust: a single session file routinely runs past half a
 * megabyte, and reading a project's worth of them in the UI would stall it.
 */
export function claudeSessions(
  cwd: string,
  providerAccountId?: string,
): Promise<ClaudeSessionSummary[]> {
  return invoke<ClaudeSessionSummary[]>("claude_sessions", {
    cwd,
    providerAccountId: providerAccountId ?? null,
  });
}

/** null means no match. Only a Host without this command returns undefined. */
export function findRemoteIgnoredFile(
  cwd: string,
  hint: string,
): Promise<string | null | undefined> {
  return invoke<string | null | undefined>("find_ignored_file", { cwd, hint });
}

export function listDir(path: string): Promise<FsEntry[]> {
  return invoke<FsEntry[]>("list_dir", { path });
}

/**
 * Cheap change stamp (the folder's own modified time and entry count) of a
 * local folder. `null` means "cannot tell": the caller reads the listing, which
 * reports any real error. Remote folders have no stamp.
 */
export async function dirListingStamp(path: string): Promise<string | null> {
  if (path.startsWith(REMOTE_PATH_PREFIX)) return null;
  try {
    const stamp = await invokeLocal<string | null>("list_dir_stamp", { path });
    return typeof stamp === "string" ? stamp : null;
  } catch {
    // A failed stamp only costs the optimization; the full read follows.
    return null;
  }
}

export type FolderListing = {
  path: string;
  parent: string | null;
  entries: FsEntry[];
  /** Listing a folder does not grant access to its files in the editor. */
  canOpenFiles: boolean;
};

/** Owner-initiated folder navigation, including host paths outside projects. */
export async function browseDirectory(path: string, containing = false): Promise<FolderListing> {
  if (path.startsWith(REMOTE_PATH_PREFIX))
    return invoke<FolderListing>("browse_dir", { path, containing });
  const directory = containing && !(await isLocalDirectory(path)) ? parentPath(path) : path;
  const parent = parentPath(directory);
  return {
    path: directory,
    parent: parent === directory ? null : parent,
    entries: await listDir(directory),
    canOpenFiles: true,
  };
}

export type DiscoveredSkill = {
  /** Catalog installation target; absent for skills installed outside bycoda. */
  installProvider?: string;
  modelInvocable?: false;
  userInvocable?: false;
  name: string;
  description: string;
  path: string;
  scope: "project" | "user" | "builtin";
  source:
    | "agents"
    | "claude"
    | "cursor"
    | "codex"
    | "opencode"
    | "pi"
    | "omp"
    | "fx"
    | "grok"
    | "hermes"
    | "antigravity"
    | "bycoda";
};

export function listSkills(
  cwd: string,
  disabledPaths?: readonly string[] | null,
  provider?: string,
): Promise<DiscoveredSkill[]> {
  return invoke<DiscoveredSkill[]>("list_skills", {
    cwd,
    disabledPaths: disabledPaths ?? null,
    ...(provider ? { provider } : {}),
  });
}

export function getSkillPolicy(cwd = "", legacyDisabledPaths: string[] = []) {
  return invoke<import("../../integrations/harness/core/skillPolicy").SkillPolicy>(
    "skill_policy_get",
    { cwd, legacyDisabledPaths },
  );
}

export function setSkillEnabled(cwd: string, name: string, enabled: boolean) {
  return invoke<import("../../integrations/harness/core/skillPolicy").SkillPolicy>(
    "skill_policy_set",
    { cwd, name, enabled },
  );
}

export type SkillFile = { path: string; data: string };
export type SkillBundle = { name: string; files: SkillFile[] };

/** Every file of a skill listed for `cwd`, on the machine that owns `path`. */
export function exportSkill(path: string, cwd: string): Promise<SkillBundle> {
  return invoke<SkillBundle>("skill_export", { path, cwd });
}

/** Deletes a listed skill's folder, including its supporting files. */
export function deleteSkill(path: string, cwd: string): Promise<void> {
  return invoke<void>("skill_delete", { path, cwd });
}

/** Writes a skill to `~/.agents/skills/<name>` on the machine `target` (a
 * project path, `remote://…` or empty for this computer) belongs to; resolves
 * to the SKILL.md path. Fails with `SKILL_EXISTS:` unless `overwrite`. */
export function importSkill(
  target: string,
  payload: SkillBundle,
  overwrite: boolean,
): Promise<string> {
  return invoke<string>("skill_import", {
    cwd: target,
    name: payload.name,
    files: payload.files,
    overwrite,
  });
}

export type ClaudeCommandEntry = {
  name: string;
  description: string;
  argumentHint: string;
  scope: "project" | "user" | "plugin";
};

/** Claude Code custom slash commands on disk (name, description, hint only). */
export function listClaudeCommands(cwd: string): Promise<ClaudeCommandEntry[]> {
  return invoke<ClaudeCommandEntry[]>("list_claude_commands", { cwd });
}

type ProjectFileListing = {
  root: string;
  files: { name: string; relative: string }[];
  truncated?: boolean;
};

const projectFileCompleteness = new WeakMap<ProjectFile[], boolean>();

/** Undefined means the serving Host did not report whether its scan was complete. */
export function projectFilesTruncated(files: ProjectFile[]): boolean | undefined {
  return projectFileCompleteness.get(files);
}

/** Local projects send the root once with relative paths; a remote host still
 * sends full entries, which pass through untouched. */
export async function listProjectFiles(cwd: string): Promise<ProjectFile[]> {
  const listing = await invoke<ProjectFileListing | ProjectFile[]>("list_project_files", { cwd });
  if (Array.isArray(listing)) return listing;
  const prefix = listing.root.endsWith("/") ? listing.root : `${listing.root}/`;
  const files = listing.files.map((file) => ({
    name: file.name,
    path: prefix + file.relative,
    relative: file.relative,
  }));
  if (typeof listing.truncated === "boolean") projectFileCompleteness.set(files, listing.truncated);
  return files;
}

export type GitDiffStats = {
  files: number;
  additions: number;
  deletions: number;
};

export function gitDiffStats(cwd: string): Promise<GitDiffStats> {
  return invoke<GitDiffStats>("git_diff_stats", { cwd });
}

export type GitChangedFile = {
  path: string;
  relative: string;
  status: "modified" | "added" | "deleted" | "untracked" | string;
  additions: number;
  deletions: number;
  staged: boolean;
  unstaged: boolean;
  /** Blob ids in HEAD and in the index, when the listing knows them (absent on older hosts). */
  headOid?: string;
  indexOid?: string;
};

export type GitDiffIndex = {
  /** Absent on older hosts. False is a successful lookup outside a repository. */
  repository?: boolean;
  branch: string | null;
  head: string | null;
  files: GitChangedFile[];
  additions: number;
  deletions: number;
  remote: string | null;
  upstream: string | null;
  defaultBranch: string | null;
  ahead: number;
  behind: number;
  aheadOfDefault: number;
  headPushed: boolean;
  /** Unmerged files, kept out of `files` and the line counts. Absent from a
   * host that predates conflict info. */
  conflicts?: GitConflictFile[];
  /** The operation git is stopped in the middle of; absent like `conflicts`. */
  operation?: GitOperation | null;
};

/** What git recorded for an unmerged path (`git status`: UU, AA, DU, UD, AU, UA,
 * DD). "Current" is the checked-out branch (stage 2), "incoming" the other. */
export type GitConflictKind =
  | "both-modified"
  | "both-added"
  | "deleted-by-us"
  | "deleted-by-them"
  | "added-by-us"
  | "added-by-them"
  | "both-deleted";

export type GitConflictFile = {
  path: string;
  relative: string;
  kind: GitConflictKind;
};

/** The three versions of a conflicted file. A null version is a missing stage
 * (normal for add and delete conflicts); binary or oversized files come back
 * with empty text. */
export type GitConflictStages = {
  path: string;
  relative: string;
  kind: GitConflictKind;
  base: string | null;
  ours: string | null;
  theirs: string | null;
  binary: boolean;
  tooLarge: boolean;
  /** Base64 bytes of each version of a raster image, so Compare can show the
   * pictures; null for other files and on hosts that predate it. */
  images?: { base: string | null; ours: string | null; theirs: string | null } | null;
};

export function gitConflictStages(cwd: string, relative: string): Promise<GitConflictStages> {
  return invoke<GitConflictStages>("git_conflict_stages", { cwd, relative });
}

export function gitDiffIndex(cwd: string): Promise<GitDiffIndex> {
  return invoke<GitDiffIndex>("git_diff_index", { cwd });
}

/** File list and counts only, for diff content views that do not need sync data. */
export function gitDiffFiles(cwd: string): Promise<GitDiffIndex> {
  return invoke<GitDiffIndex>("git_diff_files", { cwd });
}

export type GitFileDiff = {
  path: string;
  relative: string;
  status: string;
  original: string;
  current: string;
  binary: boolean;
  tooLarge: boolean;
  /** Blob id of the "before" side (HEAD when staged, the index otherwise); null when absent. */
  originalOid?: string | null;
  /** A staged diff's index blob id. */
  currentOid?: string | null;
  /** Unstaged: modification time of the working-tree bytes read, as `statFiles` reports it. */
  worktreeMtimeMs?: number | null;
};

export type GitFileDiffKind = "staged" | "unstaged";

export function gitFileDiff(
  cwd: string,
  relative: string,
  kind: GitFileDiffKind = "unstaged",
): Promise<GitFileDiff> {
  return invoke<GitFileDiff>("git_file_diff", {
    cwd,
    relative,
    staged: kind === "staged",
  });
}

export type GitHistoryRef = {
  name: string;
  kind: "local" | "remote" | "tag" | string;
};

export type GitHistoryCommit = {
  sha: string;
  shortSha: string;
  parents: string[];
  author: string;
  timestamp: number;
  subject: string;
  refs: GitHistoryRef[];
  head: boolean;
};

export type GitHistory = {
  head: string | null;
  commits: GitHistoryCommit[];
};

/**
 * `all` widens the graph from the current branch to every branch and tag.
 * `skip` continues after that many commits of the same walk, so a next page is
 * read without walking the pages already loaded. `revision` walks from that one ref or commit
 * instead, so its tip comes first; a Host or app from before it ignores it and walks as usual.
 */
export function gitHistory(
  cwd: string,
  limit = 200,
  all = false,
  skip = 0,
  revision?: string,
): Promise<GitHistory> {
  return invoke<GitHistory>("git_history", {
    cwd,
    limit,
    all,
    skip,
    ...(revision ? { revision } : {}),
  });
}

export function gitCommitFiles(cwd: string, sha: string): Promise<GitChangedFile[]> {
  return invoke<GitChangedFile[]>("git_commit_files", { cwd, sha });
}

/** Full subject and body of the selected commit, independent of HEAD. */
export function gitCommitMessage(cwd: string, sha: string): Promise<string> {
  return invoke<string>("git_commit_message", { cwd, sha });
}

/**
 * `relative` is relative to the project folder, which may be a repository subfolder;
 * `repoRelative` reads it from the repository's top level instead (a CI annotation path).
 */
export function gitCommitFileDiff(
  cwd: string,
  sha: string,
  relative: string,
  options: { repoRelative?: boolean } = {},
): Promise<GitFileDiff> {
  return invoke<GitFileDiff>("git_commit_file_diff", {
    cwd,
    sha,
    relative,
    ...(options.repoRelative ? { repoRelative: true } : {}),
  });
}

export function gitStageContents(
  cwd: string,
  relative: string,
  contents: string,
  expectedOriginal?: string,
): Promise<void> {
  return invoke<void>("git_stage_contents", { cwd, relative, contents, expectedOriginal });
}

export function gitStageFile(cwd: string, relative: string): Promise<void> {
  return invoke<void>("git_stage_file", { cwd, relative });
}

export function gitStageFiles(cwd: string, relatives: string[]): Promise<void> {
  return invoke<void>("git_stage_files", { cwd, relatives });
}

export function gitUnstageFiles(cwd: string, relatives: string[]): Promise<void> {
  return invoke<void>("git_unstage_files", { cwd, relatives });
}

export function gitDiscardFiles(cwd: string, relatives: string[]): Promise<void> {
  return invoke<void>("git_discard_files", { cwd, relatives });
}

export function gitUnstageFile(cwd: string, relative: string): Promise<void> {
  return invoke<void>("git_unstage_file", { cwd, relative });
}

export function gitDiscardFile(cwd: string, relative: string): Promise<void> {
  return invoke<void>("git_discard_file", { cwd, relative });
}

export function gitDiscardAll(cwd: string): Promise<void> {
  return invoke<void>("git_discard_all", { cwd });
}

export function gitStageAll(cwd: string): Promise<void> {
  return invoke<void>("git_stage_all", { cwd });
}

export function gitUnstageAll(cwd: string): Promise<void> {
  return invoke<void>("git_unstage_all", { cwd });
}

export function gitCommit(
  cwd: string,
  message: string,
  amend = false,
  signoff = false,
): Promise<void> {
  return invoke<void>("git_commit", {
    cwd,
    message,
    amend,
    ...(signoff ? { signoff } : {}),
  });
}

/** Move HEAD back one commit, keeping its changes staged. */
export function gitUndoLastCommit(cwd: string): Promise<void> {
  return invoke<void>("git_undo_last_commit", { cwd });
}

export function gitHeadMessage(cwd: string): Promise<string> {
  return invoke<string>("git_head_message", { cwd });
}

export type GitStagedContext = {
  branch: string | null;
  summary: string;
  patch: string;
};

export function gitStagedContext(cwd: string): Promise<GitStagedContext> {
  return invoke<GitStagedContext>("git_staged_context", { cwd });
}

export function gitPush(cwd: string): Promise<void> {
  return invoke<void>("git_push", { cwd });
}

/** Fast-forward only, or rebase onto the upstream with `rebase`. */
export function gitPull(cwd: string, rebase = false): Promise<void> {
  return invoke<void>("git_pull", { cwd, ...(rebase ? { rebase } : {}) });
}

export function gitSync(cwd: string): Promise<void> {
  return invoke<void>("git_sync", { cwd });
}

export type GitRangeContext = {
  base: string;
  head: string;
  commitSummary: string;
  diffSummary: string;
  diffPatch: string;
};

export function gitRangeContext(cwd: string): Promise<GitRangeContext> {
  return invoke<GitRangeContext>("git_range_context", { cwd });
}

export type GitPr = {
  number: number;
  title: string;
  url: string;
  state: string;
};

export function gitPrCreate(
  cwd: string,
  title: string,
  body: string,
  base: string,
  head: string,
): Promise<string> {
  return invoke<string>("git_pr_create", { cwd, title, body, base, head });
}

export type GitBranchInfo = {
  name: string;
  current: boolean;
  remote: string | null;
};

export type GitBranches = {
  current: string | null;
  detached: boolean;
  branches: GitBranchInfo[];
};

export function gitBranches(cwd: string): Promise<GitBranches> {
  return invoke<GitBranches>("git_branches", { cwd });
}

export function gitCheckout(cwd: string, name: string, remote?: string | null): Promise<string> {
  return invoke<string>("git_checkout", { cwd, name, remote: remote ?? null });
}

export function gitCreateBranch(cwd: string, name: string): Promise<string> {
  return invoke<string>("git_create_branch", { cwd, name });
}

/** `reference` is a local branch name or `remote/branch`. */
export function gitCreateBranchFrom(cwd: string, name: string, reference: string): Promise<string> {
  return invoke<string>("git_create_branch_from", { cwd, name, reference });
}

export type GitStashMode = "tracked" | "untracked" | "staged";

/** `mode` defaults to `untracked`: tracked and untracked files both. */
export function gitStash(cwd: string, message?: string, mode?: GitStashMode): Promise<void> {
  return invoke<void>("git_stash", {
    cwd,
    message: message ?? null,
    ...(mode ? { mode } : {}),
  });
}

/** Delete every stash entry matching the reviewed ordered snapshot. */
export function gitStashClear(cwd: string, expectedShas: string[]): Promise<void> {
  return invoke<void>("git_stash_clear", { cwd, expectedShas });
}

/** Check out a commit without moving any branch. */
export function gitCheckoutCommit(cwd: string, sha: string): Promise<void> {
  return invoke<void>("git_checkout_commit", { cwd, sha });
}

export function gitCreateBranchAt(cwd: string, name: string, sha: string): Promise<string> {
  return invoke<string>("git_create_branch_at", { cwd, name, sha });
}

export function gitCreateTag(cwd: string, name: string, sha: string): Promise<void> {
  return invoke<void>("git_create_tag", { cwd, name, sha });
}

export function gitCherryPick(cwd: string, sha: string): Promise<void> {
  return invoke<void>("git_cherry_pick", { cwd, sha });
}

export function gitRevert(cwd: string, sha: string): Promise<void> {
  return invoke<void>("git_revert", { cwd, sha });
}

export type GitResetMode = "soft" | "mixed" | "hard";

export function gitReset(cwd: string, sha: string, mode: GitResetMode): Promise<void> {
  return invoke<void>("git_reset", { cwd, sha, mode });
}

export type GitOperation = "merge" | "rebase" | "cherry-pick" | "revert";

/** The operation git stopped in the middle of, or null when idle. */
export function gitOperationState(cwd: string): Promise<GitOperation | null> {
  return invoke<GitOperation | null>("git_operation_state", { cwd });
}

export function gitOperationAbort(cwd: string): Promise<void> {
  return invoke<void>("git_operation_abort", { cwd });
}

/** Finish the stopped operation once every conflict is staged. */
export function gitOperationContinue(cwd: string): Promise<void> {
  return invoke<void>("git_operation_continue", { cwd });
}

export function gitDeleteBranch(cwd: string, name: string, force = false): Promise<void> {
  return invoke<void>("git_delete_branch", { cwd, name, force });
}

export function gitRenameBranch(cwd: string, from: string, to: string): Promise<string> {
  return invoke<string>("git_rename_branch", { cwd, from, to });
}

/** `reference` is a local branch name or `remote/branch`. */
export function gitMerge(cwd: string, reference: string): Promise<void> {
  return invoke<void>("git_merge", { cwd, reference });
}

export function gitRebase(cwd: string, reference: string): Promise<void> {
  return invoke<void>("git_rebase", { cwd, reference });
}

/** Fetch every remote. `prune` also drops tracking branches deleted there. */
export function gitFetch(cwd: string, prune = false): Promise<void> {
  return invoke<void>("git_fetch", { cwd, ...(prune ? { prune } : {}) });
}

/** Start a repository in a folder that is not inside one. */
export function gitInit(cwd: string): Promise<void> {
  return invoke<void>("git_init", { cwd });
}

/** Called only after the native owner confirmation for this exact checkout. */
export function gitTrustRepository(cwd: string): Promise<void> {
  return invoke<void>("git_trust_repository", { cwd, confirmed: true });
}

/** Delete a branch on its remote, for everyone. */
export function gitDeleteRemoteBranch(cwd: string, remote: string, name: string): Promise<void> {
  return invoke<void>("git_delete_remote_branch", { cwd, remote, name });
}

export type GitRemote = { name: string; url: string };

export function gitRemotes(cwd: string): Promise<GitRemote[]> {
  return invoke<GitRemote[]>("git_remotes", { cwd });
}

export function gitRemoteAdd(cwd: string, name: string, url: string): Promise<void> {
  return invoke<void>("git_remote_add", { cwd, name, url });
}

export function gitRemoteRemove(cwd: string, name: string): Promise<void> {
  return invoke<void>("git_remote_remove", { cwd, name });
}

/** Tag names, newest first. */
export function gitTags(cwd: string): Promise<string[]> {
  return invoke<string[]>("git_tags", { cwd });
}

/** Delete a local tag. A pushed tag stays on the remote. */
export function gitDeleteTag(cwd: string, name: string): Promise<void> {
  return invoke<void>("git_delete_tag", { cwd, name });
}

export type GitStashEntry = {
  index: number;
  sha: string;
  message: string;
  timestamp: number;
};

export function gitStashList(cwd: string): Promise<GitStashEntry[]> {
  return invoke<GitStashEntry[]>("git_stash_list", { cwd });
}

export function gitStashAction(
  cwd: string,
  action: "apply" | "pop" | "drop",
  index: number,
  expectedSha: string,
): Promise<void> {
  return invoke<void>("git_stash_action", { cwd, action, index, expectedSha });
}

/** Repo-relative paths with unresolved merge conflicts. */
export function gitConflicts(cwd: string): Promise<string[]> {
  return invoke<string[]>("git_conflicts", { cwd });
}

/** `gitOperationState` and `gitConflicts` together, for the banner that polls
 * both: a project on another machine answers in one request. */
export async function gitOperationStatus(
  cwd: string,
): Promise<{ operation: GitOperation | null; conflicts: string[] }> {
  if (isRemotePath(cwd))
    return invoke<{ operation: GitOperation | null; conflicts: string[] }>("git_operation_status", {
      cwd,
    });
  const [operation, conflicts] = await Promise.all([
    gitOperationState(cwd).catch(() => null),
    gitConflicts(cwd).catch(() => []),
  ]);
  return { operation, conflicts };
}

/** Take one whole side of a conflicted file and stage it. */
export function gitResolveConflict(
  cwd: string,
  relative: string,
  side: "ours" | "theirs",
): Promise<void> {
  return invoke<void>("git_resolve_conflict", { cwd, relative, side });
}

export function gitFileHistory(
  cwd: string,
  relative: string,
  limit = 200,
): Promise<GitHistoryCommit[]> {
  return invoke<GitHistoryCommit[]>("git_file_history", { cwd, relative, limit });
}

export type GitBlameLine = {
  line: number;
  sha: string;
  shortSha: string;
  author: string;
  timestamp: number;
  summary: string;
};

export function gitBlame(cwd: string, relative: string, sha?: string): Promise<GitBlameLine[]> {
  return invoke<GitBlameLine[]>("git_blame", { cwd, relative, ...(sha ? { sha } : {}) });
}

/** Git refused a checkout because the working tree has blocking local changes. */
export function isCheckoutBlockedByChanges(message: string): boolean {
  const text = message.toLowerCase();
  return (
    text.includes("would be overwritten") ||
    text.includes("commit your changes or stash") ||
    text.includes("commit or stash changes") ||
    text.includes("please move or remove them before")
  );
}

const GIT_CHANGED = "bycoda-git-changed";

/**
 * What a git change touched. `index` is the working tree and the index of one
 * checkout (an edit, stage, unstage or discard): commits, branches, stashes
 * and other checkouts are as they were. `checkout` is a change the `.git`
 * watcher saw in one checkout's refs or HEAD: other checkouts of the same
 * repository get their own report. `refs` is anything else and reaches every
 * checkout.
 */
export type GitChangeScope = "index" | "checkout" | "refs";

/** `environmentId` limits a change to the checkouts of that connected machine. */
export type GitChange = { cwd?: string; scope: GitChangeScope; environmentId?: string };

/**
 * Tell git UIs (diff pane, branch picker) to reload after a local git mutation.
 * Naming the checkout and an `index` scope keeps the reload to the views that
 * show that checkout's changed files.
 */
export function notifyGitChanged(cwd?: string, scope: GitChangeScope = "refs") {
  window.dispatchEvent(new CustomEvent<GitChange>(GIT_CHANGED, { detail: { cwd, scope } }));
}

/**
 * Tell git views of one connected machine to reload after it answered again.
 * Views of this computer and of other machines keep what they show.
 */
export function notifyMachineGitChanged(environmentId: string) {
  window.dispatchEvent(
    new CustomEvent<GitChange>(GIT_CHANGED, { detail: { scope: "refs", environmentId } }),
  );
}

/** The machine behind a `remote://<environment>/…` path; `undefined` on this computer. */
function remoteEnvironmentOf(path: string): string | undefined {
  if (!path.startsWith(REMOTE_PATH_PREFIX)) return undefined;
  const rest = path.slice(REMOTE_PATH_PREFIX.length);
  const end = rest.indexOf("/");
  return (end < 0 ? rest : rest.slice(0, end)) || undefined;
}

type GitWatch = {
  count: number;
  state: "pending" | "watching" | "failed";
  /** Releases a remote watch. */
  stop?: () => void;
  /** Whether the native side holds this entry's local watch. */
  registered?: boolean;
};

const GIT_WATCH_EVENT = "bycoda-git-watch";
const gitWatches = new Map<string, GitWatch>();
let gitWatchReady: Promise<void> | null = null;

/** Native reports arrive in bursts per checkout; views reload once per burst. */
const gitWatchCoalescer = createGitWatchCoalescer(notifyGitChanged);

function gitWatchSetup(): Promise<void> {
  // Reports are addressed to the webview that registered the checkout.
  gitWatchReady ??= (async () => {
    const unlisten = await getCurrentWebview().listen<GitWatchReport[]>(GIT_WATCH_EVENT, (event) =>
      gitWatchCoalescer.push(event.payload),
    );
    try {
      // A reloaded page drops what its previous load registered.
      await invokeLocal<void>("git_watch_reset");
    } catch (error) {
      unlisten();
      throw error;
    }
  })().catch((error) => {
    gitWatchReady = null;
    throw error;
  });
  return gitWatchReady;
}

/** Ask the connected machine to report `.git` changes of a remote checkout
 * while held. Nothing is watched without a registered watcher. */
function acquireRemoteGitWatch(cwd: string): () => void {
  const watcher = remoteGitWatcher;
  if (!watcher) return () => {};
  let entry = gitWatches.get(cwd);
  if (!entry) {
    const created: GitWatch = { count: 0, state: "pending" };
    entry = created;
    gitWatches.set(cwd, created);
    created.stop = watcher(
      cwd,
      (_index, refs) => notifyGitChanged(cwd, refs ? "checkout" : "index"),
      (on) => {
        if (gitWatches.get(cwd) === created) created.state = on ? "watching" : "failed";
      },
    );
  }
  entry.count += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const current = gitWatches.get(cwd);
    if (!current || --current.count > 0) return;
    gitWatches.delete(cwd);
    current.stop?.();
  };
}

/**
 * The native side keys a local watch by checkout alone, without counting. Its
 * `git_watch` and `git_unwatch` calls for one checkout run in order, so a
 * release that settles late cannot remove the watch a newer acquire asked for.
 */
const gitWatchCalls = new Map<string, Promise<void>>();

function queueGitWatchCall(cwd: string, call: () => Promise<void>): Promise<void> {
  const run = (gitWatchCalls.get(cwd) ?? Promise.resolve()).then(call);
  const tail = run.catch(() => {});
  gitWatchCalls.set(cwd, tail);
  // A settled queue leaves nothing behind for the checkout.
  void tail.then(() => {
    if (gitWatchCalls.get(cwd) === tail) gitWatchCalls.delete(cwd);
  });
  return run;
}

/** Ask the app to report `.git` changes of a local checkout while held. */
function acquireGitWatch(cwd: string): () => void {
  let entry = gitWatches.get(cwd);
  if (!entry) {
    const created: GitWatch = { count: 0, state: "pending" };
    entry = created;
    gitWatches.set(cwd, created);
    queueGitWatchCall(cwd, async () => {
      await gitWatchSetup();
      await invokeLocal<void>("git_watch", { cwd });
      created.registered = true;
    }).then(
      () => {
        if (gitWatches.get(cwd) === created) created.state = "watching";
      },
      () => {
        // Not a repository, or no app to ask: views keep their own triggers.
        created.state = "failed";
      },
    );
  }
  entry.count += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const current = gitWatches.get(cwd);
    if (!current || --current.count > 0) return;
    gitWatches.delete(cwd);
    gitWatchCoalescer.cancel(cwd);
    // Queued behind this entry's own start, so a pending start is undone once
    // it settles and a newer acquire's start runs after it.
    void queueGitWatchCall(cwd, async () => {
      if (current.registered) await invokeLocal("git_unwatch", { cwd });
    }).catch(() => {});
  };
}

/**
 * Whether the `.git` watcher reports this checkout's refs, HEAD and index.
 * Views of a watched checkout need no focus reloads or polling for those.
 */
export function isGitWatched(cwd: string): boolean {
  return gitWatches.get(cwd)?.state === "watching";
}

/**
 * `filter.cwd` skips `index` and `checkout` changes of unrelated checkouts and
 * watches that local checkout's `.git` while subscribed; `filter.refsOnly`
 * skips every `index` change, for views of commits, branches or stashes.
 */
export function subscribeGitChanged(
  listener: (change?: GitChange | null) => void,
  filter?: { cwd?: string; refsOnly?: boolean },
): () => void {
  const onChange = (event: Event) => {
    const change = (event as CustomEvent<GitChange | null>).detail;
    // A machine's change skips views of another checkout owner; unscoped views still reload.
    if (
      change?.environmentId &&
      filter?.cwd &&
      remoteEnvironmentOf(filter.cwd) !== change.environmentId
    )
      return;
    if (change && change.scope !== "refs") {
      if (change.scope === "index" && filter?.refsOnly) return;
      if (filter?.cwd && change.cwd && !sameCheckout(filter.cwd, change.cwd)) {
        return;
      }
    }
    listener(change);
  };
  window.addEventListener(GIT_CHANGED, onChange);
  const cwd = filter?.cwd;
  const release =
    cwd && cwd !== "~"
      ? isRemotePath(cwd)
        ? acquireRemoteGitWatch(cwd)
        : acquireGitWatch(cwd)
      : () => {};
  return () => {
    window.removeEventListener(GIT_CHANGED, onChange);
    release();
  };
}

export function createPath(
  parent: string,
  name: string,
  isDir: boolean,
  canonicalOnly?: boolean,
): Promise<string> {
  return invoke<string>("create_path", {
    parent,
    name,
    isDir,
    ...(canonicalOnly ? { canonicalOnly } : {}),
  }).then(slash);
}

export const { renamePath, deletePath, copyPath, movePath } =
  createWorkspacePathMutations(invokeWorkspace);

/**
 * Paths for files copied in a file manager, on macOS, Linux and Windows.
 * Rejects when the clipboard cannot be read; an empty list means it holds no
 * files.
 */
export function clipboardFilePaths(): Promise<string[]> {
  return invoke<string[]>("clipboard_file_paths").then((paths) => paths.map(slash));
}

/** Put the original file on the macOS clipboard, preserving its name and type. */
export function copyFileToClipboard(path: string): Promise<void> {
  return invoke<void>("copy_file_to_clipboard", { path });
}

export async function revealPath(path: string): Promise<void> {
  if (path.startsWith(REMOTE_PATH_PREFIX)) {
    const localPath = localExplorerPath(path);
    if (!localPath) {
      const folder = await browseDirectory(path, true);
      if (!folder.canOpenFiles) {
        throw new Error(
          "This folder is outside registered projects. Open a shared folder instead.",
        );
      }
      return openLiveRemoteFolder(folder.path);
    }
    return invokeLocal<void>("reveal_path", { path: localPath });
  }
  return invoke<void>("reveal_path", { path });
}

export function openPathWithDefaultApp(path: string): Promise<void> {
  if (path.startsWith(REMOTE_PATH_PREFIX)) {
    const mapped = localExplorerPath(path);
    return mapped
      ? invokeLocal<void>("open_path_with_default_app", { path: mapped })
      : prepareLocalFileCopy(path).then((local) =>
          invokeLocal<void>("open_path_with_default_app", { path: local }),
        );
  }
  return invoke<void>("open_path_with_default_app", { path });
}

/** The connected machine that owns a `remote://` path, and the path on that machine. */
async function owningMachinePath(path: string, kind: "folder" | "file") {
  const { parseRemotePath } = await import("../../features/connections/model/remoteProjects");
  const parsed = parseRemotePath(path);
  if (!parsed) throw new Error(`Choose a ${kind} on a connected computer.`);
  const machine = await remoteMachineResolver?.(parsed.environmentId);
  if (!machine) throw new Error("The owning computer is not connected.");
  return { machineId: machine.id, environmentId: parsed.environmentId, path: parsed.hostPath };
}

/** Read-only live native folder access, using the recorded owning machine. */
export async function openLiveRemoteFolder(path: string): Promise<void> {
  return invokeLocal<void>("remote_open_live_folder", await owningMachinePath(path, "folder"));
}

/** Size of a connected file and its finished local copy for this exact version, if one exists. */
export async function remoteMediaInfo(
  path: string,
): Promise<{ size: number; cachedPath: string | null }> {
  const info = await invokeWorkspace<{ size: number; version: string }>("read_file_info", { path });
  if (!Number.isSafeInteger(info.size) || info.size < 0 || typeof info.version !== "string")
    throw new Error("The connected computer returned invalid file information.");
  const cachedPath = await invokeLocal<string | null>("cached_remote_file_copy", {
    key: JSON.stringify([path, info.version]),
  });
  return { size: info.size, cachedPath };
}

/**
 * Loopback-only read-only URL with HTTP Range, scoped to this one connected file; nothing is
 * mounted. The URL is a secret capability: never log it. It stays valid while `lease` is held
 * (release it with `releaseRemoteMediaLease` when the player closes).
 */
export async function remoteMediaStreamUrl(
  path: string,
): Promise<{ url: string; size: number; lease: string }> {
  return invokeLocal<{ url: string; size: number; lease: string }>(
    "remote_media_url",
    await owningMachinePath(path, "file"),
  );
}

/** A private image URL backed by the owning Host's session attachment reader. */
export async function remoteTranscriptImageStreamUrl(
  path: string,
  sessionId: string,
): Promise<{ url: string; lease: string }> {
  return invokeLocal<{ url: string; lease: string }>("remote_transcript_image_url", {
    ...(await owningMachinePath(path, "file")),
    sessionId,
  });
}

/** Lets a stream's loopback gateway expire after the normal idle period. */
export async function releaseRemoteMediaLease(lease: string): Promise<void> {
  await invokeLocal<void>("remote_media_release", { lease });
}

/** Whether a failed remote read may be asked again; anything else ends the download. */
async function transientRemoteFailure(): Promise<(error: unknown) => boolean> {
  try {
    return (await import("../../features/connections/model/remoteFailure"))
      .isTransientTransportError;
  } catch {
    // Without the classifier no failure is known to be passing, so none is retried.
    return () => false;
  }
}

export type LocalFilePreparation = {
  signal?: AbortSignal;
  onProgress?: (received: number, total: number) => void;
  maxBytes?: number;
};

/** Stat an already prepared native file without reading bytes or contacting its host. */
export async function preparedFileSize(path: string): Promise<number | undefined> {
  const [info] = await invokeLocal<{ size: number; isDir: boolean }[]>("inspect_paths", {
    paths: [path],
  });
  return info && !info.isDir && Number.isSafeInteger(info.size) && info.size >= 0
    ? info.size
    : undefined;
}

/** A readable native path on this computer, with an exact asset-protocol grant. */
export function prepareLocalFile(
  path: string,
  options: LocalFilePreparation = {},
): Promise<string> {
  const mapped = path.startsWith(REMOTE_PATH_PREFIX) ? localExplorerPath(path) : path;
  if (options.signal?.aborted) return Promise.reject(new DOMException("Cancelled", "AbortError"));
  return mapped
    ? invokeLocal<string>("prepare_local_file", {
        path: mapped,
        maxBytes: options.maxBytes ?? null,
      })
    : prepareLocalFileCopy(path, options);
}

type RemoteFileTransfer = {
  controller: AbortController;
  progress: Set<(received: number) => void>;
  received: number;
  result: Promise<string>;
};

const remoteFileTransfers = new Map<string, RemoteFileTransfer>();

/** Download a snapshot to this computer. Editing the copy does not update its host. */
export async function prepareLocalFileCopy(
  path: string,
  options: LocalFilePreparation = {},
): Promise<string> {
  if (!path.startsWith(REMOTE_PATH_PREFIX)) return prepareLocalFile(path, options);
  const checkCancelled = () => {
    if (options.signal?.aborted) throw new DOMException("Cancelled", "AbortError");
  };
  checkCancelled();
  const isTransient = await transientRemoteFailure();
  const readInfo = (signal?: AbortSignal) =>
    retryTransient(
      () => invokeWorkspace<{ size: number; version: string }>("read_file_info", { path }),
      {
        signal,
        isTransient,
      },
    );
  const info = await readInfo(options.signal);
  if (
    !Number.isSafeInteger(info.size) ||
    info.size < 0 ||
    info.size > 1024 * 1024 * 1024 ||
    typeof info.version !== "string" ||
    !info.version ||
    info.version.length > 256
  )
    throw new Error("This file cannot be downloaded (maximum 1 GB).");
  if (options.maxBytes !== undefined && info.size > options.maxBytes)
    throw new Error(`File is too large to preview (maximum ${options.maxBytes / 1024 / 1024} MB).`);
  checkCancelled();
  const key = JSON.stringify([path, info.version]);
  let transfer = remoteFileTransfers.get(key);
  if (!transfer) {
    const created: RemoteFileTransfer = {
      controller: new AbortController(),
      progress: new Set(),
      received: 0,
      result: Promise.resolve()
        .then(() => downloadRemoteFileCopy(path, key, info, readInfo, isTransient, created))
        .finally(() => {
          if (remoteFileTransfers.get(key) === created) remoteFileTransfers.delete(key);
        }),
    };
    remoteFileTransfers.set(key, created);
    transfer = created;
  }
  const shared = transfer;
  return new Promise<string>((resolve, reject) => {
    const progress = (received: number) => {
      try {
        options.onProgress?.(received, info.size);
      } catch (error) {
        reject(error);
        cancel();
      }
    };
    const release = () => {
      options.signal?.removeEventListener("abort", cancel);
      shared.progress.delete(progress);
    };
    const cancel = () => {
      release();
      if (shared.progress.size === 0 && remoteFileTransfers.get(key) === shared) {
        remoteFileTransfers.delete(key);
        shared.controller.abort();
      }
      reject(new DOMException("Cancelled", "AbortError"));
    };
    shared.progress.add(progress);
    options.signal?.addEventListener("abort", cancel, { once: true });
    void shared.result.then(
      (local) => {
        release();
        resolve(local);
      },
      (error: unknown) => {
        release();
        reject(error);
      },
    );
    if (shared.received > 0) progress(shared.received);
  });
}

async function downloadRemoteFileCopy(
  path: string,
  key: string,
  info: { size: number; version: string },
  readInfo: (signal: AbortSignal) => Promise<{ size: number; version: string }>,
  isTransient: (error: unknown) => boolean,
  transfer: RemoteFileTransfer,
): Promise<string> {
  const { signal } = transfer.controller;
  const onProgress = (received: number) => {
    transfer.received = received;
    for (const notify of transfer.progress) notify(received);
  };
  signal.throwIfAborted();
  const cached = await invokeLocal<string | null>("cached_remote_file_copy", { key });
  signal.throwIfAborted();
  if (cached) {
    onProgress(info.size);
    return cached;
  }
  const id = await invokeLocal<string>("begin_remote_file_copy", {
    name: basename(path),
    size: info.size,
    key,
  });
  try {
    await downloadRemoteChunks({
      size: info.size,
      signal,
      // The exact version read above rides on every chunk; the Host rejects a changed file.
      read: (offset, length) =>
        invokeWorkspace<RemoteChunk>("read_file_chunk", {
          path,
          version: info.version,
          offset,
          length,
        }),
      append: (offset, data) => invokeLocal<void>("append_remote_file_copy", { id, offset, data }),
      isTransient,
      onProgress,
    });
    signal.throwIfAborted();
    const current = await readInfo(signal);
    if (current.version !== info.version || current.size !== info.size)
      throw new Error("The file changed while downloading. Try again.");
    signal.throwIfAborted();
    return await retryTransient(() => invokeLocal<string>("finish_remote_file_copy", { id }), {
      signal,
      isTransient: isTransientFinishError,
    });
  } catch (error) {
    await invokeLocal<void>("cancel_remote_file_copy", { id }).catch(() => undefined);
    throw error;
  }
}

/** Runs a command line in the user's shell on this computer. */
export function runShellCommand(
  cwd: string,
  command: string,
  profile?: string,
): Promise<{ output: string; exitCode: number | null; timedOut: boolean }> {
  return invoke("run_shell_command", { cwd, command, profile: profile ?? null });
}

/** Whether a path on this computer is a folder; false when it is missing or on another machine. */
export function isLocalDirectory(path: string): Promise<boolean> {
  if (path.startsWith(REMOTE_PATH_PREFIX)) return Promise.resolve(false);
  return invoke<{ isDir: boolean }[]>("inspect_paths", { paths: [path] })
    .then((infos) => infos[0]?.isDir === true)
    .catch(() => false);
}

let hostHomeDir: (() => string) | undefined;

/** The Host runs the provider adapters in Node, where there is no Tauri command to ask. */
export function setHostHomeDir(resolve: () => string): void {
  hostHomeDir = resolve;
}

export function homeDir(): Promise<string> {
  if (hostHomeDir) return Promise.resolve(hostHomeDir());
  return invoke<string>("home_dir");
}

export function pathEnvironment(): Promise<Record<string, string>> {
  return invokeLocal<Record<string, string>>("path_environment");
}

/**
 * Folders chosen from the system picker. Multi-select is on, so several
 * projects can be opened in one pass; the dialog still returns a bare string
 * when only one was taken.
 */
export async function pickNativeFolders(
  title = t("Open projects"),
  multiple = true,
): Promise<string[]> {
  const selected = await open({
    directory: true,
    multiple,
    title,
  });
  if (Array.isArray(selected)) {
    return selected.filter((path) => !!path).map(slash);
  }
  return typeof selected === "string" && selected ? [slash(selected)] : [];
}

/** Shared in-app browser for adding projects and session folders. */
export async function pickFolders(title = t("Open projects"), multiple = true): Promise<string[]> {
  const folders = await requestFolderPicker({ title, multiple });
  for (const path of folders) await invoke<void>("authorize_project_path", { path });
  return folders;
}

/** A VS Code `.code-workspace` file, or null when the picker is dismissed. */
export async function pickCodeWorkspaceFile(): Promise<string | null> {
  const selected = await open({
    multiple: false,
    directory: false,
    title: t("Choose workspace"),
    filters: [{ name: t("VS Code workspace"), extensions: ["code-workspace"] }],
  });
  return typeof selected === "string" && selected ? slash(selected) : null;
}

export async function pickFiles(title = t("Attach files")): Promise<string[] | null> {
  const selected = await open({
    multiple: true,
    directory: false,
    title,
  });
  if (Array.isArray(selected)) {
    const paths = selected.filter((path): path is string => Boolean(path)).map(slash);
    return paths.length > 0 ? paths : null;
  }
  if (typeof selected === "string" && selected) return [slash(selected)];
  return null;
}

export async function pickImageFiles(title = t("Insert images")): Promise<string[] | null> {
  const selected = await open({
    multiple: true,
    directory: false,
    title,
    filters: [{ name: t("Images"), extensions: ["png", "jpg", "jpeg", "gif", "webp", "svg"] }],
  });
  if (Array.isArray(selected)) {
    const paths = selected.filter((path): path is string => Boolean(path)).map(slash);
    return paths.length > 0 ? paths : null;
  }
  if (typeof selected === "string" && selected) return [slash(selected)];
  return null;
}

export function cloneRepo(url: string, parent: string): Promise<string> {
  return invoke<string>("clone_repo", { url, parent }).then(slash);
}

export function readFilePreview(path: string, maxLines = 6, startLine?: number): Promise<string[]> {
  return invoke<string[]>("read_file_preview", {
    path,
    maxLines,
    startLine,
  });
}

export type FileMtime = {
  path: string;
  mtimeMs: number | null;
  isDir?: boolean;
  /** The machine refused to look (outside its projects, no permission): absence is not proven. */
  unverified?: boolean;
};

/**
 * One path's stat. `unavailable` means its machine could not be asked, which says
 * nothing about the file: never read it as "missing" (`mtimeMs: null`).
 */
export type FileStatOutcome = FileMtime | { path: string; unavailable: unknown };

/** Maximum paths accepted in one `stat_files` call by both Host and local Rust. */
export const MAX_STAT_FILES = 64;
/** Maximum concurrent `stat_files` calls in flight per owning machine. */
const MAX_STAT_CONCURRENCY_PER_MACHINE = 4;

type MachineStatLimiter = {
  active: number;
  queue: (() => void)[];
};

const statLimiters = new Map<string, MachineStatLimiter>();

function runWithMachineStatLimit<T>(machine: string, task: () => Promise<T>): Promise<T> {
  let limiter = statLimiters.get(machine);
  if (!limiter) {
    limiter = { active: 0, queue: [] };
    statLimiters.set(machine, limiter);
  }
  const start = () => {
    limiter.active += 1;
    // Dispatch may throw before it returns a promise. Always release the slot.
    return Promise.resolve()
      .then(task)
      .finally(() => {
        limiter.active -= 1;
        const next = limiter.queue.shift();
        if (next) {
          next();
        } else if (limiter.active === 0) {
          statLimiters.delete(machine);
        }
      });
  };
  if (limiter.active < MAX_STAT_CONCURRENCY_PER_MACHINE) return start();
  return new Promise<T>((resolve, reject) => {
    limiter.queue.push(() => {
      void start().then(resolve, reject);
    });
  });
}

/**
 * Parses the owning machine for `stat_files` routing, returning `undefined` for
 * malformed `remote://` paths (missing environment ID or host path) so they stay
 * `unverified` without poisoning valid local or remote chunks.
 */
function statMachineOf(path: string): string | undefined {
  if (!path.startsWith(REMOTE_PATH_PREFIX)) return "";
  const rest = slash(path).slice(REMOTE_PATH_PREFIX.length);
  const separator = rest.indexOf("/");
  if (separator <= 0 || separator === rest.length - 1) return undefined;
  return rest.slice(0, separator);
}

/** Matches the `remote://` normalization `remoteCommands` applies round-trip. */
function canonicalStatPath(path: string): string {
  if (!path.startsWith(REMOTE_PATH_PREFIX)) return path;
  const rest = slash(path).slice(REMOTE_PATH_PREFIX.length);
  const separator = rest.indexOf("/");
  if (separator <= 0) return path;
  const env = rest.slice(0, separator);
  const rawHost = rest.slice(separator + 1);
  const hostPath = /^[A-Za-z]:$/.test(rawHost)
    ? `${rawHost}/`
    : /^[A-Za-z]:\//.test(rawHost)
      ? rawHost
      : `/${rawHost}`;
  return `${REMOTE_PATH_PREFIX}${env}/${hostPath.startsWith("//") ? hostPath.slice(1) : hostPath.replace(/^\/+/, "")}`;
}

/**
 * Stats paths in input order, chunked to at most {@link MAX_STAT_FILES} unique
 * paths per `stat_files` call and bounded in concurrency per owning machine. A
 * machine or chunk that fails marks only its own paths `unavailable` and aborts
 * unstarted chunks for that machine in the same call; omitted or malformed
 * `remote://` paths stay `unverified` rather than reading as missing.
 */
export async function statFilesSettled(paths: string[]): Promise<FileStatOutcome[]> {
  if (paths.length === 0) return [];
  const groups = new Map<string, string[]>();
  const seenPerMachine = new Map<string, Set<string>>();
  for (const path of paths) {
    const machine = statMachineOf(path);
    if (machine === undefined) continue;
    let seen = seenPerMachine.get(machine);
    if (!seen) {
      seen = new Set();
      seenPerMachine.set(machine, seen);
      groups.set(machine, []);
    }
    if (seen.has(path)) continue;
    seen.add(path);
    groups.get(machine)!.push(path);
  }
  const byPath = new Map<string, FileStatOutcome>();
  await Promise.all(
    [...groups.entries()].map(async ([machine, group]) => {
      const chunks: string[][] = [];
      for (let offset = 0; offset < group.length; offset += MAX_STAT_FILES) {
        chunks.push(group.slice(offset, offset + MAX_STAT_FILES));
      }
      let failed = false;
      let failureReason: unknown;
      await Promise.all(
        chunks.map(async (chunk) => {
          if (failed) {
            for (const path of chunk) byPath.set(path, { path, unavailable: failureReason });
            return;
          }
          try {
            const entries = await runWithMachineStatLimit(machine, () => {
              if (failed) return Promise.reject(failureReason);
              return Promise.resolve()
                .then(() => invoke<FileMtime[]>("stat_files", { paths: chunk }))
                .catch((reason: unknown) => {
                  if (!failed) {
                    failed = true;
                    failureReason = reason;
                  }
                  throw reason;
                });
            });
            const byCanonical = new Map<string, string[]>();
            for (const requested of chunk) {
              const key = canonicalStatPath(requested);
              const list = byCanonical.get(key);
              if (list) list.push(requested);
              else byCanonical.set(key, [requested]);
            }
            for (const entry of entries) {
              byPath.set(entry.path, entry);
              const aliases = byCanonical.get(canonicalStatPath(entry.path));
              if (aliases) {
                for (const requested of aliases) {
                  if (!byPath.has(requested)) byPath.set(requested, { ...entry, path: requested });
                }
              }
            }
          } catch (reason) {
            if (!failed) {
              failed = true;
              failureReason = reason;
            }
            for (const path of chunk) byPath.set(path, { path, unavailable: reason });
          }
        }),
      );
    }),
  );
  return paths.map((path) => byPath.get(path) ?? { path, mtimeMs: null, unverified: true });
}

/** This computer's Windows drive roots (`C:/`) from the OS bitmask; empty elsewhere. Reads no disk. */
export function listWindowsDrives(): Promise<string[]> {
  return invoke<string[]>("list_windows_drives");
}

/** All-or-nothing stat: rejects with the first machine's error when any machine fails. */
export async function statFiles(paths: string[]): Promise<FileMtime[]> {
  const outcomes = await statFilesSettled(paths);
  const stats: FileMtime[] = [];
  for (const outcome of outcomes) {
    if ("unavailable" in outcome) throw outcome.unavailable;
    stats.push(outcome);
  }
  return stats;
}

export function readTextFile(path: string): Promise<string> {
  return invoke<string>("read_text_file", { path });
}

/** Raw bytes for the image viewer. Arrives as an ArrayBuffer, not base64. */
export async function readBinaryFile(path: string): Promise<Uint8Array<ArrayBuffer>> {
  const buffer = await invoke<ArrayBuffer | string>("read_binary_file", {
    path,
  });
  // A connected machine sends the bytes as base64 inside its JSON reply.
  return typeof buffer === "string" ? decodeBase64(buffer) : new Uint8Array(buffer);
}

export type { GeneratedImageAsset } from "./generatedImages";

export function saveGeneratedImage(input: {
  data: string;
  name: string;
}): Promise<import("./generatedImages").GeneratedImageAsset> {
  return invoke<import("./generatedImages").GeneratedImageAsset>("save_generated_image", input);
}

/**
 * Native "Save as" for base64 bytes the app already holds. The owner picks the destination;
 * resolves `false` when they cancel. Always runs on this computer.
 */
export function saveFileCopy(input: { name: string; data: string }): Promise<boolean> {
  return invokeLocal<boolean>("save_file_copy", input);
}

export function deleteGeneratedImages(paths: string[]): Promise<void> {
  return invoke<void>("delete_generated_images", { paths });
}

export function writeTextFile(path: string, content: string): Promise<void> {
  return invoke<void>("write_text_file", { path, content });
}

export type WriteBinaryFileOptions = {
  /** Refuse with `FILE_CHANGED` if the current local file bytes no longer match this SHA-256 hex digest. */
  expectedSha256?: string;
  /** Refuse with `FILE_CHANGED` if the remote target's Host version no longer matches at begin or commit. */
  baseVersion?: string;
};

/** Reads the Host's current version token for a remote file, or `undefined` for local paths. */
export async function readRemoteFileVersion(path: string): Promise<string | undefined> {
  if (!isRemotePath(path)) return undefined;
  const info = await invoke<{ size: number; version?: string }>("read_file_info", { path });
  return typeof info?.version === "string" && info.version ? info.version : undefined;
}

/**
 * Atomically writes raw binary bytes (e.g. edited .xlsx or .udf files).
 * Local files use `write_binary_file` (with a pre-rename SHA-256 check);
 * remote files reuse the staged chunked upload (`write_file_begin`/`write_file_commit`) with
 * `baseVersion` conflict protection on the original.
 */
export async function writeBinaryFile(
  path: string,
  bytes: Uint8Array,
  options?: WriteBinaryFileOptions,
): Promise<void> {
  if (isRemotePath(path)) {
    await writeLargeRemoteText(path, bytes, options?.baseVersion);
    return;
  }
  await invoke<void>("write_binary_file", {
    path,
    data: bytesToBase64(bytes),
    ...(options?.expectedSha256 ? { expectedSha256: options.expectedSha256 } : {}),
  });
}

/**
 * A file's text with the Host's version stamp (only a connected machine reports a version) and
 * the modification time of exactly these bytes as `statFiles` reports it, when known: an open
 * editor compares it with the file watcher's samples instead of reading the file again.
 */
export async function readTextFileVersioned(
  path: string,
): Promise<{ text: string; version?: string; mtimeMs?: number | null }> {
  if (!isRemotePath(path)) {
    const reply = await invoke<string | { text: string; mtimeMs?: number | null }>(
      "read_text_file",
      { path, withStamp: true },
    );
    return typeof reply === "string" ? { text: reply } : reply;
  }
  let reply: string | { text: string; version?: string; mtimeMs?: number | null };
  try {
    reply = await invoke<string | { text: string; version?: string }>("read_text_file", {
      path,
      withVersion: true,
    });
  } catch (error) {
    // A text file over the one-message limit is read in chunks when the Host offers that.
    if (!isTooLargeToEditError(error)) throw error;
    return await readLargeRemoteText(path, error);
  }
  // An older Host answers with the bare text.
  return typeof reply === "string" ? { text: reply } : reply;
}

/** Largest text a connected machine's file may be edited at (same as this computer). */
const REMOTE_EDIT_TEXT_MAX_BYTES = 8 * 1024 * 1024;
/** Raw bytes per chunk; base64 of it stays well inside the 1 MiB remote message cap. */
const REMOTE_EDIT_CHUNK_BYTES = 512 * 1024;
/** Request overhead (envelope, path, version) kept out of the single-message budget. */
const REMOTE_MESSAGE_CAP_BYTES = 1024 * 1024;
const REMOTE_MESSAGE_SLACK_BYTES = 16 * 1024;

const TOO_LARGE_TO_EDIT_PREFIX = "File is too large to edit";

function isTooLargeToEditError(error: unknown): boolean {
  return (error instanceof Error ? error.message : String(error)).startsWith(
    TOO_LARGE_TO_EDIT_PREFIX,
  );
}

function fileChangedWhileOpening(): Error {
  return new Error("FILE_CHANGED: The file changed on disk while it was being opened.");
}

async function readLargeRemoteText(
  path: string,
  tooLarge: unknown,
): Promise<{ text: string; version: string }> {
  const info = await invoke<{ size: number; version: string; textEditLimit?: number }>(
    "read_file_info",
    { path },
  );
  // No limit means an older Host: its own refusal stands.
  if (typeof info.textEditLimit !== "number") throw tooLarge;
  if (!Number.isSafeInteger(info.size) || info.size < 0 || typeof info.version !== "string")
    throw new Error("The connected computer returned invalid file information.");
  const limit = Math.min(info.textEditLimit, REMOTE_EDIT_TEXT_MAX_BYTES);
  if (info.size > limit)
    throw new Error(`${TOO_LARGE_TO_EDIT_PREFIX} (maximum ${limit / 1024 / 1024} MB).`);
  const isTransient = await transientRemoteFailure();
  // ignoreBOM keeps a leading byte-order mark in the text, so a save writes it back.
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const parts: string[] = [];
  let received = 0;
  while (received < info.size) {
    const length = Math.min(REMOTE_EDIT_CHUNK_BYTES, info.size - received);
    let chunk: RemoteChunk;
    try {
      chunk = await retryTransient(
        () =>
          invoke<RemoteChunk>("read_file_chunk", {
            path,
            version: info.version,
            offset: received,
            length,
          }),
        { isTransient },
      );
    } catch (error) {
      // The Host pins every chunk to the version read above.
      if (/changed while downloading/i.test(String(error))) throw fileChangedWhileOpening();
      throw error;
    }
    const bytes = decodeBase64(chunk.data);
    if (chunk.offset !== received || bytes.length !== chunk.length || bytes.length < 1)
      throw new Error("The connected computer returned an invalid file chunk.");
    if (bytes.indexOf(0) !== -1) throw new Error("Binary files cannot be edited.");
    try {
      parts.push(decoder.decode(bytes, { stream: true }));
    } catch {
      throw new Error("File is not valid UTF-8.");
    }
    received += bytes.length;
  }
  try {
    parts.push(decoder.decode());
  } catch {
    throw new Error("File is not valid UTF-8.");
  }
  const after = await invoke<{ size: number; version: string }>("read_file_info", { path });
  if (after.version !== info.version || after.size !== info.size) throw fileChangedWhileOpening();
  return { text: parts.join(""), version: info.version };
}

/**
 * Saves text. On a connected machine `baseVersion` (from `readTextFileVersioned` or the previous
 * save) makes the Host refuse with `FILE_CHANGED` when the file changed since; resolves the new
 * version when the Host reports one.
 */
export async function writeTextFileChecked(
  path: string,
  content: string,
  baseVersion?: string,
): Promise<{ version?: string }> {
  if (!isRemotePath(path)) {
    await writeTextFile(path, content);
    return {};
  }
  const encoded = new TextEncoder().encode(content);
  // The wire form is the JSON-escaped text; measure it so control characters count in full.
  const singleMessageBytes =
    encoded.length <= REMOTE_MESSAGE_CAP_BYTES / 6
      ? encoded.length
      : new TextEncoder().encode(JSON.stringify(content)).length;
  const reply =
    singleMessageBytes + path.length + REMOTE_MESSAGE_SLACK_BYTES <= REMOTE_MESSAGE_CAP_BYTES
      ? await invoke<{ version?: string } | null | undefined>("write_text_file", {
          path,
          content,
          ...(baseVersion ? { baseVersion } : {}),
        })
      : await writeLargeRemoteText(path, encoded, baseVersion);
  const result = reply && typeof reply === "object" ? reply : {};
  if (result.version) rememberWrittenVersion(path, content, result.version);
  return result;
}

/**
 * Saves text over the one-message limit as a staged upload: the Host keeps the original until
 * the commit swaps the finished temporary in, so any failure before it leaves the file untouched.
 * Hosts without the upload commands refuse with the 1 MB message.
 */
async function writeLargeRemoteText(
  path: string,
  bytes: Uint8Array,
  baseVersion?: string,
): Promise<{ version?: string }> {
  if (bytes.length > REMOTE_EDIT_TEXT_MAX_BYTES)
    throw new Error(
      `File is too large to save (maximum ${REMOTE_EDIT_TEXT_MAX_BYTES / 1024 / 1024} MB).`,
    );
  const begun = await invoke<{ uploadId: string; chunkBytes?: number }>("write_file_begin", {
    path,
    size: bytes.length,
    ...(baseVersion ? { baseVersion } : {}),
  });
  const { uploadId } = begun;
  const chunkBytes = Math.min(REMOTE_EDIT_CHUNK_BYTES, begun.chunkBytes ?? REMOTE_EDIT_CHUNK_BYTES);
  const isTransient = await transientRemoteFailure();
  try {
    for (let offset = 0; offset < bytes.length; offset += chunkBytes) {
      const data = bytesToBase64(bytes.subarray(offset, offset + chunkBytes));
      // A chunk is idempotent at its offset, so a passing outage retries just that chunk.
      await retryTransient(
        () => invoke<unknown>("write_file_chunk", { path, uploadId, offset, data }),
        { isTransient },
      );
    }
    const committed = await retryTransient(
      () => invoke<{ version?: string }>("write_file_commit", { path, uploadId }),
      { isTransient },
    );
    return committed;
  } catch (error) {
    // Best effort: the Host also expires and sweeps an upload nobody finishes.
    await invoke<unknown>("write_file_abort", { path, uploadId }).catch(() => undefined);
    throw error;
  }
}

const WRITTEN_VERSIONS_MAX = 32;
const writtenVersions = new Map<string, { content: string; version: string }>();

function rememberWrittenVersion(path: string, content: string, version: string): void {
  writtenVersions.delete(path);
  writtenVersions.set(path, { content, version });
  if (writtenVersions.size > WRITTEN_VERSIONS_MAX)
    writtenVersions.delete(writtenVersions.keys().next().value as string);
}

/**
 * The version the Host returned for the last successful save of exactly `content` at `path` from
 * this app, so another editor of the same file can adopt it when its peer saves. `undefined` when
 * the save is unknown or wrote different text.
 */
export function writtenTextVersion(path: string, content: string): string | undefined {
  const entry = writtenVersions.get(path);
  return entry && entry.content === content ? entry.version : undefined;
}

/** Whether `path` lives on a connected machine, where saves are version-checked. */
export function isConnectedMachinePath(path: string): boolean {
  return isRemotePath(path);
}

/** True for the Host's or native FS refusal to save over a file that changed after it was read. */
export function isFileChangedError(error: unknown): boolean {
  return /\bFILE_CHANGED\b/.test(error instanceof Error ? error.message : String(error));
}

/** Last path segment, or `/` for the filesystem root. */
export function basename(path: string): string {
  const trimmed = slash(path).replace(/\/+$/, "") || "/";
  if (/^[A-Za-z]:$/.test(trimmed)) return trimmed;
  const parts = trimmed.split("/").filter(Boolean);
  return parts[parts.length - 1] ?? trimmed;
}
