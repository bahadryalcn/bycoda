import type { IncomingMessage, ServerResponse } from "node:http";
import type { HostStore } from "../../store";
import { readMcpBody } from "../http/request-gate";
import { MAX_CLIENTS, OAuthClients } from "./clients";
import { OAuthConsents } from "./consents";
import { authorizeErrorPage, consentPage, pageHeaders, pageNonce } from "./page";
import { parseClientRegistration, redirectUriMatches } from "./registration";
import {
  OAUTH_SCOPES,
  parseScopeParameter,
  resourcePath,
  scopesForResource,
  type OAuthScope,
} from "./scopes";
import { createOAuthTables, KeyedRateWindows, RateWindow } from "./store";
import { OAuthTokens, type TokenError, type TokenResponse } from "./tokens";

const RESOURCE_METADATA = "/.well-known/oauth-protected-resource";
const SERVER_METADATA = "/.well-known/oauth-authorization-server";
const MAX_REGISTRATION_BYTES = 4096;
const MAX_FORM_BYTES = 8192;
const MAX_POLL_BYTES = 1024;
const VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;
const CHALLENGE = /^[A-Za-z0-9_-]{43}$/;

/** The authorization server's routes; nothing else under these prefixes is served. */
export const isOAuthRoute = (url: string | undefined) =>
  /^\/(?:\.well-known\/oauth-(?:protected-resource|authorization-server)(?:[/?]|$)|oauth\/)/.test(
    url ?? "",
  );

type Form = Map<string, string>;

/** URL-encoded form or query parameters; `undefined` when any name repeats. */
function singleParams(params: URLSearchParams): Form | undefined {
  const form: Form = new Map();
  for (const [key, value] of params) {
    if (form.has(key)) return undefined;
    form.set(key, value);
  }
  return form;
}

function withParams(uri: string, params: Record<string, string>): string {
  const url = new URL(uri);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return url.href;
}

/**
 * Where a request reached the authorization server: the loopback issuer of this computer, or
 * the owner-configured public origin of a remote request. Never derived from `Host` or
 * `X-Forwarded-*`.
 */
export type OAuthRealm = { issuer: string; remote: boolean };

/** Stored resources carry the realm (see `resourceIn`): empty locally, the origin remotely. */
const realmKey = (realm: OAuthRealm) => (realm.remote ? realm.issuer : "");

/** A `resource` parameter naming this realm's MCP route, with its stored form. */
function resourceOf(realm: OAuthRealm, value: string) {
  const path = value.startsWith(realm.issuer)
    ? resourcePath(value.slice(realm.issuer.length))
    : undefined;
  return path ? { path, stored: `${realmKey(realm)}${path}` } : undefined;
}

/**
 * Per-minute windows; remote clients have their own, so they cannot starve local ones. The
 * token endpoint counts each registered client on its own and the failures of unknown clients
 * together, so junk requests never spend a real client's exchanges. Consent creation has its
 * windows in `OAuthConsents`.
 */
function rateWindows(remote: boolean) {
  return {
    registrations: new RateWindow(remote ? 10 : 20),
    clientTokens: new KeyedRateWindows(remote ? 30 : 60, 2 * MAX_CLIENTS),
    unknownTokens: new RateWindow(remote ? 30 : 60),
  };
}

/**
 * OAuth 2.1 authorization server for external MCP clients (metadata, dynamic registration,
 * authorization code with PKCE, refresh rotation, revocation). The realm is an input: a
 * request is served only when the caller's ingress has one, otherwise it answers 404.
 *
 * Redirect URIs stay https or loopback http in both realms: a native client on another
 * computer receives its code on its own loopback (RFC 8252), where the browser that showed
 * the consent page runs; PKCE and the owner's match-code consent protect the code.
 */
export class McpOAuthServer {
  readonly ready: Promise<void>;
  readonly clients: OAuthClients;
  readonly consents: OAuthConsents;
  readonly tokens: OAuthTokens;
  private readonly windows = { local: rateWindows(false), remote: rateWindows(true) };

  constructor(
    store: HostStore,
    private readonly now: () => number = Date.now,
    notifyConsent?: (consentId: string) => void,
  ) {
    this.ready = createOAuthTables(store);
    // Every method awaits `ready`; this branch only keeps a failed setup from going unhandled.
    this.ready.catch(() => undefined);
    this.clients = new OAuthClients(store, this.ready, now);
    this.consents = new OAuthConsents(store, this.ready, now, (id) => notifyConsent?.(id));
    this.tokens = new OAuthTokens(store, this.ready, now, this.clients);
  }

  async handle(
    request: IncomingMessage,
    response: ServerResponse,
    realm: OAuthRealm | undefined,
  ): Promise<void> {
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("Referrer-Policy", "no-referrer");
    const json = (status: number, body: unknown, headers: Record<string, string> = {}) => {
      response
        .writeHead(status, { "Content-Type": "application/json", ...headers })
        .end(JSON.stringify(body));
      request.resume();
    };
    if (!realm) return json(404, { error: "not_found" });
    const { issuer } = realm;
    let url: URL;
    try {
      url = new URL(request.url!, issuer);
    } catch {
      return json(400, { error: "invalid_request" });
    }
    const path = url.pathname;
    // Public clients may run in a browser: metadata, registration and token answer any origin,
    // never with credentials or a reflected origin.
    if (path.startsWith("/.well-known/") || path === "/oauth/register" || path === "/oauth/token") {
      response.setHeader("Access-Control-Allow-Origin", "*");
      response.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
      response.setHeader("Access-Control-Allow-Headers", "Content-Type, MCP-Protocol-Version");
      response.setHeader("Access-Control-Max-Age", "600");
      if (request.method === "OPTIONS") {
        response.writeHead(204).end();
        request.resume();
        return;
      }
    }
    try {
      const method = request.method;
      if (method === "GET" && path === SERVER_METADATA)
        return json(200, this.serverMetadata(issuer));
      if (
        method === "GET" &&
        (path === RESOURCE_METADATA || path.startsWith(`${RESOURCE_METADATA}/`))
      ) {
        const resource = resourcePath(path.slice(RESOURCE_METADATA.length) || "/mcp");
        if (!resource) return json(404, { error: "not_found" });
        return json(200, {
          resource: `${issuer}${resource}`,
          authorization_servers: [issuer],
          scopes_supported: scopesForResource(resource),
          bearer_methods_supported: ["header"],
          resource_name: "bycoda",
        });
      }
      if (method === "POST" && path === "/oauth/register")
        return await this.register(request, json, realm);
      if (method === "GET" && path === "/oauth/authorize")
        return await this.authorize(request, response, url, realm);
      if (method === "POST" && path === "/oauth/consent")
        return await this.poll(request, json, issuer);
      if (method === "POST" && path === "/oauth/token")
        return await this.token(request, json, realm);
      if (method === "POST" && path === "/oauth/revoke") {
        const form = await this.readForm(request);
        const token = form?.get("token");
        if (token) await this.tokens.revoke(token, form?.get("client_id"));
        // RFC 7009: unknown, foreign and malformed tokens all answer 200.
        response.writeHead(200).end();
        request.resume();
        return;
      }
      return json(404, { error: "not_found" });
    } catch {
      if (!response.headersSent) json(500, { error: "server_error" });
      else response.destroy();
    }
  }

  private serverMetadata(issuer: string) {
    return {
      issuer,
      authorization_endpoint: `${issuer}/oauth/authorize`,
      token_endpoint: `${issuer}/oauth/token`,
      registration_endpoint: `${issuer}/oauth/register`,
      revocation_endpoint: `${issuer}/oauth/revoke`,
      scopes_supported: [...OAUTH_SCOPES],
      response_types_supported: ["code"],
      response_modes_supported: ["query"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      token_endpoint_auth_methods_supported: ["none"],
      revocation_endpoint_auth_methods_supported: ["none"],
      code_challenge_methods_supported: ["S256"],
      authorization_response_iss_parameter_supported: true,
    };
  }

  private async readBody(request: IncomingMessage, maxBytes: number, type: string) {
    if (!request.headers["content-type"]?.toLowerCase().startsWith(type)) return undefined;
    if (Number(request.headers["content-length"] ?? 0) > maxBytes) return undefined;
    return (await readMcpBody(request, maxBytes))?.toString("utf8");
  }

  private async readForm(request: IncomingMessage): Promise<Form | undefined> {
    const body = await this.readBody(request, MAX_FORM_BYTES, "application/x-www-form-urlencoded");
    return body === undefined ? undefined : singleParams(new URLSearchParams(body));
  }

  private async register(
    request: IncomingMessage,
    json: (status: number, body: unknown, headers?: Record<string, string>) => void,
    realm: OAuthRealm,
  ) {
    if (!this.windows[realm.remote ? "remote" : "local"].registrations.admit(this.now()))
      return json(429, { error: "temporarily_unavailable" }, { "Retry-After": "60" });
    const body = await this.readBody(request, MAX_REGISTRATION_BYTES, "application/json");
    let parsed: unknown;
    try {
      parsed = body === undefined ? undefined : JSON.parse(body);
    } catch {
      parsed = undefined;
    }
    const registration = parseClientRegistration(parsed);
    if ("error" in registration)
      return json(400, {
        error: registration.error,
        error_description:
          body === undefined
            ? `JSON client metadata up to ${MAX_REGISTRATION_BYTES} bytes is required.`
            : registration.description,
      });
    const client = await this.clients.register(registration.value, realm.remote);
    if (!client) return json(429, { error: "temporarily_unavailable" }, { "Retry-After": "60" });
    return json(201, {
      client_id: client.id,
      client_id_issued_at: Math.floor(client.createdAt / 1000),
      redirect_uris: client.redirectUris,
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      ...(client.name ? { client_name: client.name } : {}),
      ...(client.scopes ? { scope: client.scopes.join(" ") } : {}),
    });
  }

  /**
   * Errors render a page until the redirect is proven: a registered redirect of a client that
   * already completed an approved authorization. Anyone may register any https address, so a
   * fresh client's errors never send the browser there; later ones go back to the client.
   */
  private async authorize(
    request: IncomingMessage,
    response: ServerResponse,
    url: URL,
    realm: OAuthRealm,
  ) {
    const { issuer } = realm;
    request.resume();
    const nonce = pageNonce();
    const language = request.headers["accept-language"];
    const page = (status: number, html: string) => {
      response.writeHead(status, pageHeaders(nonce)).end(html);
    };
    const params = singleParams(url.searchParams);
    const clientId = params?.get("client_id");
    const client = clientId ? await this.clients.get(clientId) : undefined;
    const requested = params?.get("redirect_uri");
    const redirectUri =
      requested ?? (client?.redirectUris.length === 1 ? client.redirectUris[0] : undefined);
    if (
      !params ||
      !client ||
      !redirectUri ||
      !client.redirectUris.some((registered) => redirectUriMatches(registered, redirectUri))
    )
      return page(400, authorizeErrorPage("invalid", language, nonce));
    const state = params.get("state");
    const fail = (error: string, description: string) => {
      if (client.usedAt === undefined)
        return page(
          error === "temporarily_unavailable" ? 429 : 400,
          authorizeErrorPage(
            error === "temporarily_unavailable" ? "busy" : "invalid",
            language,
            nonce,
          ),
        );
      response
        .writeHead(302, {
          Location: withParams(redirectUri, {
            error,
            error_description: description,
            ...(state && state.length <= 512 ? { state } : {}),
            iss: issuer,
          }),
        })
        .end();
    };
    if (params.get("response_type") !== "code")
      return fail("unsupported_response_type", "Only the code response type is supported.");
    if (!state || state.length > 512)
      return fail("invalid_request", "A state of up to 512 characters is required.");
    const challenge = params.get("code_challenge");
    if (params.get("code_challenge_method") !== "S256" || !challenge || !CHALLENGE.test(challenge))
      return fail("invalid_request", "PKCE with S256 is required.");
    const resourceValue = params.get("resource");
    const resource = resourceValue === undefined ? undefined : resourceOf(realm, resourceValue);
    if (!resource) return fail("invalid_target", "The resource must be this Host's MCP address.");
    const allowed = scopesForResource(resource.path);
    const scopeValue = params.get("scope");
    let scopes: OAuthScope[] | undefined;
    if (scopeValue !== undefined) {
      scopes = parseScopeParameter(scopeValue);
      if (!scopes || !scopes.every((scope) => allowed.includes(scope))) scopes = undefined;
    } else {
      scopes = (client.scopes ?? allowed).filter((scope) => allowed.includes(scope));
    }
    if (!scopes?.length) return fail("invalid_scope", "Requested scopes are not available here.");
    const consent = await this.consents.create({
      client,
      redirectUri,
      state,
      challenge,
      resource: resource.stored,
      scopes,
    });
    if (!consent)
      return fail("temporarily_unavailable", "Too many connection requests are waiting.");
    return page(
      200,
      consentPage({
        consentId: consent.id,
        browserNonce: consent.nonce,
        code: consent.code,
        clientName: client.name,
        redirectHost: new URL(redirectUri).host,
        scopes,
        acceptLanguage: language,
        nonce,
      }),
    );
  }

  /** The consent page's own status read: same origin, bound to the page nonce. */
  private async poll(
    request: IncomingMessage,
    json: (status: number, body: unknown) => void,
    issuer: string,
  ) {
    if (request.headers.origin !== issuer) return json(403, { error: "forbidden" });
    const body = await this.readBody(request, MAX_POLL_BYTES, "application/json");
    let input: { id?: unknown; nonce?: unknown } | undefined;
    try {
      input = body === undefined ? undefined : JSON.parse(body);
    } catch {
      input = undefined;
    }
    if (typeof input?.id !== "string" || typeof input.nonce !== "string")
      return json(400, { error: "invalid_request" });
    const result = await this.consents.poll(input.id, input.nonce);
    if (!result) return json(404, { error: "not_found" });
    if (result.status === "pending" || result.status === "closed") return json(200, result);
    if (result.status === "denied")
      return json(200, {
        status: "denied",
        redirect: withParams(result.redirectUri, {
          error: "access_denied",
          state: result.state,
          iss: issuer,
        }),
      });
    const client = await this.clients.get(result.clientId);
    if (!client) return json(200, { status: "closed" });
    const code = await this.tokens.issueCode(
      {
        clientId: client.id,
        clientName: client.name,
        redirectUri: result.redirectUri,
        challenge: result.challenge,
        resource: result.resource,
      },
      result.decision,
    );
    return json(200, {
      status: "approved",
      redirect: withParams(result.redirectUri, { code, state: result.state, iss: issuer }),
    });
  }

  private async token(
    request: IncomingMessage,
    json: (status: number, body: unknown, headers?: Record<string, string>) => void,
    realm: OAuthRealm,
  ) {
    const windows = this.windows[realm.remote ? "remote" : "local"];
    const busy = () => json(429, { error: "temporarily_unavailable" }, { "Retry-After": "60" });
    const form = await this.readForm(request);
    const error = (status: number, code: string, description: string) =>
      json(status, { error: code, error_description: description }, { Pragma: "no-cache" });
    const clientId = form?.get("client_id");
    const client = clientId ? await this.clients.get(clientId) : undefined;
    if (!form || !client) {
      // Only failures without a registered client spend this window.
      if (!windows.unknownTokens.admit(this.now())) return busy();
      return form
        ? error(401, "invalid_client", "Unknown client.")
        : error(400, "invalid_request", "A form body without repeated parameters is required.");
    }
    if (!windows.clientTokens.admit(client.id, this.now())) return busy();
    const resourceValue = form.get("resource");
    const resource =
      resourceValue === undefined ? undefined : resourceOf(realm, resourceValue)?.stored;
    if (resourceValue !== undefined && !resource)
      return error(400, "invalid_target", "The resource must be this Host's MCP address.");
    const realmPrefix = realmKey(realm);
    const answer = (result: TokenResponse | TokenError) =>
      "error" in result
        ? error(400, result.error, result.error_description)
        : json(200, result, { Pragma: "no-cache" });
    const grantType = form.get("grant_type");
    if (grantType === "authorization_code") {
      const code = form.get("code");
      const redirectUri = form.get("redirect_uri");
      const verifier = form.get("code_verifier");
      if (!code || !redirectUri || !verifier || !VERIFIER.test(verifier))
        return error(
          400,
          "invalid_request",
          "code, redirect_uri and a PKCE code_verifier are required.",
        );
      return answer(
        await this.tokens.exchangeCode({
          code,
          clientId: client.id,
          redirectUri,
          verifier,
          resource,
          realm: realmPrefix,
        }),
      );
    }
    if (grantType === "refresh_token") {
      const refreshToken = form.get("refresh_token");
      if (!refreshToken) return error(400, "invalid_request", "refresh_token is required.");
      const scopeValue = form.get("scope");
      const scopes = scopeValue === undefined ? undefined : parseScopeParameter(scopeValue);
      if (scopeValue !== undefined && !scopes?.length)
        return error(400, "invalid_scope", "Unknown scope.");
      return answer(
        await this.tokens.refresh({
          refreshToken,
          clientId: client.id,
          scopes,
          resource,
          realm: realmPrefix,
        }),
      );
    }
    return error(400, "unsupported_grant_type", "Use authorization_code or refresh_token.");
  }
}
