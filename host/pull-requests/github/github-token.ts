import { elapsedSince, monotonicNow } from "../../../src/shared/lib/time/timestamps";
import { pullRequestError } from "../../../src/shared/model/host-contracts/pull-requests";
import type { GhRuntime } from "../../git/gh-runtime";

const TOKEN_MS = 5 * 60_000;
const MISS_MS = 10_000;

export type TokenSource = { get(signal?: AbortSignal): Promise<string>; invalidate(): void };

/** Maps a failed `gh auth token` to a pull request error without echoing gh's output. */
export function tokenError(error: unknown): Error {
  const message = error instanceof Error ? error.message : String(error);
  const name = error instanceof Error ? error.name : "";
  if (
    name === "AbortError" ||
    name === "TimeoutError" ||
    /timed out|ETIMEDOUT|killed/i.test(message)
  )
    return pullRequestError("TIMEOUT", "Reading the GitHub sign-in took too long.");
  if (
    /No GitHub CLI|not published|could not be downloaded|still being installed|installation is incomplete|verification failed|checksums/i.test(
      message,
    )
  ) {
    // These texts are Bycoda's own install messages; they carry no secret.
    return pullRequestError("MISSING_CLI", message.split("\n")[0]!);
  }
  return pullRequestError(
    "UNAUTHENTICATED",
    "GitHub is not signed in on this computer. Run gh auth login in a terminal, choose github.com and complete sign-in, then try again.",
  );
}

/**
 * The GitHub API token of gh's sign-in, cached in memory for 5 minutes (a failure for 10 s).
 * Concurrent callers share one `gh auth token` run. The token is never written or logged.
 */
export class GithubToken implements TokenSource {
  private cached?: { at: number; token?: string; error?: Error };
  private pending?: Promise<string>;

  constructor(
    private readonly runtime: Pick<GhRuntime, "token">,
    private readonly now: () => number = monotonicNow,
  ) {}

  async get(signal?: AbortSignal): Promise<string> {
    signal?.throwIfAborted();
    const cached = this.cached;
    if (cached && elapsedSince(cached.at, this.now()) < (cached.token ? TOKEN_MS : MISS_MS)) {
      if (cached.token) return cached.token;
      throw cached.error!;
    }
    this.pending ??= this.read();
    return await abortable(this.pending, signal);
  }

  /** GitHub refused the token: the next call reads it from gh again. */
  invalidate(): void {
    this.cached = undefined;
  }

  private read(): Promise<string> {
    // The shared read has gh's own deadline; one caller's abort must not fail the others.
    return this.runtime
      .token()
      .then(
        (token) => {
          this.cached = { at: this.now(), token };
          return token;
        },
        (error: unknown) => {
          const mapped = tokenError(error);
          this.cached = { at: this.now(), error: mapped };
          throw mapped;
        },
      )
      .finally(() => {
        this.pending = undefined;
      });
  }
}

function abortable<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}
