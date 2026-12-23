import { createRoot } from "react-dom/client";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { McpSettings } from "../../../src/features/settings/ui/McpSettings";
import { McpServerPicker } from "../../../src/features/sessions/ui/McpServerPicker";
import { hubMcpChoices } from "../../../src/features/sessions/model/mcpPicker";
import type { McpHubServer } from "../../../src/features/settings/public/mcp";
import { setLanguagePreference } from "../../../src/shared/i18n";
import {
  applyThemePreference,
  saveThemePreference,
} from "../../../src/features/settings/model/appearance";
import "../../../src/styles/index.css";

// Synthetic MCP inventory: provider config rows, Host hub inventory and Host-held sign-ins.
const row = (provider: string, name: string, transport: string, enabled = true) => ({
  provider,
  name,
  scope: "user",
  configPath:
    provider === "codex" ? "C:/Users/fixture/.codex/config.toml" : "C:/Users/fixture/.claude.json",
  transport,
  enabled,
});
const discovered = [
  {
    ...row("claude_desktop", "search-console", "stdio"),
    configPath: "C:/Users/fixture/AppData/Roaming/Claude/claude_desktop_config.json",
  },
  row("claude", "blender", "stdio", false),
  row("claude", "firebase", "stdio"),
  row("claude", "mem0-local", "http"),
  row("codex", "blender", "stdio"),
  row("codex", "dokploy", "stdio"),
  row("codex", "firebase", "stdio"),
  row("codex", "linear", "http"),
];
const hubServer = (
  name: string,
  kind: "stdio" | "http",
  sources: string[],
  aliases: [McpHubServer["aliases"][number]["provider"], string][],
  signedIn = false,
) => ({
  name,
  kind,
  source: sources[0],
  sources,
  aliases: aliases.map(([provider, alias]) => ({ provider, name: alias })),
  signedIn,
});
const inventory: McpHubServer[] = [
  hubServer("search-console", "stdio", ["claude_desktop"], [["claude_desktop", "search-console"]]),
  hubServer(
    "blender",
    "stdio",
    ["claude", "codex"],
    [
      ["claude", "blender"],
      ["codex", "blender"],
    ],
  ),
  hubServer("dokploy", "stdio", ["codex"], [["codex", "dokploy"]]),
  hubServer(
    "firebase",
    "stdio",
    ["claude", "codex"],
    [
      ["claude", "firebase"],
      ["codex", "firebase"],
    ],
  ),
  hubServer("linear", "http", ["codex"], [["codex", "linear"]], true),
  hubServer("mem0-local", "http", ["claude"], [["claude", "mem0-local"]]),
  hubServer("stripe", "http", ["claude-plugin"], [["claude", "stripe"]]),
  hubServer("notion", "http", ["claude-plugin"], [["claude", "notion"]]),
];
// A stdio connection taken from a provider file whose source changed since it was adopted.
let cloudflare: McpHubServer | undefined = {
  ...hubServer("cloudflare", "stdio", ["claude"], []),
  connectionScope: "user",
  imported: {
    name: "fixture-cloudflare",
    revision: "fixture-revision-1",
    scope: "user",
    enabled: true,
    source: "changed",
  },
  sharing: { choice: null, effective: "session" },
  readTools: [],
};
let policy = { version: 1, mode: "onDemand", direct: ["firebase"] };
const oauth = [
  { name: "linear", state: "signed-in" },
  { name: "mem0-local", state: "none" },
  { name: "stripe", state: "expired" },
  { name: "notion", state: "none" },
];
const search = new URLSearchParams(location.search);
if (search.has("largeCatalog")) {
  for (let index = 0; index < 14; index++) {
    const name = index === 0 ? "mcp-atlassian" : `service-${index}`;
    inventory.push({
      ...hubServer(name, "stdio", ["bycoda"], []),
      credentialsConfigured: index === 0,
      managed: { name, scope: "user", enabled: true, revision: "v1" },
    });
  }
  for (let index = 0; index < 36; index++)
    inventory.push(hubServer(`agent-service-${index}`, "http", ["codex"], []));
}
const machine = {
  id: "local",
  name: "Local",
  localHost: true,
  endpoint: "http://127.0.0.1:47321",
  environmentId: "local",
};
const project = { id: "project", name: "fixture", cwd: "C:/fixture" };
const configs = new Map<string, string>();
const configKey = (args: Record<string, unknown>) =>
  `${args.provider}:${args.scope}:${args.configPath}:${args.name}`;

// This computer's Host answers only inside the desktop app.
Object.assign(globalThis, { isTauri: true });
mockWindows("main");
mockIPC(
  async (command, args) => {
    const params = (args ?? {}) as Record<string, unknown>;
    if (command.startsWith("plugin:event|")) return;
    if (command === "plugin:opener|open_url") return;
    if (command === "local_host_connect") return machine;
    if (command === "remote_machines") return [machine];
    if (command !== "remote_request") throw new Error(`Unsupported fixture command: ${command}`);
    const method = params.method;
    const body = (params.params ?? {}) as Record<string, unknown>;
    if (method === "projects.open") return project;
    if (method === "mcp.config.call") {
      const entry = body.args as Record<string, unknown>;
      // The global scope names no project.
      if (body.projectId !== undefined && body.projectId !== project.id)
        throw new Error("Unknown fixture project");
      if (body.command === "mcp_discover") return discovered;
      if (body.command === "claude_mcp_list")
        return {
          output:
            "firebase: npx firebase - ✓ Connected\nmem0-local: http://localhost - ! Needs authentication",
          timedOut: false,
        };
      if (body.command === "codex_mcp_list") return [{ name: "linear", authStatus: "o_auth" }];
      const key = configKey(entry);
      const config =
        configs.get(key) ??
        JSON.stringify({ command: "npx", args: ["-y", `${entry.name}-mcp`] }, null, 2);
      if (body.command === "mcp_server_config_read")
        return { config, revision: String(config.length) };
      if (body.command === "mcp_server_config_write") {
        if (entry.expectedRevision !== String(config.length))
          throw new Error("Stale fixture revision");
        const next = String(entry.config);
        configs.set(key, next);
        return { config: next, revision: String(next.length) };
      }
      throw new Error(`Unsupported fixture MCP command: ${String(body.command)}`);
    }
    if (method === "mcp.hub.loading.get")
      return {
        policy,
        corrupt: false,
        servers: [
          "search-console",
          "blender",
          "dokploy",
          "firebase",
          "linear",
          ...(search.has("adopted") ? ["cloudflare", "hostinger"] : []),
        ],
        inventory: search.has("adopted")
          ? [
              ...inventory,
              ...(cloudflare ? [cloudflare] : []),
              {
                ...hubServer("hostinger", "http", ["grok", "cursor-project"], []),
                connectionScope: body.projectId || body.cwd ? "project" : "user",
                overridesGlobal: !!(body.projectId || body.cwd),
                credentialsConfigured: true,
                imported: {
                  name: "fixture-hostinger",
                  revision: "fixture-revision",
                  scope: body.projectId || body.cwd ? "project" : "user",
                  enabled: true,
                },
              },
            ]
          : inventory,
        ...(search.has("adopted")
          ? {
              nativeMcpMayLoad: ["grok", "cursor"],
              discovery: {
                warnings: [],
                conflicts: [],
                changed: cloudflare?.imported?.source ? ["cloudflare"] : [],
                removed: [],
              },
            }
          : {}),
        connectionChecks: true,
        ...(search.has("largeCatalog")
          ? {
              lastChecks: {
                "mcp-atlassian": {
                  checkedAt: Date.now(),
                  failed: true,
                  reason: "credentials",
                  credentialName: "JIRA_API_TOKEN",
                },
              },
            }
          : {}),
        builtInSessions: [
          {
            id: "mcp-chat",
            title: "Integration cleanup",
            groups: [
              { group: "conversation", attached: true, verifiedAt: 1_796_181_000_000 },
              { group: "runtime-logs", attached: false, verifiedAt: 1_796_180_900_000 },
              { group: "social", attached: false, verifiedAt: null },
            ],
          },
        ],
        managedServers: true,
        ...(search.has("memoryStop")
          ? {
              memoryLimitBytes: 2 * 1024 ** 3,
              memoryStops: [
                {
                  name: "firebase",
                  scope: "session",
                  rssBytes: 2_684_354_560,
                  at: 1_796_181_000_000,
                },
              ],
            }
          : {}),
      };
    if (method === "mcp.hub.servers" && body.action === "add") {
      const name = String(body.name);
      const cfg = (body.config ?? {}) as { url?: string; oauth?: { clientId?: string } };
      inventory.push({
        ...hubServer(`bycoda-${name}-fixture`, cfg.url ? "http" : "stdio", ["bycoda"], []),
        ...(cfg.oauth?.clientId
          ? {
              oauthClient: {
                clientId: cfg.oauth.clientId,
                ...(body.oauthClientSecret ? { hasClientSecret: true } : {}),
              },
            }
          : {}),
        managed: { name, scope: "user", revision: "fixture-revision", enabled: true },
      });
      return { name, revision: "fixture-revision", config: body.config };
    }
    if (method === "mcp.hub.servers" && body.action === "import") {
      const targetName = String(body.name);
      const index = inventory.findIndex((item) => item.name === targetName);
      if (index < 0) throw new Error("Unknown MCP server in this scope.");
      const existing = inventory[index];
      inventory[index] = {
        ...existing,
        sources: ["bycoda", ...existing.sources],
        managed: { name: targetName, scope: "user", revision: "fixture-revision", enabled: true },
      };
      const needsSignIn = existing.kind === "http" && !existing.signedIn;
      return {
        name: targetName,
        hubName: existing.name,
        revision: "fixture-revision",
        config:
          existing.kind === "http"
            ? { type: "http", url: `https://${targetName}.example.test/mcp` }
            : { type: "stdio", command: "npx", args: ["-y", `${targetName}-mcp`] },
        kind: existing.kind,
        needsSignIn,
      };
    }
    if (method === "mcp.hub.servers" && cloudflare?.imported?.name === body.name) {
      const { imported } = cloudflare;
      if (body.revision !== imported.revision) throw new Error("Stale fixture revision");
      if (body.action === "remove") {
        cloudflare = undefined;
        return { removed: true };
      }
      const revision = `${imported.revision}+`;
      const { source: _source, ...kept } = imported;
      cloudflare = {
        ...cloudflare,
        imported: {
          ...(body.action === "reimport" ? kept : imported),
          revision,
          ...(body.action === "setEnabled" ? { enabled: body.enabled === true } : {}),
        },
        ...(body.action === "setReadTools" ? { readTools: body.readTools as string[] } : {}),
        ...(body.action === "setSharing"
          ? {
              sharing: {
                choice: (body.sharing ?? null) as "shared" | "project" | "session" | null,
                effective: (body.sharing ?? "session") as "shared" | "project" | "session",
              },
            }
          : {}),
      };
      return { name: imported.name, revision, enabled: cloudflare.imported?.enabled };
    }
    if (method === "mcp.hub.probe")
      return body.name === "firebase"
        ? { checkedAt: 1_796_181_000_000, toolCount: 2, tools: ["list_projects", "read_project"] }
        : body.name === "cloudflare"
          ? {
              checkedAt: 1_796_181_000_000,
              toolCount: 3,
              tools: ["ask_question", "list_zones", "purge_cache"],
              undeclaredTools: ["ask_question", "purge_cache"],
            }
          : { checkedAt: 1_796_181_000_000, failed: true, reason: "forbidden" };
    if (method === "mcp.hub.loading.set") {
      policy = { version: 1, mode: String(body.mode), direct: body.direct as string[] };
      return { policy, corrupt: false };
    }
    if (method === "mcp.oauth.status")
      return {
        servers: oauth.map((entry) =>
          entry.name === "stripe" && search.has("oauthError")
            ? { ...entry, state: "error" }
            : entry.state === "signed-in" &&
                entry.name === body.profileFor &&
                !search.has("noProfile")
              ? { ...entry, profile: "workspace-owner@example.test" }
              : entry,
        ),
      };
    if (method === "mcp.oauth.start")
      return { authorizationUrl: "https://auth.example/authorize?state=fixture-state-123456" };
    if (method === "mcp.oauth.cancel") return { cancelled: true };
    if (method === "mcp.oauth.signOut") {
      const entry = oauth.find((item) => item.name === body.name);
      if (entry) entry.state = "none";
      return { signedOut: true };
    }
    if (method === "mcp.tokens.list") return { tokens: [] };
    if (method === "projects.list") return [project];
    throw new Error(`Unsupported fixture method: ${String(method)}`);
  },
  { shouldMockEvents: true },
);
const theme = search.get("theme") === "light" ? "light" : "dark";
saveThemePreference(theme);
applyThemePreference(theme);
await setLanguagePreference(search.get("lang") === "tr" ? "tr" : "en");
createRoot(document.getElementById("root")!).render(
  <main style={{ padding: 16, maxWidth: 1080, marginInline: "auto" }}>
    {search.has("picker") ? (
      <McpServerPicker
        connections={hubMcpChoices(inventory, [], "grok")}
        harness="grok"
        claudeStatus={new Map()}
        loading={false}
        error=""
        onPick={(server) => {
          document.body.dataset.pickedMcp = server.name;
        }}
        onManage={() => {}}
        onDismiss={() => {}}
      />
    ) : (
      <McpSettings cwd="C:/fixture" />
    )}
  </main>,
);
