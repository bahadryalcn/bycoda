import { parseScopeParameter, type OAuthScope } from "./scopes";

export const MAX_REDIRECT_URIS = 5;
const MAX_URI_LENGTH = 2048;
const MAX_NAME_LENGTH = 100;
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "[::1]", "localhost"]);

/**
 * A redirect URI a public client may register: https anywhere, or http on a loopback host
 * with any port. No fragment, no userinfo and no custom schemes.
 */
export function validRedirectUri(value: unknown): value is string {
  if (typeof value !== "string" || !value || value.length > MAX_URI_LENGTH) return false;
  // `new URL` drops an empty fragment marker, so test the raw text too.
  if (value.includes("#")) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.username || url.password || url.hash) return false;
  if (url.protocol === "https:") return !!url.hostname;
  return url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname);
}

/**
 * Whether a requested redirect is a registered one. A loopback http redirect matches on any
 * port (RFC 8252 §7.3: a native client picks a free port when it starts); everything else
 * must match exactly.
 */
export function redirectUriMatches(registered: string, requested: string): boolean {
  if (registered === requested) return validRedirectUri(requested);
  if (!validRedirectUri(registered) || !validRedirectUri(requested)) return false;
  const a = new URL(registered);
  const b = new URL(requested);
  if (a.protocol !== "http:" || !LOOPBACK_HOSTS.has(a.hostname)) return false;
  a.port = "";
  b.port = "";
  return a.href === b.href;
}

/** Client display text is untrusted: control characters become spaces and length is capped. */
export function clientDisplayName(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  // eslint-disable-next-line no-control-regex -- strips control and direction characters from client-supplied text
  const clean = value.replace(/[\u0000-\u001f\u007f-\u009f‎‏‪-‮⁦-⁩]/g, " ");
  const trimmed = clean.replace(/\s+/g, " ").trim();
  return trimmed ? [...trimmed].slice(0, MAX_NAME_LENGTH).join("") : undefined;
}

export type ClientRegistration = {
  redirectUris: string[];
  name: string | undefined;
  scopes: OAuthScope[] | undefined;
};

type RegistrationError = {
  error: "invalid_redirect_uri" | "invalid_client_metadata";
  description: string;
};

/** RFC 7591 metadata for a public client; unknown fields are ignored and never stored. */
export function parseClientRegistration(
  body: unknown,
): { value: ClientRegistration } | RegistrationError {
  if (!body || typeof body !== "object" || Array.isArray(body))
    return { error: "invalid_client_metadata", description: "A JSON object is required." };
  const input = body as Record<string, unknown>;
  const uris = input.redirect_uris;
  if (
    !Array.isArray(uris) ||
    uris.length === 0 ||
    uris.length > MAX_REDIRECT_URIS ||
    new Set(uris).size !== uris.length ||
    !uris.every(validRedirectUri)
  )
    return {
      error: "invalid_redirect_uri",
      description: `Register 1 to ${MAX_REDIRECT_URIS} distinct https or loopback http redirect URIs without fragments or credentials.`,
    };
  const method = input.token_endpoint_auth_method;
  if (method !== undefined && method !== "none")
    return { error: "invalid_client_metadata", description: "Only public clients are supported." };
  const grants = input.grant_types;
  if (
    grants !== undefined &&
    (!Array.isArray(grants) ||
      !grants.includes("authorization_code") ||
      !grants.every((grant) => grant === "authorization_code" || grant === "refresh_token"))
  )
    return {
      error: "invalid_client_metadata",
      description: "Supported grant types are authorization_code and refresh_token.",
    };
  const responses = input.response_types;
  if (
    responses !== undefined &&
    (!Array.isArray(responses) || !responses.length || !responses.every((type) => type === "code"))
  )
    return {
      error: "invalid_client_metadata",
      description: "Only the code response type is supported.",
    };
  if (input.client_name !== undefined && typeof input.client_name !== "string")
    return { error: "invalid_client_metadata", description: "client_name must be text." };
  let scopes: OAuthScope[] | undefined;
  if (input.scope !== undefined) {
    scopes = typeof input.scope === "string" ? parseScopeParameter(input.scope) : undefined;
    if (!scopes) return { error: "invalid_client_metadata", description: "Unknown scope." };
  }
  return {
    value: { redirectUris: uris as string[], name: clientDisplayName(input.client_name), scopes },
  };
}
