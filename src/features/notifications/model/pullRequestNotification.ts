/**
 * Click targets of pull request notifications. A watch wake names its conversation and opens it
 * with the pull request panel beside it; a finished review guide names its project checkout and
 * opens the panel on the Guide tab. Both parts are URI-encoded, so a target never holds `:` or
 * `/` of its own (macOS splits banner identifiers at `/`).
 */
const WAKE_PREFIX = "pull-request:";
/** `BACKGROUND_NOTIFICATION_TARGETS.pullRequests`: a guide belongs to no conversation. */
const GUIDE_PREFIX = "background:pull-requests:";

export type PullRequestClick =
  | { kind: "wake"; sessionId: string; url: string }
  | { kind: "guide"; cwd: string; url: string };

export const pullRequestWakeTarget = (sessionId: string, url: string) =>
  `${WAKE_PREFIX}${encodeURIComponent(sessionId)}:${encodeURIComponent(url)}`;

export const pullRequestGuideTarget = (cwd: string, url: string) =>
  `${GUIDE_PREFIX}${encodeURIComponent(cwd)}:${encodeURIComponent(url)}`;

function parts(rest: string): [string, string] | null {
  const [first, second, extra] = rest.split(":");
  if (!first || !second || extra !== undefined) return null;
  try {
    return [decodeURIComponent(first), decodeURIComponent(second)];
  } catch {
    return null;
  }
}

/** The pull request notification behind a clicked target, or null for any other target. */
export function pullRequestFromClick(target: string): PullRequestClick | null {
  if (target.startsWith(WAKE_PREFIX)) {
    const found = parts(target.slice(WAKE_PREFIX.length));
    return found ? { kind: "wake", sessionId: found[0], url: found[1] } : null;
  }
  if (target.startsWith(GUIDE_PREFIX)) {
    const found = parts(target.slice(GUIDE_PREFIX.length));
    return found ? { kind: "guide", cwd: found[0], url: found[1] } : null;
  }
  return null;
}
