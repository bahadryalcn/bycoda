import { mkdir, readdir, rm } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { pullRequestError } from "../../../src/shared/model/host-contracts/pull-requests";
import { failureFields } from "../../diagnostics/failure-fields";
import { createLogger } from "../../diagnostics/logger";
import { hostGitExec } from "../../git/git-exec-pool";
import { readStateFile, writeFileAtomic } from "../../storage/atomic-write";
import { parseNameOnly, parseZeroContextHunks, type GuideDiff } from "./guide-normalize";
import { GUIDE_DIFF_FILE } from "./guide-prompt";

const log = createLogger("host.pull-requests.guide");

const FETCH_MS = 5 * 60_000;
const WORKTREE_MS = 5 * 60_000;
const READ_MS = 30_000;
const DIFF_MS = 2 * 60_000;
const NAMES_BUFFER_BYTES = 8 * 1024 * 1024;
/** A zero-context patch this large is far past what a guide can cover. */
const PATCH_BUFFER_BYTES = 64 * 1024 * 1024;
const MARKER = "run.json";
const SHA = /^[0-9a-f]{40}$/;
const RUN_ID = /^[a-z0-9]{8,32}$/;
const REMOTE = /^(?!-)[A-Za-z0-9._-]{1,100}$/;
/** A branch name git accepts that can never be read as an option or a range. */
const BRANCH = /^(?!-)(?!.*\.\.)(?!.*\/\/)(?!.*[/.]$)(?!.*\.lock$)[A-Za-z0-9._/+-]{1,255}$/;
/**
 * Agent instructions and settings a pull request may carry. The guide's model must never take
 * them as its own, so they leave the checkout before it starts.
 */
const AGENT_FILES = ["CLAUDE.md", "CLAUDE.local.md", "AGENTS.md", "AGENTS.override.md"];
const AGENT_DIRS = [".claude", ".codex"];
const AGENT_ROOT_FILES = [".mcp.json"];

export type GuideCheckoutInput = {
  /** The project checkout whose `remote` names the pull request's repository. */
  cwd: string;
  remote: string;
  number: number;
  baseBranch: string;
  /** The head the guide is written for; a different fetched head fails the run. */
  headSha: string;
  runId: string;
  signal?: AbortSignal;
};

export type GuideCheckout = {
  /** A detached worktree of the head, outside the project. */
  dir: string;
  baseSha: string;
  headSha: string;
  diff(): Promise<GuideDiff>;
  /** The unified diff of `base...head`, also written to `GUIDE_DIFF_FILE` in the checkout. */
  patch(): Promise<string>;
  /** Removes the worktree, the fetched refs and the run folder. Never throws. */
  dispose(): Promise<void>;
};

type GitOptions = {
  timeout?: number;
  signal?: AbortSignal;
  maxBuffer?: number;
  network?: boolean;
  /** An empty folder: no hook of the project runs for the guide's own Git writes. */
  hooks?: string;
};

async function git(cwd: string, args: string[], options: GitOptions = {}): Promise<string> {
  const { stdout } = await hostGitExec.exec(
    "git",
    [
      "-c",
      "core.pager=cat",
      ...(options.hooks ? ["-c", `core.hooksPath=${options.hooks}`] : []),
      ...args,
    ],
    {
      cwd,
      timeout: options.timeout ?? READ_MS,
      maxBuffer: options.maxBuffer ?? 1024 * 1024,
      lane: options.network ? "network" : "default",
      windowsHide: true,
      env: { GIT_TERMINAL_PROMPT: "0", GIT_LFS_SKIP_SMUDGE: "1" },
      ...(options.signal ? { signal: options.signal } : {}),
    },
  );
  return stdout;
}

/** The refs one run fetches into the project repository. */
export function guideRunRefs(runId: string) {
  return {
    head: `refs/bycoda/review-guide/${runId}/head`,
    base: `refs/bycoda/review-guide/${runId}/base`,
  };
}

function runPaths(root: string, runId: string) {
  const dir = join(root, runId);
  return { dir, hooks: join(dir, "hooks"), checkout: join(dir, "checkout") };
}

/** Removes what one run left in `cwd` and under `root`; each step tolerates the others failing. */
async function cleanupRun(root: string, runId: string, cwd: string | undefined): Promise<void> {
  const paths = runPaths(root, runId);
  await mkdir(paths.hooks, { recursive: true }).catch(() => undefined);
  if (cwd) {
    const refs = guideRunRefs(runId);
    const quiet = (args: string[]) =>
      git(cwd, args, { hooks: paths.hooks }).catch((error: unknown) => {
        log.debug("Review guide cleanup step failed", { step: args[0], ...failureFields(error) });
        return "";
      });
    await quiet(["worktree", "remove", "--force", paths.checkout]);
    await quiet(["update-ref", "-d", refs.head]);
    await quiet(["update-ref", "-d", refs.base]);
  }
  await rm(paths.dir, { recursive: true, force: true, maxRetries: 3 }).catch((error: unknown) =>
    log.warn("Could not remove a review guide checkout", failureFields(error)),
  );
  if (cwd)
    await git(cwd, ["worktree", "prune"]).catch((error: unknown) =>
      log.debug("Review guide worktree prune failed", failureFields(error)),
    );
}

async function rev(cwd: string, ref: string): Promise<string> {
  const sha = (await git(cwd, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]))
    .trim()
    .toLowerCase();
  if (!SHA.test(sha)) throw new Error(`Git did not resolve ${ref}.`);
  return sha;
}

/** What `git diff base...head` changed, read in the guide's checkout. */
export async function readGuideDiff(
  dir: string,
  baseSha: string,
  headSha: string,
  signal?: AbortSignal,
): Promise<GuideDiff> {
  if (!SHA.test(baseSha) || !SHA.test(headSha)) throw new Error("Not a commit SHA");
  const range = `${baseSha}...${headSha}`;
  const common = ["--no-ext-diff", "--no-textconv", "--find-renames", "--no-color"];
  const names = await git(dir, ["diff", "--name-only", "-z", ...common, range], {
    timeout: DIFF_MS,
    maxBuffer: NAMES_BUFFER_BYTES,
    signal,
  });
  const patch = await git(
    dir,
    ["diff", "--unified=0", "--src-prefix=a/", "--dst-prefix=b/", ...common, range],
    { timeout: DIFF_MS, maxBuffer: PATCH_BUFFER_BYTES, signal },
  );
  return { files: parseNameOnly(names), hunks: parseZeroContextHunks(patch) };
}

/** Writes the unified diff of `base...head` to `GUIDE_DIFF_FILE` in the checkout and returns it. */
export async function writeGuidePatch(
  dir: string,
  baseSha: string,
  headSha: string,
  signal?: AbortSignal,
): Promise<string> {
  if (!SHA.test(baseSha) || !SHA.test(headSha)) throw new Error("Not a commit SHA");
  const patch = await git(
    dir,
    [
      "diff",
      "--src-prefix=a/",
      "--dst-prefix=b/",
      "--no-ext-diff",
      "--no-textconv",
      "--find-renames",
      "--no-color",
      `${baseSha}...${headSha}`,
    ],
    { timeout: DIFF_MS, maxBuffer: PATCH_BUFFER_BYTES, signal },
  );
  await writeFileAtomic(join(dir, GUIDE_DIFF_FILE), patch);
  return patch;
}

/**
 * Removes the agent instruction and settings files the checkout holds (`CLAUDE.md`, `AGENTS.md`,
 * `.claude/`, `.codex/`, `.mcp.json`), only ever inside `dir`. Returns how many tracked files went.
 */
export async function stripAgentConfig(dir: string, signal?: AbortSignal): Promise<number> {
  const root = resolve(dir);
  const listed = await git(
    root,
    [
      "ls-files",
      "-z",
      "--",
      ...AGENT_FILES.map((name) => `:(glob,icase)**/${name}`),
      ...AGENT_DIRS.map((name) => `:(glob,icase)**/${name}/**`),
      ...AGENT_ROOT_FILES.map((name) => `:(glob,icase)${name}`),
    ],
    { timeout: READ_MS, maxBuffer: NAMES_BUFFER_BYTES, signal },
  );
  let removed = 0;
  for (const path of listed.split("\0")) {
    if (!path) continue;
    const target = resolve(root, path);
    const inside = relative(root, target);
    if (!inside || inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside)) continue;
    await rm(target, { force: true });
    removed++;
  }
  // A fresh worktree holds no untracked files, but the root folders go whole all the same.
  for (const name of [...AGENT_DIRS, ...AGENT_ROOT_FILES])
    await rm(join(root, name), { recursive: true, force: true });
  return removed;
}

/**
 * Fetches the pull request head and its base branch into run-owned refs, then adds a detached
 * worktree of the head under `root` with no hooks and no LFS downloads. Any failure removes
 * everything the run created; a fetched head other than `headSha` fails with `HEAD_MOVED`.
 * Managed workspaces are not used: they create branches and sessions.
 */
export async function createGuideCheckout(
  root: string,
  input: GuideCheckoutInput,
): Promise<GuideCheckout> {
  const headSha = input.headSha.toLowerCase();
  if (!RUN_ID.test(input.runId)) throw new Error("Invalid review guide run id.");
  if (!REMOTE.test(input.remote)) throw new Error("Invalid remote name.");
  if (!BRANCH.test(input.baseBranch)) throw new Error("The base branch name is not supported.");
  if (!SHA.test(headSha)) throw new Error("Not a commit SHA");
  if (!Number.isSafeInteger(input.number) || input.number < 1)
    throw new Error("Invalid pull request number.");
  const paths = runPaths(root, input.runId);
  const refs = guideRunRefs(input.runId);
  await mkdir(paths.hooks, { recursive: true });
  // Written first, so a Host that stops mid-run finds and removes this run at its next start.
  await writeFileAtomic(
    join(paths.dir, MARKER),
    JSON.stringify({ runId: input.runId, cwd: input.cwd }),
  );
  const dispose = () => cleanupRun(root, input.runId, input.cwd);
  try {
    await git(
      input.cwd,
      [
        "-c",
        "gc.auto=0",
        "-c",
        "maintenance.auto=false",
        "fetch",
        "--no-tags",
        "--no-write-fetch-head",
        "--no-recurse-submodules",
        "--quiet",
        input.remote,
        `+refs/pull/${input.number}/head:${refs.head}`,
        `+refs/heads/${input.baseBranch}:${refs.base}`,
      ],
      { timeout: FETCH_MS, network: true, hooks: paths.hooks, signal: input.signal },
    );
    const fetched = await rev(input.cwd, refs.head);
    if (fetched !== headSha)
      throw pullRequestError(
        "HEAD_MOVED",
        "The pull request got new commits while its guide started. Write the guide again.",
      );
    const baseSha = await rev(input.cwd, refs.base);
    await git(
      input.cwd,
      ["-c", "core.longpaths=true", "worktree", "add", "--detach", paths.checkout, headSha],
      { timeout: WORKTREE_MS, hooks: paths.hooks, signal: input.signal },
    );
    await stripAgentConfig(paths.checkout, input.signal);
    return {
      dir: paths.checkout,
      baseSha,
      headSha,
      diff: () => readGuideDiff(paths.checkout, baseSha, headSha, input.signal),
      patch: () => writeGuidePatch(paths.checkout, baseSha, headSha, input.signal),
      dispose,
    };
  } catch (error) {
    await dispose();
    throw error;
  }
}

function parseMarker(text: string): { runId: string; cwd: string } {
  const value = JSON.parse(text) as Record<string, unknown>;
  if (typeof value.runId !== "string" || !RUN_ID.test(value.runId))
    throw new Error("Invalid run id");
  if (typeof value.cwd !== "string" || !value.cwd) throw new Error("Invalid checkout");
  return { runId: value.runId, cwd: value.cwd };
}

/**
 * Removes the checkouts and refs of runs a stopped Host left behind. Call it before any run
 * starts. Returns how many run folders it removed.
 */
export async function sweepGuideCheckouts(root: string): Promise<number> {
  let entries: string[];
  try {
    entries = await readdir(root);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw error;
  }
  let removed = 0;
  for (const entry of entries) {
    if (!RUN_ID.test(entry)) continue;
    const marker = await readStateFile(join(root, entry, MARKER), parseMarker, {
      quarantine: false,
    }).catch(() => undefined);
    const cwd =
      marker?.status === "ok" && marker.value.runId === entry ? marker.value.cwd : undefined;
    await cleanupRun(root, entry, cwd);
    removed++;
  }
  return removed;
}
