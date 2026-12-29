import { t } from "../../../shared/i18n";

export type McpServer = { name: string; status: string };

export type McpConnection = {
  provider: "claude" | "claude_desktop" | "codex" | "cursor" | "opencode";
  name: string;
  scope: "local" | "project" | "user";
  configPath: string;
  transport: string;
  enabled?: boolean;
};

export const MCP_PROVIDER_LABELS: Record<McpConnection["provider"], string> = {
  claude: "Claude Code",
  claude_desktop: "Claude Desktop",
  codex: "Codex",
  cursor: "Cursor",
  opencode: "OpenCode",
};

export function scopeLabel(scope: McpConnection["scope"]): string {
  return scopeLabelWith(scope, t);
}

export function scopeLabelWith(
  scope: McpConnection["scope"],
  t: (message: string) => string,
): string {
  return scope === "user" ? t("Global") : scope === "project" ? t("Project") : t("Local project");
}

/** Configuration does not prove authentication; these CLIs own remote OAuth. */
export function canSignInMcp(connection: McpConnection): boolean {
  return (
    connection.enabled !== false &&
    ["claude", "codex", "cursor", "opencode"].includes(connection.provider) &&
    ["http", "sse", "streamable-http", "remote"].includes(connection.transport.toLowerCase())
  );
}

/** Claude prints `✓ Connected` on most terminals and `√ Connected` on Windows consoles. */
export function isMcpConnected(status: string): boolean {
  return /^(?:[✔✓√]\s*)?connected$/i.test(status.trim());
}

/** Sign in is offered unless the provider confirmed a connection or sign-in, or needs none. */
export function needsMcpSignIn(
  server: McpConnection & { status: string; auth?: "signed_in" | "signed_out" | "none" },
): boolean {
  return (
    canSignInMcp(server) &&
    server.auth !== "signed_in" &&
    server.auth !== "none" &&
    !isMcpConnected(server.status)
  );
}

/** Claude's list output is for humans; keep only names and health text. */
export function parseClaudeMcpList(output: string): McpServer[] {
  return output.split(/\r?\n/).flatMap((line) => {
    const match = line.match(/^([A-Za-z0-9_-]+):\s+(.+)$/);
    if (!match) return [];
    const detail = match[2];
    const parts = detail.split(/ - | — /);
    const status = parts[parts.length - 1];
    return [{ name: match[1], status }];
  });
}

/** Mirrors the Host loading policy file; `direct` names stay wired into every session on demand. */
export type McpLoadingPolicy = {
  version: 1;
  revision?: number;
  mode: "onDemand" | "always";
  direct: string[];
};

/**
 * Result of `mcp.hub.loading.get/set`. `servers` are the connections the Host reaches itself:
 * they can be listed under `direct`; every other one still uses a provider's own connection.
 */
export type McpLoadingState = {
  policy: McpLoadingPolicy;
  /** The stored file is invalid: loading stays on demand and saving is refused until repaired. */
  corrupt: boolean;
  servers: string[];
  /** Secret-free hub inventory; absent on older Hosts. */
  inventory?: McpHubServer[];
  discovery?: {
    warnings: { path: string; reason: "unreadable" | "invalid" | "unsupported" }[];
    conflicts: string[];
    changed: string[];
    removed: string[];
  };
  nativeMcpMayLoad?: string[];
  managedServers?: boolean;
  connectionChecks?: boolean;
  builtInSessions?: McpBuiltInSession[];
  lastChecks?: Record<string, McpConnectionCheck>;
  /** Per-process memory limit; present with `memoryStops` only. */
  memoryLimitBytes?: number;
  /** Hub processes stopped for staying over the limit; each restarts on its next use. */
  memoryStops?: McpMemoryStop[];
};

export type McpMemoryStop = {
  name: string;
  scope: "shared" | "project" | "session";
  rssBytes: number;
  at: number;
};

export type McpBuiltInSession = {
  id: string;
  title: string;
  groups: {
    group: "conversation" | "runtime-logs" | "social";
    attached: boolean;
    verifiedAt: number | null;
  }[];
};

export type McpConnectionCheck =
  | {
      checkedAt: number;
      failed: true;
      reason?: "sign-in" | "forbidden" | "credentials" | "timeout" | "unavailable";
      credentialName?: "JIRA_API_TOKEN";
    }
  | {
      checkedAt: number;
      toolCount: number;
      tools: string[];
      /** Tools whose server does not say whether they only read. */
      undeclaredTools?: string[];
    };

export type ManagedMcpOAuth = {
  clientId: string;
  hasClientSecret?: boolean;
  issuer?: string;
  tokenEndpoint?: string;
};
export type ManagedMcpIdentity = {
  name: string;
  scope: "user" | "project";
  revision: string;
  enabled: boolean;
};
export type ManagedMcpConfig =
  | { url: string; type?: "http"; oauth?: ManagedMcpOAuth }
  | {
      command: string;
      args?: string[];
      cwd?: string;
      type?: "stdio";
    };
export type ManagedMcpImportIssueReason =
  | "templated"
  | "empty"
  | "reserved"
  | "invalid"
  | "storageFailed"
  | "insecureEndpoint"
  | "unsupportedCwd";
export type ManagedMcpImportWarning = {
  setting: "header" | "env" | "cwd";
  name?: string;
  reason: ManagedMcpImportIssueReason;
};
export type ManagedMcpImportResult = {
  name: string;
  hubName: string;
  revision: string;
  config: ManagedMcpConfig;
  kind: "http" | "stdio";
  needsSignIn: boolean;
  needsCredentials?: boolean;
  warnings?: ManagedMcpImportWarning[];
};

/** Safe user-facing summary of skipped settings after an import (setting names only, never values). */
export function formatMcpImportNotice(
  name: string,
  result: Pick<ManagedMcpImportResult, "needsCredentials" | "warnings">,
  translate: typeof t = t,
): string | undefined {
  const warnings = result.warnings ?? [];
  if (!result.needsCredentials && warnings.length === 0) return undefined;
  const names = [
    ...new Set(
      warnings.flatMap((warning) =>
        warning.name
          ? [warning.name]
          : warning.setting === "cwd"
            ? [translate("working directory")]
            : [],
      ),
    ),
  ];
  if (result.needsCredentials) {
    return names.length
      ? translate("Imported {p0}, but some credentials still need to be set ({p1}).", {
          p0: name,
          p1: names.join(", "),
        })
      : translate("Imported {p0}, but some credentials still need to be set.", { p0: name });
  }
  return names.length
    ? translate("Imported {p0}, but some settings were skipped ({p1}).", {
        p0: name,
        p1: names.join(", "),
      })
    : translate("Imported {p0}, but some settings were skipped.", { p0: name });
}
export type ManagedMcpRequest =
  | { action: "get"; name: string }
  | { action: "add"; name: string; config: unknown; oauthClientSecret?: string | null }
  | {
      action: "update";
      name: string;
      revision: string;
      config: unknown;
      oauthClientSecret?: string | null;
    }
  | { action: "import"; name: string }
  | { action: "setEnabled"; name: string; revision: string; enabled: boolean }
  /** `null` returns the connection to automatic sharing. */
  | { action: "setSharing"; name: string; revision: string; sharing: McpSharing | null }
  /** Tools the owner says only read; replaces the whole list. */
  | { action: "setReadTools"; name: string; revision: string; readTools: string[] }
  /** Replace a connection taken from a provider file with what that file declares now. */
  | { action: "reimport"; name: string; revision: string }
  | { action: "remove"; name: string; revision: string };

/** Who shares one running process of a stdio server. */
export type McpSharing = "shared" | "project" | "session";

export type McpHubServer = {
  name: string;
  kind: "stdio" | "http";
  source: string;
  sources: string[];
  aliases: { provider: string; name: string; scope?: "user" | "project" }[];
  signedIn: boolean;
  oauthClient?: ManagedMcpOAuth;
  gatewayClient?: boolean;
  projectCredentialsConfigured?: boolean;
  credentialsConfigured?: boolean;
  managed?: ManagedMcpIdentity;
  /** Taken from a provider file; `source` is set when that file changed or no longer declares it. */
  imported?: ManagedMcpIdentity & { source?: "changed" | "removed" };
  /** Stdio only: the owner's choice (`null` is automatic) and what applies now. */
  sharing?: { choice: McpSharing | null; effective: McpSharing };
  /** Tools the owner says only read. Absent when the Host does not let the owner choose. */
  readTools?: string[];
  connectionScope?: "user" | "project";
  overridesGlobal?: boolean;
};

export function matchesMcpAlias(
  alias: McpHubServer["aliases"][number],
  row: McpConnection,
): boolean {
  return (
    alias.provider === row.provider &&
    alias.name === row.name &&
    (!alias.scope || (alias.scope === "user") === (row.scope === "user"))
  );
}

/** Adds or removes one name; the result is sorted and unique so repeated toggles stay stable. */
export function withDirectServer(
  policy: McpLoadingPolicy,
  name: string,
  direct: boolean,
): McpLoadingPolicy {
  const rest = policy.direct.filter((entry) => entry !== name);
  return { ...policy, direct: direct ? [...rest, name].sort() : rest };
}

/** Per HTTP server sign-in state from `mcp.oauth.status`; never carries a credential. */
export type McpOAuthState = "none" | "signed-in" | "expired" | "error";
export type McpOAuthServer = {
  name: string;
  state: McpOAuthState;
  error?: string;
  inherited?: boolean;
  profile?: string;
};
