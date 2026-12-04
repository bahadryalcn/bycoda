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
const expectedHash = { type: "string", minLength: 64, maxLength: 64, pattern: "^[a-f0-9]{64}$" };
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
      expectedHash: { type: "string", minLength: 64, maxLength: 64, pattern: "^[a-f0-9]{64}$" },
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
  if (
    ["files.inspect", "files.rename", "files.move", "files.copy", "files.delete"].includes(action)
  )
    return "Inspect or mutate a file/directory in this conversation's verified working copy. Read files.inspect first and pass its exact expectedHash; the shared host editor queue rechecks it before commit and rejects observed changes. Arbitrary external filesystem writes are not an atomic tree transaction. Inspection is bounded to 2000 entries/32 MiB and rejects Git internals, links and special files. rename takes one name; move/copy take an existing destinationParent in the same checkout and refuse collisions. delete removes the inspected tree. No root deletion, arbitrary paths, Git actions or cross-project operations. Mutations reuse the editor filesystem service. The global Room has no working copy: it passes root (a folder id from files.roots) and each write needs exact in-app owner approval with a stable requestId.";
  if (action === "files.create" || action === "files.write")
    return "Create or save a file in the calling session's verified working copy through the existing editor service. Read before write and pass files.read's hash as expectedHash; concurrent changes reject the save. No cwd/project override, deletion, Git operation or publishing. Creation refuses an existing target. File content is bounded; writes do not execute it. The global Room passes root (a folder id from files.roots), approves each write exactly and keeps one requestId per operation.";
  return "Read files, search or inspect Git in the calling session's verified project working copy. Paths are workspace-relative (global Room: relative to the root folder id from files.roots, no approval needed for reads); no cwd/project override or Git writes. Results are bounded with pagination; search truncation is explicit. File/diff text uses character offsets after credential redaction. A read does not authorize edits, commits or publication.";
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
