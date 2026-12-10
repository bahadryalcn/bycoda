import { hostGitExec } from "../git/git-exec-pool";
import { hostGitStarts } from "../git/git-start-gate";
import { existingPath, hostGitIndex, workspacePath } from "../workspaces/workspace";
import { relative, sep } from "node:path";
import { lstat } from "node:fs/promises";
import { scrubRuntimeLogText } from "../execution/runtime-logs";
import { GIT_PUBLISH_READS, GIT_PUBLISH_TOOLS } from "./conversation-git-publish";
const text = { type: "string", minLength: 1, maxLength: 4096 };
const object = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});
const write = { requestId: text, expectedStatus: { type: "string", pattern: "^[a-f0-9]{64}$" } };
const page = {
  offset: { type: "integer", minimum: 0 },
  limit: { type: "integer", minimum: 1, maximum: 100 },
};
const organizationPage = {
  ...page,
  memberOffset: {
    type: "integer",
    minimum: 0,
    description:
      "Offset for sessionIds within each returned folder. Keep the parent offset when following membership pagination.",
  },
};
export const PROJECT_MANAGEMENT_TOOLS = {
  "projects.organization.register": object(
    {
      requestId: text,
      mode: { enum: ["existing", "new"] },
      path: { ...text, description: "Absolute existing folder path. Required for mode existing." },
      name: { ...text, maxLength: 120, description: "New project name. Required for mode new." },
      parentPath: { ...text, description: "Optional absolute parent folder for mode new." },
    },
    ["requestId", "mode"],
  ),
  "projects.organization.read": object(organizationPage),
  "projects.organization.status": object(
    {
      requestId: text,
      originalInput: {
        type: "object",
        description:
          "For a Room workspace transfer, the exact original patch input; status never replays it.",
      },
      ...organizationPage,
    },
    ["requestId"],
  ),
  "projects.organization.patch": object(
    {
      requestId: text,
      expectedRevision: {
        type: "string",
        pattern: "^[a-f0-9]{64}$",
        description:
          "64-character hex revision from projects.organization.read; rejects stale concurrent edits.",
      },
      change: {
        type: "object",
        description:
          "One approved desktop change, or batch(changes[]) to apply up to 200 changes sequentially in one approved call (folderCreate/groupCreate accept ref, referenced via $ref:<ref> in later steps; no nested batch). Read projects.organization.read for the revision, allProjects, and appearance options. Project (projectName, projectGroup, projectPin, projectMove, projectTag, projectIcon, projectColor, and railBackground with target:project accept optional targetProjectCwd from allProjects for any visible unlocked project): projectName(name,targetProjectCwd?), projectGroup(groupId or null,targetProjectCwd?), projectPin(pinned,targetProjectCwd?), projectMove(step,targetProjectCwd?), projectTag(tag,targetProjectCwd?), projectIcon(icon,targetProjectCwd?), projectColor(color,targetProjectCwd?), projectLogo(path), projectChatBackground(path?,emptyOpacity?,sessionOpacity?,scope?,effect?). Group: groupCreate(name,ref?,color?,icon?,tag?), groupName(name,groupId?), groupMove(step,groupId?), groupDelete(groupId), groupColor(groupId,color), groupTag(groupId,tag), groupIcon(groupId,icon). Rail: railBackground(target:project|group,groupId for group,targetProjectCwd? for project,part:header|body,value). Folder: folderCreate(name,sessionIds,parentId?,ref?,color?,icon?,background?), folderName(folderId,name), folderColor(folderId,color), folderIcon(folderId,icon), folderBackground(folderId,value), folderMove(folderId,target), folderOrder(folderIds), folderSessions(folderId,sessionIds), folderDelete(folderId). Session: sessionName(sessionId,name), sessionPin(sessionId,pinned), sessionMove(sessionId,folderId or null), sessionOrder(list:loose|pinned,sessionIds), sessionTag(sessionId,tag), sessionIcon(sessionId,icon), sessionColor(sessionId,color), sessionLogo(sessionId,path), sessionRowBackground(sessionId,value), sessionChatBackground(sessionId,path?,emptyOpacity?,sessionOpacity?,scope?,effect?). tag is personal|work|null. color is palette index 0–8, six-digit HEX, or null. icon accepts null to reset. value is {color,opacity} (opacity 0–100) or null. Logo and background paths are working-directory-relative; null clears. Only visible IDs are accepted.",
      },
    },
    ["requestId", "expectedRevision", "change"],
  ),
  "projects.browse": object({
    path: text,
    offset: { type: "integer", minimum: 0 },
    limit: { type: "integer", minimum: 1, maximum: 100 },
  }),
  "projects.createDirectory": object(
    { requestId: text, path: text, name: { type: "string", minLength: 1, maxLength: 200 } },
    ["requestId", "path", "name"],
  ),
  "projects.open": object({ requestId: text, path: text }, ["requestId", "path"]),
  "git.stash": object(
    {
      ...write,
      paths: { type: "array", minItems: 1, maxItems: 100, items: text },
      message: { type: "string", maxLength: 1000 },
    },
    ["requestId", "expectedStatus", "paths"],
  ),
  "git.pull": object(write, ["requestId", "expectedStatus"]),
  ...GIT_PUBLISH_TOOLS,
} as const;
export const PROJECT_MANAGEMENT_READS = new Set<string>([
  ...GIT_PUBLISH_READS,
  "projects.browse",
  "projects.organization.read",
  "projects.organization.status",
]);
export type ProjectManagementAction = keyof typeof PROJECT_MANAGEMENT_TOOLS;
export const isProjectManagementAction = (action: string): action is ProjectManagementAction =>
  Object.hasOwn(PROJECT_MANAGEMENT_TOOLS, action);
/** Scope is the already unlocked project root. Symlinks cannot escape it. */
export async function projectManagementPath(root: string, path: unknown = ".") {
  const checked = workspacePath(root, path, true);
  if (!relative(root, checked)) return checked;
  return existingPath(root, relative(root, checked));
}
/** Called only inside HostGitService.managedAction after exact status approval.
 * No raw command, credential, remote URL, destructive reset or stash-all API. */
export async function runConversationGitAction(
  cwd: string,
  action: "git.stash" | "git.pull",
  input: Record<string, unknown>,
) {
  let args: string[];
  if (action === "git.pull") {
    if ((await hostGitIndex(cwd)).files.length)
      throw new Error("Pull requires a clean working tree and index.");
    args = ["pull", "--ff-only"];
  } else {
    if (!Array.isArray(input.paths) || !input.paths.length || input.paths.length > 100)
      throw new Error("Choose explicit files to stash.");
    const paths: string[] = [];
    for (const value of input.paths) {
      const path = workspacePath(cwd, value);
      const relativePath = relative(cwd, path).split(sep).join("/");
      const current = await lstat(path).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT" || error.code === "ENOTDIR") return undefined;
        throw error;
      });
      // Deleted tracked paths are valid; existing files still get canonical containment.
      if (current) {
        await existingPath(cwd, relative(cwd, path));
        if (!current.isFile()) throw new Error("Stash accepts explicit regular files only.");
      } else {
        // A missing directory is still a recursive Git pathspec. Accept only an
        // exact normal file in the index, never a directory prefix or submodule.
        await hostGitStarts.enter();
        const tracked = await hostGitExec.exec(
          "git",
          ["--literal-pathspecs", "ls-files", "--stage", "-z", "--", relativePath],
          { cwd, windowsHide: true, timeout: 10_000, maxBuffer: 1024 * 1024 },
        );
        const rows = tracked.stdout.split("\0").filter(Boolean);
        if (
          rows.length !== 1 ||
          !/^100(?:644|755) [a-f0-9]+ 0\t/.test(rows[0]) ||
          rows[0].slice(rows[0].indexOf("\t") + 1) !== relativePath
        )
          throw new Error("Stash accepts explicit regular files only.");
      }
      paths.push(relativePath);
    }
    if (
      input.message !== undefined &&
      (typeof input.message !== "string" ||
        input.message.length > 1000 ||
        input.message.includes("\0"))
    )
      throw new Error("Invalid stash message.");
    args = [
      "--literal-pathspecs",
      "stash",
      "push",
      "--include-untracked",
      "-m",
      String(input.message ?? "bycoda approved stash"),
      "--",
      ...paths,
    ];
  }
  await hostGitStarts.enter();
  const result = await hostGitExec.exec("git", ["-c", "core.pager=cat", ...args], {
    cwd,
    windowsHide: true,
    timeout: 120_000,
    maxBuffer: 1024 * 1024,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" },
  });
  return { output: scrubRuntimeLogText(result.stdout, 8000) };
}
