import { createHash, randomBytes } from "node:crypto";
import { truncateGraphemes } from "../../../../src/shared/lib/text/truncate";
import type { AuthServer } from "./discovery";
import { oauthFetch, parseJsonObject, type OAuthFetch } from "./net";

export type OAuthClient = { clientId: string; clientSecret?: string; basicAuth?: boolean };
export type OAuthTokens = { accessToken: string; refreshToken?: string; expiresAt: number };

const CLIENT_NAME = "bycoda";
const DEFAULT_LIFETIME_S = 3600;
const MAX_LIFETIME_S = 30 * 24 * 3600;
const MAX_TOKEN_CHARS = 16 * 1024;

/** The server rejected the credential itself, as opposed to being unreachable. */
export class OAuthRejectedError extends Error {}

export const randomToken = (bytes = 32) => randomBytes(bytes).toString("base64url");
export const pkceChallenge = (verifier: string) =>
  createHash("sha256").update(verifier).digest("base64url");

const form = (values: Record<string, string | undefined>) =>
  new URLSearchParams(
    Object.entries(values).filter((entry): entry is [string, string] => entry[1] !== undefined),
  ).toString();

const str = (value: unknown, max = 2048) =>
  typeof value === "string" && value.length > 0 && value.length <= max ? value : undefined;

const MAX_PROFILE_CHARS = 120;
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function cleanDisplay(value: unknown, secrets: readonly string[]): string | undefined {
  if (typeof value !== "string") return undefined;
  let normalized = "";
  for (const ch of value) {
    const code = ch.charCodeAt(0);
    normalized += code < 0x20 || code === 0x7f ? " " : ch;
  }
  const trimmed = normalized.replace(/\s+/g, " ").trim();
  if (!trimmed || trimmed.length > 256) return undefined;
  if (secrets.some((secret) => secret.length >= 8 && trimmed.includes(secret))) return undefined;
  return truncateGraphemes(trimmed, MAX_PROFILE_CHARS);
}

/** Extract a human-readable, secret-free account label from an OIDC/OAuth JSON object. */
export function profileFromClaims(
  claims: Record<string, unknown>,
  secrets: readonly string[] = [],
): string | undefined {
  const user = isRecord(claims.user) ? claims.user : undefined;
  const owner = isRecord(claims.owner) ? claims.owner : undefined;
  const ownerUser = owner && isRecord(owner.user) ? owner.user : undefined;
  const team = isRecord(claims.team) ? claims.team : undefined;
  const org = isRecord(claims.organization)
    ? claims.organization
    : isRecord(claims.org)
      ? claims.org
      : undefined;
  const primary =
    cleanDisplay(claims.email, secrets) ??
    cleanDisplay(user?.email, secrets) ??
    cleanDisplay(ownerUser?.email, secrets) ??
    cleanDisplay(claims.preferred_username, secrets) ??
    cleanDisplay(claims.upn, secrets) ??
    cleanDisplay(claims.login, secrets) ??
    cleanDisplay(user?.login, secrets) ??
    cleanDisplay(claims.username, secrets) ??
    cleanDisplay(claims.name, secrets) ??
    cleanDisplay(user?.name, secrets) ??
    cleanDisplay(ownerUser?.name, secrets) ??
    cleanDisplay(claims.account_name, secrets);
  const workspace =
    cleanDisplay(claims.workspace_name, secrets) ??
    cleanDisplay(claims.workspace, secrets) ??
    cleanDisplay(claims.org_name, secrets) ??
    cleanDisplay(org?.name, secrets) ??
    cleanDisplay(team?.name, secrets);
  if (primary && workspace && primary.toLowerCase() !== workspace.toLowerCase())
    return truncateGraphemes(`${primary} (${workspace})`, MAX_PROFILE_CHARS);
  return primary ?? workspace;
}

/** Decode unverified JWT payload claims strictly for display metadata (never authorization). */
export function profileFromJwt(
  token: string | undefined,
  secrets: readonly string[] = [],
): string | undefined {
  if (!token || token.length > MAX_TOKEN_CHARS) return undefined;
  const parts = token.split(".");
  if (parts.length !== 3 || !parts[1]) return undefined;
  try {
    const decoded = Buffer.from(parts[1], "base64url").toString("utf8");
    const parsed = parseJsonObject(decoded);
    return profileFromClaims(parsed, secrets);
  } catch {
    return undefined;
  }
}

function profileFromTokenResponse(
  body: Record<string, unknown>,
  tokens: OAuthTokens,
): string | undefined {
  const secrets = [tokens.accessToken, ...(tokens.refreshToken ? [tokens.refreshToken] : [])];
  return (
    profileFromClaims(body, secrets) ??
    profileFromJwt(str(body.id_token, MAX_TOKEN_CHARS), secrets) ??
    profileFromJwt(tokens.accessToken, secrets)
  );
}

/** Best-effort OIDC userinfo lookup on the verified issuer origin; never throws or leaks secrets. */
export async function fetchUserinfoProfile(
  doFetch: OAuthFetch,
  userinfoEndpoint: string,
  accessToken: string,
): Promise<string | undefined> {
  try {
    const response = await oauthFetch(doFetch, userinfoEndpoint, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: "application/json",
      },
    });
    if (response.status !== 200) return undefined;
    return profileFromClaims(parseJsonObject(response.text), [accessToken]);
  } catch {
    return undefined;
  }
}

/** RFC 7591 dynamic client registration for one loopback redirect URI. */
export async function registerClient(
  doFetch: OAuthFetch,
  server: AuthServer,
  redirectUri: string,
): Promise<OAuthClient> {
  if (!server.registrationEndpoint)
    throw new Error("This server needs a pre-registered client, which is not supported.");
  const response = await oauthFetch(doFetch, server.registrationEndpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({
      client_name: CLIENT_NAME,
      redirect_uris: [redirectUri],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    }),
  });
  const body =
    response.status === 200 || response.status === 201 ? parseJsonObject(response.text) : {};
  const clientId = str(body.client_id);
  if (!clientId) throw new Error("Client registration was refused.");
  return { clientId, clientSecret: str(body.client_secret) };
}

export function authorizationUrl(input: {
  server: AuthServer;
  client: OAuthClient;
  redirectUri: string;
  state: string;
  challenge: string;
  resource: string;
}): string {
  const url = new URL(input.server.authorizationEndpoint);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", input.client.clientId);
  url.searchParams.set("redirect_uri", input.redirectUri);
  url.searchParams.set("state", input.state);
  url.searchParams.set("code_challenge", input.challenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("resource", input.resource);
  return url.href;
}

function readTokens(body: Record<string, unknown>, now: number, previous?: string): OAuthTokens {
  const accessToken = str(body.access_token, MAX_TOKEN_CHARS);
  if (!accessToken || String(body.token_type ?? "").toLowerCase() !== "bearer")
    throw new Error("Sign-in response was not understood.");
  const lifetime =
    typeof body.expires_in === "number" && body.expires_in > 0
      ? Math.min(body.expires_in, MAX_LIFETIME_S)
      : DEFAULT_LIFETIME_S;
  // Rotation: a new refresh token replaces the old one; absent means the old one stays valid.
  const refreshToken = str(body.refresh_token, MAX_TOKEN_CHARS) ?? previous;
  return {
    accessToken,
    ...(refreshToken ? { refreshToken } : {}),
    expiresAt: now + lifetime * 1000,
  };
}

function basicHeader(client: OAuthClient): string {
  const credentials = `${encodeURIComponent(client.clientId)}:${encodeURIComponent(client.clientSecret ?? "")}`;
  return `Basic ${Buffer.from(credentials, "utf8").toString("base64")}`;
}

async function tokenRequest(
  doFetch: OAuthFetch,
  server: AuthServer,
  client: OAuthClient,
  values: Record<string, string | undefined>,
): Promise<{ body: Record<string, unknown>; basicAuth: boolean }> {
  const send = (useBasic: boolean) =>
    oauthFetch(doFetch, server.tokenEndpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
        ...(useBasic ? { Authorization: basicHeader(client) } : {}),
      },
      body: form(
        useBasic
          ? values
          : { ...values, client_id: client.clientId, client_secret: client.clientSecret },
      ),
    });
  let useBasic = Boolean((client.basicAuth || server.basicAuthOnly) && client.clientSecret);
  let response = await send(useBasic);
  // Some OAuth servers accept client secrets only via HTTP Basic even when metadata omits it.
  if (response.status === 401 && !useBasic && client.clientSecret) {
    useBasic = true;
    response = await send(true);
  }
  if (response.status === 200) return { body: parseJsonObject(response.text), basicAuth: useBasic };
  if (response.status === 400 || response.status === 401)
    throw new OAuthRejectedError("Sign-in was rejected.");
  throw new Error("Sign-in server error.");
}

export async function exchangeCode(
  doFetch: OAuthFetch,
  input: {
    server: AuthServer;
    client: OAuthClient;
    code: string;
    verifier: string;
    redirectUri: string;
    resource: string;
    now: number;
  },
): Promise<{ tokens: OAuthTokens; basicAuth: boolean; profile?: string }> {
  const { body, basicAuth } = await tokenRequest(doFetch, input.server, input.client, {
    grant_type: "authorization_code",
    code: input.code,
    redirect_uri: input.redirectUri,
    code_verifier: input.verifier,
    resource: input.resource,
  });
  const tokens = readTokens(body, input.now);
  const profile = profileFromTokenResponse(body, tokens);
  return { tokens, basicAuth, ...(profile ? { profile } : {}) };
}

export async function refreshTokens(
  doFetch: OAuthFetch,
  input: {
    server: AuthServer;
    client: OAuthClient;
    refreshToken: string;
    resource: string;
    now: number;
  },
): Promise<{ tokens: OAuthTokens; basicAuth: boolean; profile?: string }> {
  const { body, basicAuth } = await tokenRequest(doFetch, input.server, input.client, {
    grant_type: "refresh_token",
    refresh_token: input.refreshToken,
    resource: input.resource,
  });
  const tokens = readTokens(body, input.now, input.refreshToken);
  const profile = profileFromTokenResponse(body, tokens);
  return { tokens, basicAuth, ...(profile ? { profile } : {}) };
}

/** RFC 7009, best effort: sign-out succeeds locally even when the server cannot be reached. */
export async function revokeToken(
  doFetch: OAuthFetch,
  input: { revocationEndpoint?: string; client: OAuthClient; token: string; hint: string },
): Promise<void> {
  if (!input.revocationEndpoint) return;
  const useBasic = Boolean(input.client.basicAuth && input.client.clientSecret);
  await oauthFetch(doFetch, input.revocationEndpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      ...(useBasic ? { Authorization: basicHeader(input.client) } : {}),
    },
    body: form({
      token: input.token,
      token_type_hint: input.hint,
      ...(useBasic
        ? {}
        : { client_id: input.client.clientId, client_secret: input.client.clientSecret }),
    }),
  }).catch(() => undefined);
}
