import { createPublicKey, verify } from "node:crypto";
import { z } from "zod";
import { socialOAuthConfigs } from "../../social/social-oauth";
import { youtubeOAuth } from "../../social/oauth/youtube";
import type { PersonalAccountsRequest } from "../../../src/shared/model/host-contracts/personal-accounts";

export type Start = Extract<PersonalAccountsRequest, { op: "oauth.start" }>;
export type Provider = Start["provider"];
export type OAuthPorts = { env?: NodeJS.ProcessEnv; fetcher?: typeof fetch; now?: () => number };
export class GrantError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}
const tenant = "https://login.microsoftonline.com/common";
export const deviceUrl = tenant + "/oauth2/v2.0/devicecode";
export type Client = {
  id: string;
  secret?: string;
  redirect?: string;
  authorize?: string;
  token: string;
};
export function clients(env: NodeJS.ProcessEnv): Partial<Record<Provider, Client>> {
  const result: Partial<Record<Provider, Client>> = {};
  const id = (env.BYCODA_MICROSOFT_CLIENT_ID ?? env.BYCODA_SOCIAL_MICROSOFT_CLIENT_ID)?.trim();
  if (id) result.microsoft = { id, token: tenant + "/oauth2/v2.0/token" };
  try {
    const g = socialOAuthConfigs(env).youtube;
    if (g?.clientSecret) {
      const url = new URL(g.redirectUri);
      if (
        url.protocol === "http:" &&
        ["127.0.0.1", "localhost"].includes(url.hostname) &&
        url.href === g.redirectUri &&
        url.pathname === "/social/oauth/youtube/callback"
      )
        result.google = {
          id: g.clientId,
          secret: g.clientSecret,
          redirect: g.redirectUri,
          authorize: youtubeOAuth.authorizeUrl(g),
          token: youtubeOAuth.tokenUrl(g),
        };
    }
  } catch {
    /* Invalid Social callback configuration disables personal Google sign-in. */
  }
  return result;
}
export type Service = Start["services"][number];
/** Microsoft issues one token per resource: Outlook for IMAP and SMTP, Graph for the calendar. */
const microsoftScopes: Record<Service, string[]> = {
  mail: [
    "https://outlook.office.com/IMAP.AccessAsUser.All",
    "https://outlook.office.com/SMTP.Send",
  ],
  calendar: ["https://graph.microsoft.com/Calendars.ReadWrite"],
};
/** The scope of a refresh request, which also chooses the resource its token is for. */
export const refreshScope = (service: Service) =>
  ["openid", "offline_access", ...microsoftScopes[service]].join(" ");
export const ordered = (services: readonly Service[]) =>
  (["mail", "calendar"] as const).filter((service) => services.includes(service));
export function scopes(provider: Provider, services: readonly Service[]) {
  if (provider === "microsoft")
    return [
      "openid",
      "email",
      "profile",
      "offline_access",
      ...ordered(services).flatMap((service) => microsoftScopes[service]),
    ];
  return [
    "openid",
    "email",
    ...new Set(
      services.map((service) =>
        service === "mail"
          ? "https://mail.google.com/"
          : "https://www.googleapis.com/auth/calendar",
      ),
    ),
  ];
}
const microsoftResource = /^https:\/\/(?:outlook\.office(?:365)?|graph\.microsoft)\.com\//i;
const safeToken = z
  .string()
  .min(1)
  .max(32768)
  .regex(/^[^\r\n\0]+$/);
const service = z.enum(["mail", "calendar"]);
/**
 * Each service keeps its own refresh token and failure, so losing one never disconnects the other.
 * A Google sign-in stores the same token for both.
 */
export const storedGrant = z.strictObject({
  provider: z.enum(["google", "microsoft"]),
  clientId: z.string().min(1),
  address: z.email().max(254),
  /** The provider's ID of the person, which an address change does not affect. */
  subject: z.string().min(1).max(512),
  services: z.array(service).min(1).max(2),
  timeZone: z.string(),
  refresh: z.partialRecord(service, safeToken),
  failures: z
    .partialRecord(
      service,
      z.enum(["sign_in_expired", "consent_missing", "admin_consent_required"]),
    )
    .default({}),
});
export type Grant = z.infer<typeof storedGrant>;
const tokens = z.object({
  access_token: safeToken,
  refresh_token: safeToken.optional(),
  expires_in: z.number().positive(),
  scope: z.string().optional(),
  id_token: safeToken.optional(),
});
export type Tokens = z.infer<typeof tokens>;
export function refused(error: string, description = "") {
  // Its text also names the administrator, but the owner can give this consent alone.
  if (/AADSTS65001/.test(description)) return "consent_missing";
  if (/AADSTS(90094|90093)|admin.*consent/i.test(description) || error === "admin_policy_enforced")
    return "admin_consent_required";
  if (error === "invalid_grant" || error === "expired_token" || error === "invalid_request_code")
    return "sign_in_expired";
  if (["authorization_pending", "slow_down"].includes(error)) return error;
  if (
    ["access_denied", "authorization_declined", "invalid_scope", "consent_required"].includes(error)
  )
    return "consent_missing";
  return "unavailable";
}

async function json(fetcher: typeof fetch, url: string, signal: AbortSignal, init: RequestInit) {
  const response = await fetcher(url, {
    ...init,
    redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
  });
  const reader = response.body?.getReader();
  if (!reader) throw new GrantError("unavailable");
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if ((total += value.byteLength) > 256 * 1024) {
      await reader.cancel();
      throw new GrantError("unavailable");
    }
    chunks.push(value);
  }
  const data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (!response.ok || data.error) throw new GrantError(refused(data.error, data.error_description));
  return data as unknown;
}
export function post(
  fetcher: typeof fetch,
  url: string,
  signal: AbortSignal,
  values: Record<string, string>,
) {
  return json(fetcher, url, signal, { method: "POST", body: new URLSearchParams(values) });
}
export async function redeem(
  fetcher: typeof fetch,
  client: Client,
  op: Pick<Grant, "provider" | "services">,
  values: Record<string, string>,
  signal: AbortSignal,
) {
  const grant = tokens.parse(
    await post(fetcher, client.token, signal, {
      client_id: client.id,
      ...(client.secret ? { client_secret: client.secret } : {}),
      ...values,
    }),
  );
  if (!grant.scope && values.grant_type !== "refresh_token")
    throw new GrantError("consent_missing");
  if (grant.scope) {
    const issued = new Set(
      grant.scope.split(/\s+/).map((s) => s.replace(microsoftResource, "").toLowerCase()),
    );
    const required = scopes(op.provider, op.services).filter((s) => s.startsWith("https:"));
    for (const scope of required) {
      const name = scope.replace(microsoftResource, "").toLowerCase();
      if (!issued.has(name)) throw new GrantError("consent_missing");
    }
  }
  return grant;
}

/** The address of the account, and an ID that stays the same between sign-ins. */
export async function identity(
  fetcher: typeof fetch,
  provider: Provider,
  client: Client,
  grant: Tokens,
  signal: AbortSignal,
  now: number,
): Promise<{ address: string; subject: string }> {
  if (provider === "google") {
    const user = await json(fetcher, "https://openidconnect.googleapis.com/v1/userinfo", signal, {
      headers: { Authorization: "Bearer " + grant.access_token },
    });
    const known = z
      .object({ sub: z.string().min(1), email: z.email(), email_verified: z.literal(true) })
      .parse(user);
    return { address: known.email, subject: known.sub };
  }
  // Device-code responses return the ID token directly from Microsoft's token endpoint.
  // Only use the verified identity as the mailbox login, never as Host authority.
  const pieces = grant.id_token?.split(".");
  if (!pieces || pieces.length !== 3) throw new GrantError("consent_missing");
  const [header, payload, signature] = pieces;
  const meta = z
    .object({ alg: z.literal("RS256"), kid: z.string() })
    .parse(JSON.parse(Buffer.from(header, "base64url").toString()));
  const keys = z
    .object({
      keys: z.array(
        z
          .object({
            kid: z.string(),
            kty: z.literal("RSA"),
            n: z.string(),
            e: z.string(),
            issuer: z.string().optional(),
          })
          .passthrough(),
      ),
    })
    .parse(await json(fetcher, tenant + "/discovery/v2.0/keys", signal, {}));
  const key = keys.keys.find((k) => k.kid === meta.kid);
  if (
    !key ||
    !verify(
      "RSA-SHA256",
      Buffer.from(header + "." + payload),
      createPublicKey({ format: "jwk", key: { kty: "RSA", e: key.e, n: key.n } }),
      Buffer.from(signature, "base64url"),
    )
  )
    throw new GrantError("sign_in_expired");
  const claims = z
    .object({
      aud: z.literal(client.id),
      iss: z.string(),
      sub: z.string().min(1),
      tid: z.guid(),
      exp: z.number(),
      nbf: z.number(),
      email: z.string().optional(),
      preferred_username: z.string().optional(),
    })
    .parse(JSON.parse(Buffer.from(payload, "base64url").toString()));
  if (
    claims.exp * 1000 <= now ||
    claims.nbf * 1000 > now + 60000 ||
    claims.iss !== "https://login.microsoftonline.com/" + claims.tid + "/v2.0" ||
    (key.issuer && key.issuer.replace("{tenantid}", claims.tid) !== claims.iss)
  )
    throw new GrantError("sign_in_expired");
  return {
    address: z.email().parse(claims.email ?? claims.preferred_username),
    subject: claims.tid + "/" + claims.sub,
  };
}
