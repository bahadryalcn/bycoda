import { isoTimestamp } from "../../../src/shared/lib/time/timestamps";
import { pullRequestError } from "../../../src/shared/model/host-contracts/pull-requests";

/** Who waits for a read: the owner on screen, or the background poll. */
export type ReadMode = "interactive" | "background";

export type QuotaResource = {
  /** GitHub's `x-ratelimit-resource`: `core`, `graphql`, `search`, … */
  resource: string;
  remaining: number;
  limit: number;
  /** Epoch ms when GitHub refills the resource. */
  resetAt: number;
};

/** Background reads stop below this share of a resource; interactive ones go down to 1. */
const BACKGROUND_FLOOR = 0.1;
const BACKOFF_START_MS = 30_000;
const BACKOFF_MAX_MS = 15 * 60_000;
/** A stated wait beyond this is treated as malformed, so reads are never parked for days. */
const MAX_PAUSE_MS = 2 * 60 * 60_000;

/** Only GitHub's own wording counts; titles that mention "rate limit" must not pause reads. */
const SECONDARY_LIMIT =
  /secondary rate limit|abuse detection mechanism|API rate limit (?:already )?exceeded/i;

const headerNumber = (headers: Headers, name: string): number | undefined => {
  const raw = headers.get(name);
  if (raw === null || raw.trim() === "") return undefined;
  const value = Number(raw);
  return Number.isFinite(value) ? value : undefined;
};

/**
 * Whether a response is GitHub limiting requests, and until when if it said so. A rate limit is a
 * 429, a 403 with no requests remaining, or a 403/200 body naming a (secondary) rate limit.
 */
export function rateLimitStop(
  status: number,
  headers: Headers,
  body: string,
  now: number,
): { until?: number } | null {
  const remaining = headers.get("x-ratelimit-remaining");
  const limited =
    status === 429 ||
    (status === 403 && (remaining === "0" || SECONDARY_LIMIT.test(body))) ||
    (status === 200 && /"type"\s*:\s*"RATE_LIMITED"/.test(body));
  if (!limited) return null;
  const retryAfter = headerNumber(headers, "retry-after");
  if (retryAfter !== undefined && retryAfter >= 0) return { until: now + retryAfter * 1_000 };
  const reset = headerNumber(headers, "x-ratelimit-reset");
  if (remaining === "0" && reset !== undefined) return { until: reset * 1_000 };
  return {};
}

/** Error text a rate-limited read throws; the time is in the text, as the contract asks. */
export function rateLimitedError(until: number): Error {
  return pullRequestError(
    "RATE_LIMITED",
    `GitHub is limiting requests; retry at ${isoTimestamp(until) ?? "an unknown time"}`,
  );
}

/** The retry time named by a `PULL_REQUEST_RATE_LIMITED:` message, in epoch ms. */
export function rateLimitRetryAt(message: string): number | undefined {
  const match = /^PULL_REQUEST_RATE_LIMITED:.*retry at (\S+)$/.exec(message);
  const at = match ? Date.parse(match[1]!) : Number.NaN;
  return Number.isFinite(at) ? at : undefined;
}

/**
 * GitHub request budget, learned from response headers only. Each admitted request reserves one
 * unit until the next response corrects the count, so a burst cannot overshoot the floor.
 */
export class GithubQuota {
  private readonly resources = new Map<string, QuotaResource>();
  private pausedUntil = 0;
  private backoffMs = 0;

  constructor(private readonly now: () => number = () => Date.now()) {}

  /** Throws `PULL_REQUEST_RATE_LIMITED:` when a read of `resource` must wait. */
  admit(resource: string, mode: ReadMode): void {
    const now = this.now();
    if (now < this.pausedUntil) throw rateLimitedError(this.pausedUntil);
    const entry = this.resources.get(resource);
    if (!entry || now >= entry.resetAt) return;
    const floor = mode === "background" ? Math.ceil(entry.limit * BACKGROUND_FLOOR) : 1;
    if (entry.remaining < floor) throw rateLimitedError(entry.resetAt);
    entry.remaining -= 1;
  }

  /** Records the `x-ratelimit-*` headers of any response, a 304 included. */
  observe(headers: Headers): void {
    const resource = headers.get("x-ratelimit-resource");
    const remaining = headerNumber(headers, "x-ratelimit-remaining");
    const limit = headerNumber(headers, "x-ratelimit-limit");
    const reset = headerNumber(headers, "x-ratelimit-reset");
    if (!resource || remaining === undefined || limit === undefined || reset === undefined) return;
    this.resources.set(resource, { resource, remaining, limit, resetAt: reset * 1_000 });
  }

  /** A request went through; an unstated pause starts from 30 s again next time. */
  succeeded(): void {
    this.backoffMs = 0;
  }

  /** Stops every request until `until`, or for a doubling wait (30 s to 15 min) when unknown. */
  pause(until?: number): number {
    const now = this.now();
    if (until === undefined) {
      this.backoffMs = this.backoffMs
        ? Math.min(this.backoffMs * 2, BACKOFF_MAX_MS)
        : BACKOFF_START_MS;
      until = now + this.backoffMs;
    }
    this.pausedUntil = Math.max(this.pausedUntil, Math.min(until, now + MAX_PAUSE_MS), now + 1_000);
    return this.pausedUntil;
  }

  snapshot(): { resources: QuotaResource[]; pausedUntil?: number } {
    const now = this.now();
    const resources = [...this.resources.values()].map((entry) => ({ ...entry }));
    return now < this.pausedUntil ? { resources, pausedUntil: this.pausedUntil } : { resources };
  }
}
