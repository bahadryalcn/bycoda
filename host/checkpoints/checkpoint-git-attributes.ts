import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { directGit } from "../git/direct-git";
import { readGit } from "../git/git-read-retry";
import { snapshotConfig } from "./checkpoint-git-files";
import {
  hasGitConfigEnv,
  readRegularFileText,
  resolveStandardGitLayout,
} from "./checkpoint-git-root";
import type { SnapshotGit } from "./checkpoint-snapshot-git";

const MAX_ATTRIBUTES_BYTES = 1024 * 1024;
const READS_AT_ONCE = 32;
/** Any mention counts, also in a macro or a comment: Git then decides. */
const CONTENT_ATTRIBUTE = /filter|ident|working-tree-encoding/i;

const run: SnapshotGit = async (cwd, args) =>
  (
    await readGit(
      ["--no-pager", ...args],
      {
        cwd,
        lane: "turn",
        encoding: "buffer",
        windowsHide: true,
        timeout: 15_000,
        env: { GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" },
      },
      true,
    )
  ).stdout;

let systemFile: { git: string; path: Promise<string | undefined> } | undefined;
/** The attributes file of the Git installation. A Git that cannot name it is asked once. */
function systemAttributes(cwd: string): Promise<string | undefined> {
  // The Git that runs can change while the Host does.
  const git = `${directGit()?.file}\0${process.env.PATH}`;
  if (systemFile?.git === git) return systemFile.path;
  const asked = {
    git,
    path: run(cwd, ["var", "GIT_ATTR_SYSTEM"]).then(
      (out) => {
        const path = out.toString("utf8").trim();
        return isAbsolute(path) ? resolve(path) : undefined;
      },
      (error: { code?: unknown }) => {
        // Only an exit code is an answer; a timeout on a busy machine is not.
        if (typeof error?.code !== "number" && systemFile === asked) systemFile = undefined;
        return undefined;
      },
    ),
  };
  systemFile = asked;
  return asked.path;
}

/** Every place where Git may look for the user's attributes; one that does not exist is harmless. */
function userAttributes(): string[] {
  const { HOME, XDG_CONFIG_HOME, HOMEDRIVE, HOMEPATH } = process.env;
  const homes = [HOME, homedir(), HOMEDRIVE && HOMEPATH && `${HOMEDRIVE}${HOMEPATH}`];
  return [
    ...(XDG_CONFIG_HOME ? [join(XDG_CONFIG_HOME, "git", "attributes")] : []),
    ...new Set(homes.flatMap((home) => (home ? [join(home, ".config", "git", "attributes")] : []))),
  ];
}

/** Whether the file is there without naming such an attribute, is missing, or is anything else. */
async function readAttributes(path: string): Promise<"plain" | "missing" | "other"> {
  const read = await readRegularFileText(path, MAX_ATTRIBUTES_BYTES);
  if (read.status === "missing") return "missing";
  return read.status === "ok" && !CONTENT_ATTRIBUTE.test(read.text) ? "plain" : "other";
}

/**
 * Whether Git may store one of these files with other bytes than it has on disk because of
 * `filter`, `ident` or `working-tree-encoding`. False only when no attributes file that Git reads
 * for them names one, so callers can skip a `git check-attr`; true also means "not known".
 * `tracked` holds the index paths: Git uses an indexed attributes file that is missing on disk.
 */
export async function contentAttributesMayApply(
  cwd: string,
  paths: Iterable<string>,
  tracked: { has(path: string): boolean },
): Promise<boolean> {
  if (hasGitConfigEnv() || process.env.GIT_ATTR_SOURCE || process.env.GIT_ATTR_NOSYSTEM)
    return true;
  try {
    const layout = await resolveStandardGitLayout(cwd);
    if (layout.kind !== "root" || layout.root !== cwd) return true;
    const [config, system] = await Promise.all([snapshotConfig(cwd, run), systemAttributes(cwd)]);
    if (config.customAttributes || !system) return true;
    // Nothing tells that the cached settings are older than this file.
    const systemConfig = await readRegularFileText(
      join(dirname(system), "gitconfig"),
      MAX_ATTRIBUTES_BYTES,
    );
    if (systemConfig.status === "unsafe") return true;
    if (systemConfig.status === "ok") {
      const { text } = systemConfig;
      if (/attributesfile|\[\s*attr\b/i.test(text)) return true;
      if (/\[\s*include/i.test(text) && !config.includes) return true;
    }
    const fixed = [system, ...userAttributes(), join(layout.commonDir, "info", "attributes")];
    if ((await Promise.all(fixed.map(readAttributes))).includes("other")) return true;

    const files = new Set([".gitattributes"]);
    for (const path of paths)
      for (let end = path.lastIndexOf("/"); end > 0; end = path.lastIndexOf("/", end - 1)) {
        const file = `${path.slice(0, end)}/.gitattributes`;
        if (files.has(file)) break;
        files.add(file);
      }
    const list = [...files];
    for (let start = 0; start < list.length; start += READS_AT_ONCE) {
      const batch = list.slice(start, start + READS_AT_ONCE);
      const found = await Promise.all(batch.map((file) => readAttributes(join(cwd, file))));
      if (
        found.some((kind, at) => kind === "other" || (kind === "missing" && tracked.has(batch[at])))
      )
        return true;
    }
    return false;
  } catch {
    return true;
  }
}
