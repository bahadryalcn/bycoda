import { t } from "../../../shared/i18n";

/** Scope names of the Host's OAuth server for external MCP clients. */
export type OAuthScope =
  | "conversation:read"
  | "conversation:write"
  | "runtime-logs:read"
  | "social:read"
  | "social:write"
  | "hub:read";

/** A connection request waiting for the owner. `clientName` is untrusted client text. */
export type OAuthConsent = {
  id: string;
  clientName?: string;
  redirectHost: string;
  resource: string;
  scopes: OAuthScope[];
  createdAt: number;
  expiresAt: number;
  attemptsLeft: number;
};

export type OAuthDecision =
  | { status: "approved" | "denied" | "locked" | "closed" }
  | { status: "mismatch"; attemptsLeft: number };

/** An authorized OAuth client as `mcp.tokens.list` reports it; revoked through `mcp.tokens.revoke`. */
export type OAuthClientGrant = {
  id: string;
  clientName?: string;
  redirectHost: string;
  projectId: string;
  scopes: Partial<Record<string, ("read" | "write")[]>>;
  resource: string;
  createdAt: number;
  expiresAt: number;
  revokedAt?: number;
};

/** `mcp.remote.status` and `mcp.remote.set`: the owner's opt-in and the public MCP addresses. */
export type RemoteMcpStatus = { enabled: boolean; urls: string[] };

/** A Host answer as a status, or undefined when it is not one; only https addresses are shown. */
export function readRemoteMcpStatus(value: unknown): RemoteMcpStatus | undefined {
  if (!value || typeof value !== "object") return undefined;
  const { enabled, urls } = value as Record<string, unknown>;
  if (typeof enabled !== "boolean" || !Array.isArray(urls)) return undefined;
  return {
    enabled,
    urls: urls.filter(
      (url): url is string => typeof url === "string" && url.startsWith("https://"),
    ),
  };
}

// Wire ids stay in the RPC payload; only display text is translated. An id this build does
// not know (a future or removed group) is shown as stored.
export function mcpGroupLabel(group: string) {
  if (group === "conversation") return t("Conversation");
  if (group === "runtime-logs") return t("Runtime logs");
  if (group === "social") return t("Social media");
  if (group === "hub") return t("MCP servers");
  return group;
}

export function mcpModeLabel(mode: string) {
  return mode === "read" ? t("Read") : t("Write");
}

export function oauthScopeLabel(scope: OAuthScope) {
  const [group, mode] = scope.split(":") as [string, string];
  return `${mcpGroupLabel(group)}: ${mcpModeLabel(mode)}`;
}
