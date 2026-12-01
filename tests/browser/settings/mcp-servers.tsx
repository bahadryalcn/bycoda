import { createRoot } from "react-dom/client";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { McpSettings } from "../../../src/features/settings/ui/McpSettings";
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
  aliases: [string, string][],
  signedIn = false,
) => ({
  name,
  kind,
  source: sources[0],
  sources,
  aliases: aliases.map(([provider, alias]) => ({ provider, name: alias })),
  signedIn,
});
const inventory = [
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
let policy = { version: 1, mode: "onDemand", direct: ["firebase"] };
const oauth = [
  { name: "linear", state: "signed-in" },
  { name: "mem0-local", state: "none" },
  { name: "stripe", state: "expired" },
  { name: "notion", state: "none" },
];
const search = new URLSearchParams(location.search);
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
        servers: ["blender", "dokploy", "firebase", "linear"],
        inventory,
      };
    if (method === "mcp.hub.loading.set") {
      policy = { version: 1, mode: String(body.mode), direct: body.direct as string[] };
      return { policy, corrupt: false };
    }
    if (method === "mcp.oauth.status")
      return {
        servers: oauth.map((entry) =>
          entry.state === "signed-in" && entry.name === body.profileFor && !search.has("noProfile")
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
    <McpSettings cwd="C:/fixture" />
  </main>,
);
