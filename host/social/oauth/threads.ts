import type { SocialCredential } from "../social-credentials";
import type { OAuthPlatformConfig, OAuthRuntime } from "./oauth-platform";
import { SocialRefreshError } from "./refresh-error";

const GRAPH = "https://graph.threads.com";

/**
 * Threads takes tokens and the app secret in the query of these calls. The addresses stay on the
 * Host, and every failure is replaced by a fixed text so none of them can be repeated in an error.
 */
async function tokenRequest(
  runtime: OAuthRuntime,
  path: string,
  query: Record<string, string>,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await runtime.fetcher(`${GRAPH}/${path}?${new URLSearchParams(query)}`, {
    method: "GET",
    redirect: "error",
    cache: "no-store",
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(15_000),
  });
  const body: unknown = await response.json().catch(() => undefined);
  return {
    status: response.status,
    body: body && typeof body === "object" ? (body as Record<string, unknown>) : {},
  };
}

function longLived(
  runtime: OAuthRuntime,
  body: Record<string, unknown>,
): SocialCredential | undefined {
  const expiresAt = runtime.now() + Number(body.expires_in) * 1000;
  return typeof body.access_token === "string" &&
    body.access_token &&
    Number.isSafeInteger(expiresAt) &&
    expiresAt > runtime.now()
    ? { accessToken: body.access_token, expiresAt }
    : undefined;
}

export const threadsOAuth: OAuthPlatformConfig = {
  platform: "threads",
  enabled: true,
  authorizeUrl: () => "https://threads.com/oauth/authorize",
  tokenUrl: () => `${GRAPH}/oauth/access_token`,
  scopeSeparator: ",",
  extraScopes: (_accountType, current) =>
    current.includes("threads_basic") ? [] : ["threads_basic"],
  clientIdParam: "client_id",
  tokenClientAuth: "body",
  clientSecretRequired: true,
  pkce: false,
  /** Threads has no refresh token: the unexpired 60-day token renews itself. */
  async refresh(runtime, account, credential) {
    if (
      !runtime.config ||
      !account.scopes.includes("threads_basic") ||
      credential.expiresAt === undefined ||
      credential.expiresAt <= runtime.now()
    )
      throw new SocialRefreshError(
        "permanent",
        "The Threads connection expired or lost a permission. Reconnect the account.",
      );
    const answer = await tokenRequest(runtime, "refresh_access_token", {
      grant_type: "th_refresh_token",
      access_token: credential.accessToken,
    }).catch(() => undefined);
    const refreshed = answer?.status === 200 ? longLived(runtime, answer.body) : undefined;
    if (refreshed) return refreshed;
    // 190 is the documented code of a revoked or expired token.
    const code = (answer?.body.error as { code?: unknown } | undefined)?.code;
    throw new SocialRefreshError(
      code === 190 ? "permanent" : "transient",
      "Threads token refresh failed. Reconnect the account.",
    );
  },
  async identity(runtime, { credential, token }) {
    const exchanged = await tokenRequest(runtime, "access_token", {
      grant_type: "th_exchange_token",
      client_secret: runtime.config.clientSecret!,
      access_token: credential.accessToken,
    }).catch(() => undefined);
    const renewed = exchanged?.status === 200 ? longLived(runtime, exchanged.body) : undefined;
    if (!renewed) throw new Error("OAuth could not get a long-lived Threads token.");
    Object.assign(credential, renewed);
    delete credential.refreshToken;
    // The token answer names no scopes, and requested scopes are not evidence of granted ones.
    // Only the app itself (or a tester of the app) may inspect a token, so this uses the app token.
    const inspected = await tokenRequest(runtime, "v1.0/debug_token", {
      access_token: `TH|${runtime.config.clientId}|${runtime.config.clientSecret!}`,
      input_token: credential.accessToken,
    }).catch(() => undefined);
    const data = inspected?.body.data as { is_valid?: unknown; scopes?: unknown } | undefined;
    if (
      data?.is_valid !== true ||
      !Array.isArray(data.scopes) ||
      !data.scopes.every((scope): scope is string => typeof scope === "string")
    )
      throw new Error("OAuth could not verify the granted Threads permissions.");
    const { value } = await runtime.http.request(
      `${GRAPH}/v1.0/me?fields=id,username`,
      credential.accessToken,
    );
    // `user_id` arrives as a JSON number that may have lost its last digits.
    if (
      typeof value.id !== "string" ||
      (token.user_id !== undefined &&
        String(token.user_id) !== value.id &&
        Number(token.user_id) !== Number(value.id))
    )
      throw new Error("OAuth returned a different Threads identity.");
    return {
      scopes: data.scopes,
      candidates: [{ id: value.id, name: String(value.username ?? ""), credential }],
    };
  },
};
