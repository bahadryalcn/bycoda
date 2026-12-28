import { createLogger } from "../diagnostics/logger";
import { hostGitExec } from "./git-exec-pool";

const log = createLogger("git.read");

/** How long a Git command that only looks something up may take before it counts as hung. */
const GIT_LOOKUP_MS = 10_000;

type Options = Parameters<typeof hostGitExec.exec>[2];
type Output<T> = Promise<{ stdout: T; stderr: T }>;

/** The pool killed the command at its deadline, or it could not start before that. */
function timedOut(error: unknown): boolean {
  const { code, killed } = (error ?? {}) as { code?: unknown; killed?: unknown };
  return killed ? code === null : code === "ETIMEDOUT";
}

/**
 * Runs a Git command that changes nothing, and once more when it reached its deadline; the first
 * process has ended by then. A command that writes must never come here. A `lookup` (`config`,
 * `rev-parse`) answers at once, so its first try gets less time; the second try has the whole
 * timeout, for a busy computer.
 */
export function readGit(
  args: readonly string[],
  options: Options & { encoding: "buffer" },
  lookup?: boolean,
): Output<Buffer<ArrayBuffer>>;
export function readGit(
  args: readonly string[],
  options: Options & { encoding?: BufferEncoding },
  lookup?: boolean,
): Output<string>;
export async function readGit(
  args: readonly string[],
  options: Options,
  lookup = false,
): Output<string | Buffer<ArrayBuffer>> {
  const timeout = lookup ? Math.min(GIT_LOOKUP_MS, options.timeout) : options.timeout;
  try {
    return await hostGitExec.exec("git", args, { ...options, timeout });
  } catch (error) {
    if (!timedOut(error) || options.signal?.aborted) throw error;
    log.warn("git read timed out and runs again", {
      command: args.find((arg) => !arg.startsWith("-")),
      timeoutMs: timeout,
    });
    return hostGitExec.exec("git", args, options);
  }
}
