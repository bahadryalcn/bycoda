import { createRoot } from "react-dom/client";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { ExternalMcpAccess } from "../../../src/features/settings/ui/ExternalMcpAccess";
import { setLanguagePreference } from "../../../src/shared/i18n";
import {
  applyThemePreference,
  saveThemePreference,
} from "../../../src/features/settings/model/appearance";
import "../../../src/styles/index.css";

// Isolated owner transport. These grants and secrets are synthetic fixture data.
const tokens = [
  {
    id: "old",
    name: "Previously revoked",
    projectId: "project",
    scopes: { conversation: ["read"] },
    createdAt: 1,
    expiresAt: 1,
    revokedAt: 1,
  },
];
if (new URLSearchParams(location.search).has("visual-rows")) {
  tokens.push({ ...tokens[0], id: "other", name: "Another revoked" });
}
let loading = { version: 1, mode: "onDemand", direct: ["github"] };
const oauth = [
  { name: "linear", state: "signed-in" },
  { name: "notion", state: "none" },
  { name: "sentry-with-a-long-server-name", state: "expired" },
];
// `?consent`: one OAuth connection request waits; its synthetic match code is ABC234.
let consents = new URLSearchParams(location.search).has("consent")
  ? [
      {
        id: "consent-1",
        clientName: "Fixture MCP client with a long display name",
        redirectHost: "127.0.0.1:53682",
        resource: "/mcp",
        scopes: ["conversation:read", "hub:read"],
        createdAt: Date.now(),
        expiresAt: Date.now() + 120_000,
        attemptsLeft: 3,
      },
    ]
  : [];
const oauthClients: object[] = [];
// `?remote=on`: remote MCP access starts on; `?tunnel`: a public Host tunnel is live.
const query = new URLSearchParams(location.search);
let remoteEnabled = query.get("remote") === "on";
const remoteStatus = () => ({
  enabled: remoteEnabled,
  urls:
    remoteEnabled && query.has("tunnel") ? ["https://remote-fixture.trycloudflare.com/mcp"] : [],
});
let creates = 0;
let revokes = 0;
mockWindows("main");
mockIPC(
  async (command, args) => {
    if (command.startsWith("plugin:event|")) return;
    if (command === "remote_machines")
      return [
        {
          id: "local",
          name: "Local",
          localHost: true,
          endpoint: "http://127.0.0.1:47321",
          environmentId: "local",
        },
      ];
    if (command === "plugin:dialog|message") {
      document.body.dataset.confirmations = String(
        Number(document.body.dataset.confirmations ?? 0) + 1,
      );
      return document.body.dataset.confirm === "yes" ? "Yes" : "No";
    }
    if (command !== "remote_request") throw new Error(`Unsupported fixture command: ${command}`);
    if (args.method === "projects.list")
      return [{ id: "project", name: "Local project", cwd: "/fixture" }];
    if (args.method === "mcp.tokens.list") {
      const lists = Number(document.body.dataset.lists ?? 0) + 1;
      document.body.dataset.lists = String(lists);
      if (document.body.dataset.failList === "once") {
        delete document.body.dataset.failList;
        throw new Error("synthetic-secret-list-error");
      }
      if (document.body.dataset.failList === "always")
        throw new Error("synthetic-secret-list-error");
      return { tokens, hubScope: true, oauthClients };
    }
    if (args.method === "mcp.oauth.consents.list") return { consents };
    if (args.method === "mcp.oauth.consents.decide") {
      const decision = args.params as {
        approve: boolean;
        code?: string;
        projectId?: string;
        scopes?: string[];
        expiresInDays?: number;
      };
      document.body.dataset.decision = JSON.stringify(decision);
      if (decision.approve && decision.code !== "ABC234")
        return { status: "mismatch", attemptsLeft: 2 };
      consents = [];
      if (decision.approve) {
        const scopes: Record<string, string[]> = {};
        for (const scope of decision.scopes ?? []) {
          const [group, mode] = scope.split(":") as [string, string];
          (scopes[group] ??= []).push(mode);
        }
        oauthClients.push({
          id: "oauth_fixture",
          clientName: "Fixture MCP client with a long display name",
          redirectHost: "127.0.0.1:53682",
          projectId: decision.projectId,
          scopes,
          resource: "/mcp",
          createdAt: Date.now(),
          expiresAt: Date.now() + (decision.expiresInDays ?? 1) * 86400_000,
        });
      }
      return { status: decision.approve ? "approved" : "denied" };
    }
    if (args.method === "mcp.remote.status") return remoteStatus();
    if (args.method === "mcp.remote.set") {
      document.body.dataset.remoteSet = JSON.stringify(args.params);
      remoteEnabled = (args.params as { enabled: boolean }).enabled;
      return remoteStatus();
    }
    if (args.method === "mcp.hub.loading.get")
      return { policy: loading, corrupt: false, servers: ["github", "playwright", "filesystem"] };
    if (args.method === "mcp.hub.loading.set") {
      loading = { version: 1, ...(args.params as { mode: string; direct: string[] }) };
      return { policy: loading, corrupt: false };
    }
    if (args.method === "mcp.oauth.status") return { servers: oauth };
    if (args.method === "mcp.oauth.start") {
      document.body.dataset.oauthStart = (args.params as { name: string }).name;
      return { authorizationUrl: "https://auth.example/authorize?state=fixture-state-123456" };
    }
    if (args.method === "mcp.oauth.signOut") {
      const row = oauth.find((item) => item.name === (args.params as { name: string }).name);
      if (row) row.state = "none";
      return { signedOut: true };
    }
    const params = args.params as Record<string, unknown>;
    if (args.method === "mcp.tokens.create") {
      creates++;
      document.body.dataset.creates = String(creates);
      document.body.dataset.grant = JSON.stringify(params);
      await new Promise((resolve) => setTimeout(resolve, 300));
      if (document.body.dataset.fail === "create")
        throw new Error("synthetic-secret-do-not-render");
      const grant = { ...params, id: `token-${creates}`, createdAt: Date.now() };
      tokens.unshift(grant as (typeof tokens)[number]);
      if (document.body.dataset.fail === "create-after-save")
        throw new Error("synthetic-secret-do-not-render");
      return { ...grant, token: "synthetic-secret-do-not-render" };
    }
    if (args.method === "mcp.tokens.revoke") {
      revokes++;
      document.body.dataset.revokes = String(revokes);
      await new Promise((resolve) => setTimeout(resolve, 300));
      const grant = tokens.find((token) => token.id === params.id);
      if (grant) grant.revokedAt = Date.now();
      return { revoked: !!grant };
    }
    throw new Error("Unsupported fixture method");
  },
  { shouldMockEvents: true },
);
const theme = new URLSearchParams(location.search).get("theme") === "light" ? "light" : "dark";
saveThemePreference(theme);
applyThemePreference(theme);
await setLanguagePreference(
  new URLSearchParams(location.search).get("lang") === "tr" ? "tr" : "en",
);
createRoot(document.getElementById("root")!).render(
  <main style={{ padding: 16, maxWidth: 720, marginInline: "auto" }}>
    <ExternalMcpAccess cwd="/fixture" />
  </main>,
);
