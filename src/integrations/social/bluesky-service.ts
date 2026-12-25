/** Where a Bluesky account lives, and the errors its server documents. Dependency-free. */

export const BLUESKY_SERVICE = "https://bsky.social";
export const BLUESKY_VIDEO_SERVICE = "https://video.bsky.app";

/**
 * The origin of an account server, or undefined when it is not a public HTTPS address on the
 * standard port. The Host also resolves the name and checks its addresses before it connects.
 */
export function blueskyServiceOrigin(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 300) return undefined;
  const parsed = URL.parse(value.trim());
  if (
    !parsed ||
    parsed.protocol !== "https:" ||
    parsed.username ||
    parsed.password ||
    parsed.port ||
    parsed.search ||
    parsed.hash ||
    parsed.pathname !== "/" ||
    // The last label starts with a letter, which excludes IP addresses; one dot excludes localhost.
    !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/.test(
      parsed.hostname,
    ) ||
    /\.(?:local|localhost|internal|home\.arpa)$/.test(parsed.hostname)
  )
    return undefined;
  return parsed.origin;
}

/** Documented AT Protocol error names this app tells apart. */
export const BLUESKY_ERRORS: Readonly<Record<string, string | undefined>> = {
  ExpiredToken: "bluesky.token_expired",
  InvalidToken: "bluesky.token_expired",
  AuthFactorTokenRequired: "bluesky.sign_in_code_required",
  AuthenticationRequired: "bluesky.password_refused",
  AccountTakedown: "bluesky.account_blocked",
  AccountSuspended: "bluesky.account_blocked",
  AccountDeactivated: "bluesky.account_blocked",
  RecordNotFound: "bluesky.record_not_found",
};
