import { MCP_GROUPS, type McpGrant, type McpGroup } from "../mcp-tokens";

/** OAuth scope names; each maps to one tool group and mode of the existing grant shape. */
export const OAUTH_SCOPES = [
  "conversation:read",
  "conversation:write",
  "runtime-logs:read",
  "social:read",
  "social:write",
  "hub:read",
] as const;
export type OAuthScope = (typeof OAUTH_SCOPES)[number];

/** The Hub scope travels through the conversation group's gateway tools. */
const ROUTE_GROUP: Record<McpGroup | "hub", McpGroup> = {
  conversation: "conversation",
  "runtime-logs": "runtime-logs",
  social: "social",
  hub: "conversation",
};

function split(scope: OAuthScope) {
  const [group, mode] = scope.split(":") as [McpGroup | "hub", "read" | "write"];
  return { group, mode };
}

export function isOAuthScope(value: unknown): value is OAuthScope {
  return (OAUTH_SCOPES as readonly unknown[]).includes(value);
}

/** The grant scopes the existing validator and catalog filters understand. */
export function grantScopesOf(scopes: readonly OAuthScope[]): McpGrant["scopes"] {
  const result: McpGrant["scopes"] = {};
  for (const scope of OAUTH_SCOPES) {
    if (!scopes.includes(scope)) continue;
    const { group, mode } = split(scope);
    (result[group] ??= []).push(mode);
  }
  return result;
}

export function oauthScopesOf(scopes: McpGrant["scopes"]): OAuthScope[] {
  return OAUTH_SCOPES.filter((scope) => {
    const { group, mode } = split(scope);
    return scopes[group]?.includes(mode) === true;
  });
}

/**
 * A space-separated scope parameter. `offline_access` is accepted and ignored: refresh tokens
 * are always issued. Undefined for an unknown or repeated value.
 */
export function parseScopeParameter(value: string): OAuthScope[] | undefined {
  const names = value.split(" ").filter((name) => name && name !== "offline_access");
  if (new Set(names).size !== names.length || !names.every(isOAuthScope)) return undefined;
  return OAUTH_SCOPES.filter((scope) => names.includes(scope));
}

/** `/mcp`, `/mcp/bywire` or `/mcp/<group>`: the paths a token may be bound to. */
export function resourcePath(path: string): string | undefined {
  if (path === "/mcp" || path === "/mcp/bywire") return path;
  const group = path.startsWith("/mcp/") ? path.slice(5) : "";
  return (MCP_GROUPS as readonly string[]).includes(group) ? path : undefined;
}

/**
 * The route path of a stored resource that belongs to `realm`, else undefined. Resources are
 * stored as `realm + path`: the loopback realm is empty (path only, so a restart on another
 * port keeps local tokens valid), a remote realm is the configured public origin. A token,
 * code or refresh token of one realm is therefore unknown in the other.
 */
export function resourceIn(realm: string, stored: string): string | undefined {
  return stored.startsWith(`${realm}/`) ? resourcePath(stored.slice(realm.length)) : undefined;
}

/** Scopes a token for this resource can use; `/mcp` reaches every group, `/mcp/bywire` is read-only Hub. */
export function scopesForResource(path: string): OAuthScope[] {
  if (path === "/mcp") return [...OAUTH_SCOPES];
  if (path === "/mcp/bywire") return ["hub:read"];
  const group = path.slice(5);
  return OAUTH_SCOPES.filter((scope) => ROUTE_GROUP[split(scope).group] === group);
}

/** RFC 9728 metadata address for an MCP route; group routes keep their own resource. */
export function protectedResourceMetadataUrl(issuer: string, pathname: string): string {
  return `${issuer}/.well-known/oauth-protected-resource${resourcePath(pathname) ?? "/mcp"}`;
}
