import { relative } from "node:path";
import { createHash } from "node:crypto";
import {
  existingPath,
  hostFileDiff,
  hostGitIndex,
  listAllHostFiles,
  listHostFiles,
  readHostFile,
  searchHostContent,
  searchHostFiles,
  createHostPath,
  writeHostFile,
} from "../workspaces/workspace";
import { hostBranches } from "../git/git-branches";
import { hostWorktrees } from "../git/git-worktrees";
import { scrubRuntimeLogText } from "../execution/runtime-logs";
import { inspectConversationPath, mutateConversationPath } from "./conversation-file-mutations";
import type { WorkspaceCommands } from "../workspaces/workspace-commands";

const path = { type: "string", minLength: 1, maxLength: 4096 };
/** Global Assistant Room only: an owner-chosen folder id from files.roots. Never a path. */
const root = { type: "string", minLength: 1, maxLength: 64 };
const expectedHash = {
  type: "string",
  minLength: 64,
  maxLength: 64,
  pattern: "^[a-f0-9]{64}$",
  description:
    "64-character SHA-256 tree or content hash from files.inspect; prevents overwriting concurrent changes.",
};
const pagination = {
  offset: { type: "integer", minimum: 0 },
  limit: { type: "integer", minimum: 1, maximum: 100 },
};
const textPage = {
  offset: { type: "integer", minimum: 0 },
  maxChars: { type: "integer", minimum: 200, maximum: 16000 },
};
const object = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});
const fileObject = (properties: Record<string, unknown>, required: string[] = []) =>
  object({ root, ...properties }, required);
export const CONVERSATION_FILE_TOOLS = {
  "files.inspect": fileObject({ path }, ["path"]),
  "files.rename": fileObject({ path, name: path, expectedHash }, ["path", "name", "expectedHash"]),
  "files.move": fileObject({ path, destinationParent: path, expectedHash }, [
    "path",
    "destinationParent",
    "expectedHash",
  ]),
  "files.copy": fileObject({ path, destinationParent: path, expectedHash }, [
    "path",
    "destinationParent",
    "expectedHash",
  ]),
  "files.delete": fileObject({ path, expectedHash }, ["path", "expectedHash"]),
  "files.create": fileObject({ parent: path, name: path, isDir: { type: "boolean" } }, [
    "parent",
    "name",
    "isDir",
  ]),
  "files.write": fileObject(
    {
      path,
      expectedHash: {
        type: "string",
        minLength: 64,
        maxLength: 64,
        pattern: "^[a-f0-9]{64}$",
        description:
          "64-character SHA-256 file content hash from files.read; prevents overwriting concurrent changes.",
      },
      content: { type: "string", maxLength: 1000000 },
    },
    ["path", "expectedHash", "content"],
  ),
  "files.list": fileObject({ path, ...pagination }),
  "files.index": fileObject(pagination),
  "files.search": fileObject(
    { query: { type: "string", minLength: 1, maxLength: 200 }, ...pagination },
    ["query"],
  ),
  "files.searchContent": fileObject(
    {
      query: { type: "string", minLength: 1, maxLength: 1000 },
      caseSensitive: { type: "boolean" },
      wholeWord: { type: "boolean" },
      regex: { type: "boolean" },
      include: { type: "string", maxLength: 1000 },
      exclude: { type: "string", maxLength: 1000 },
      ...pagination,
    },
    ["query"],
  ),
  "files.read": fileObject({ path, ...textPage }, ["path"]),
  "git.index": object(pagination),
  "git.fileDiff": object({ path, staged: { type: "boolean" }, ...textPage }, ["path"]),
  "git.branches": object({}),
  "git.worktrees": object({}),
} as const;
export const FILE_CONVERSATION_READS = Object.keys(CONVERSATION_FILE_TOOLS).filter(
  (action) =>
    ![
      "files.create",
      "files.write",
      "files.rename",
      "files.move",
      "files.copy",
      "files.delete",
    ].includes(action),
);
export const isFileConversationTool = (action: string) =>
  Object.hasOwn(CONVERSATION_FILE_TOOLS, action);
export function describeFileConversationTool(action: string) {
  if (!isFileConversationTool(action)) return undefined;
  if (action === "files.inspect")
    return "Inspect a workspace-relative file or directory and compute its SHA-256 expectedHash before rename, move, copy or delete. Bounded to 2000 entries and 32 MiB; rejects Git internals, symlinks and special files. Read-only.";
  if (action === "files.rename")
    return "Rename a single file or directory in place within this conversation's verified working copy. Read files.inspect first and pass its exact expectedHash; refuses collisions, Git internals and root changes. Global Room requires root and owner approval.";
  if (action === "files.move")
    return "Move a file or directory into an existing destinationParent within this conversation's verified working copy. Read files.inspect first and pass its exact expectedHash; refuses collisions and Git internals. Global Room requires root and owner approval.";
  if (action === "files.copy")
    return "Copy a file or directory into an existing destinationParent within this conversation's verified working copy. Read files.inspect first and pass its exact expectedHash; refuses collisions and Git internals. Global Room requires root and owner approval.";
  if (action === "files.delete")
    return "Delete an inspected file or directory tree from this conversation's verified working copy. Read files.inspect first and pass its exact expectedHash; refuses root deletion and Git internals. Global Room requires root and owner approval.";
  if (action === "files.create")
    return "Create a new empty file or directory (isDir=true) inside parent in this conversation's verified working copy. Refuses existing targets and Git internals. Global Room requires root (folder ID from files.roots) and exact owner approval.";
  if (action === "files.write")
    return "Save replacement text content to an existing file in this conversation's verified working copy. Read files.read first and pass its SHA-256 hash as expectedHash; concurrent changes or newly introduced [REDACTED] markers reject the save.";
  if (action === "files.list")
    return "List immediate directory entries at a workspace-relative path (defaults to root) with pagination. Read-only; in global Room pass root from files.roots. Does not authorize edits, commits or publication.";
  if (action === "files.index")
    return "List indexed workspace-relative file paths across this working copy with pagination and explicit truncation reporting. Read-only; in global Room pass root from files.roots. Does not authorize edits or commits.";
  if (action === "files.search")
    return "Search workspace-relative file and directory paths matching a query substring with pagination and explicit truncation. Read-only; in global Room pass root from files.roots. Does not authorize edits or commits.";
  if (action === "files.searchContent")
    return "Search file contents across this working copy with optional caseSensitive, wholeWord, regex, include and exclude filters. Returns paginated, credential-redacted previews with explicit truncation. Read-only.";
  if (action === "files.read")
    return "Read bounded, credential-redacted text from a workspace-relative file using character offset and maxChars, returning its SHA-256 hash for files.write. Read-only; in global Room pass root from files.roots.";
  if (action === "git.index")
    return "Read this working copy's Git status summary, paginated changed files and conflict list without modifying the repository. Read-only; does not stage, commit, checkout or publish.";
  if (action === "git.fileDiff")
    return "Read bounded, credential-redacted original and current text for one workspace-relative file's unstaged or staged (staged=true) Git diff using offset and maxChars. Read-only; does not modify Git state.";
  if (action === "git.branches")
    return "List local and tracked Git branches for this conversation's verified project working copy. Read-only; does not switch, create, delete, merge or push branches.";
  if (action === "git.worktrees")
    return "List Git worktrees attached to this conversation's verified project repository. Read-only; does not create, switch, prune or remove worktrees.";
  return undefined;
}
const page = <T>(items: T[], input: Record<string, unknown>) => {
  const offset = Number(input.offset ?? 0),
    limit = Number(input.limit ?? 30);
  return {
    items: items.slice(offset, offset + limit),
    total: items.length,
    offset,
    nextOffset: offset + limit < items.length ? offset + limit : null,
  };
};
const text = (value: string, input: Record<string, unknown>) => {
  const clean = scrubRuntimeLogText(value, Number.MAX_SAFE_INTEGER);
  const offset = Number(input.offset ?? 0),
    maxChars = Number(input.maxChars ?? 6000);
  return {
    text: clean.slice(offset, offset + maxChars),
    totalChars: clean.length,
    offset,
    nextOffset: offset + maxChars < clean.length ? offset + maxChars : null,
  };
};

/** root is resolved by the host from the authenticated session, never tool input. The
 * schema's `root` folder id belongs to the global Room, which resolves it before calling here. */
export async function callFileConversationTool(
  root: string,
  action: string,
  input: Record<string, unknown>,
  execute?: WorkspaceCommands["run"],
  authorized?: () => Promise<boolean>,
) {
  if (Object.hasOwn(input, "root"))
    throw new Error("root selects an Assistant folder and is only available in the global Room.");
  if (action === "files.inspect") return await inspectConversationPath(root, input.path);
  if (["files.rename", "files.move", "files.copy", "files.delete"].includes(action)) {
    if (!execute) throw new Error("Editor filesystem mutations unavailable.");
    return await mutateConversationPath(root, action, input, execute);
  }
  if (action === "files.create")
    return {
      path: await createHostPath(root, input.parent, input.name, input.isDir, authorized),
      created: true,
    };
  if (action === "files.write") {
    const current = await readHostFile(root, input.path);
    if (createHash("sha256").update(current).digest("hex") !== input.expectedHash)
      throw new Error("File changed on the host; reload before saving");
    const next = String(input.content);
    const countRedacted = (value: string) => value.split("[REDACTED]").length - 1;
    if (
      scrubRuntimeLogText(current, Number.MAX_SAFE_INTEGER) !== current &&
      countRedacted(next) > countRedacted(current)
    )
      throw new Error(
        "Refused to save: files.read redacted spans in this file and the new content introduces [REDACTED] markers. Edit this file with your local file tools or ask the owner.",
      );
    await writeHostFile(root, input.path, current, input.content, authorized);
    return {
      path: input.path,
      saved: true,
      hash: createHash("sha256").update(next).digest("hex"),
    };
  }
  if (action === "files.list") return page(await listHostFiles(root, input.path ?? "."), input);
  if (action === "files.index") {
    const { paths, complete } = await listAllHostFiles(root);
    return { ...page(paths, input), truncated: !complete };
  }
  if (action === "files.search") {
    const items = await searchHostFiles(root, input.query);
    return { ...page(items, input), truncated: items.length >= 200 };
  }
  if (action === "files.read") {
    const content = await readHostFile(root, input.path);
    return {
      path: input.path,
      hash: createHash("sha256").update(content).digest("hex"),
      ...text(content, input),
    };
  }
  if (action === "files.searchContent") {
    const result = await searchHostContent(root, input);
    const matches = [];
    for (const match of result.matches) {
      // Search can encounter symlinks. Prove each match belongs to this workspace
      // before exposing content, just as the editor's file reader does.
      const actual = await existingPath(root, match.relative).catch(() => undefined);
      if (!actual) continue;
      matches.push({
        ...match,
        path: relative(root, actual).replaceAll("\\", "/"),
        preview: scrubRuntimeLogText(match.preview, 1000),
      });
    }
    return { ...page(matches, input), truncated: result.truncated };
  }
  if (action === "git.index") {
    const { files, conflicts, ...state } = await hostGitIndex(root);
    return { ...state, ...page(files, input), conflicts: page(conflicts ?? [], input) };
  }
  if (action === "git.fileDiff") {
    const { original, current, ...state } = await hostFileDiff(
      root,
      input.path,
      input.staged === true,
    );
    return { ...state, original: text(original, input), current: text(current, input) };
  }
  if (action === "git.branches") return await hostBranches(root);
  if (action === "git.worktrees") return await hostWorktrees(root);
  throw new Error("Unsupported file conversation tool.");
}
