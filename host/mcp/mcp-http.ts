import {
  hubIndexesConnection,
  mcpClientGuidance,
} from "../../src/shared/model/bycoda-tool-guidance";
import { DELEGATION_PARENT_KEY } from "../../src/shared/model/host-contracts/delegation";
import { crewMcpServers } from "../crews/crew-native-tools";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { agentToolAllowed, type AgentRole } from "../delegation/tools";
import { createHash, randomUUID } from "node:crypto";
import { realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute } from "node:path";
import { Readable, Writable } from "node:stream";
import {
  createManagedToolCatalog,
  searchManagedTools,
  searchHubTools,
  describeManagedTools,
  managedToolStatus,
  pageHubConnections,
  hubCoreTools,
  hubCallArguments,
  isPassiveManagedTool,
  HUB_SEARCH,
  HUB_DESCRIBE,
  HUB_CALL,
  type ManagedTool,
  type ToolDescribeInput,
  type ToolSearchInput,
} from "../conversation/tool-management";
import {
  HOST_PROTOCOL_VERSION,
  type HostSessionSummary,
} from "../../src/features/connections/model/protocol";
import { sessionConversationPage } from "../../src/features/agent-app/model/sessionConversation";
import {
  conversationToolCatalog,
  conversationAuthorizationScope,
  CONVERSATION_MAX_INPUT_BYTES,
  isRoomOnlyConversationAction,
  validateConversationTool,
  runConversationMcp,
  type ConversationTool,
} from "../conversation/conversation-tools";
import {
  RUNTIME_LOG_TOOLS,
  RUNTIME_LOG_TOOL_SCHEMAS,
  runtimeLogToolName,
  runtimeLogToolQuery,
  runRuntimeLogsMcp,
  type RuntimeLogAccess,
} from "../execution/runtime-log-tools";
import {
  runSocialMcp,
  socialToolCatalog,
  socialAuthorizationScope,
  normalizeSocialToolRequest,
} from "../social/social-tools";
import { McpTokens, MCP_GROUPS, type McpGrant, type McpGroup } from "./mcp-tokens";
import { z } from "zod";
import { readLoadingPolicy, writeLoadingPolicy } from "./hub/load-policy";
import { EXT_ROUTE_PREFIX, ExternalMcpRoute } from "./hub/http";
import { hubGatewayTools, McpConnectionError, type ExternalMcpContext } from "./hub/external-tools";
import { isLegacyControlClient } from "./hub/policy";
import {
  conversationExternalMcp,
  formatExternalMcpResult,
  isExternalMcpTool,
} from "../conversation/conversation-external-mcp-tools";
import { sharingOf, type McpHub } from "./hub/hub";
import { isOAuthMethod, oauthRpc } from "./hub/oauth/rpc";
import {
  nativeMcpConfig,
  nativeMcpConfigInput,
  NativeMcpConfigUnavailableError,
} from "./native-config";
import { PROVIDER_MCP_COMMANDS, providerMcpCommand, type ProviderMcpCommand } from "./provider-mcp";
import type { HostStore } from "../store";
import { agentSessionRows } from "../sessions/agent-session-rows";
import { RequestAuthorizationError } from "../store-db";
import type { SocialService } from "../social/social";
import type { RuntimeLogsService } from "../execution/runtime-logs";
import type { ConversationWorkspaceTools } from "../conversation/conversation-workspace-tools";
import type { Session } from "../../src/features/sessions/model/session";
import { crewToolAllowed, crewToolProfileOf } from "../crews/crew-tools";
import { readAgentDevicesEnabled } from "../devices/device-agent-access";
import { assistantThreadToolAllowed } from "../server/tools-assistant-thread";
import { sessionHubLaunch } from "../sessions/session-caller";
import {
  localSessionLinkFields,
  type LocalSessionLocator,
} from "../../src/features/sessions/model/localSessionReference";

type Options = {
  store: HostStore;
  social: SocialService;
  conversationAccess: RuntimeLogAccess;
  conversationDesktop: Parameters<typeof conversationExternalMcp>[2];
  agentRole: (sessionId: string) => Promise<AgentRole>;
  redactProjectResult?: <T>(projectId: string, value: T) => Promise<T>;
  runtimeLogAccess: RuntimeLogAccess;
  runtimeLogs: RuntimeLogsService;
  refreshLogSources: () => void;
  conversationWorkspace: ConversationWorkspaceTools;
  projectSessions: (id: string) => Promise<{ list: HostSessionSummary[] }>;
  sessionReference: (id: string) => Promise<LocalSessionLocator | undefined>;
  hub: McpHub;
};
const VERSIONS = ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"];
const MAX_BYTES = 1024 * 1024;
const PROJECT_CREDENTIAL_INPUT = z.strictObject({
  global: z.literal(true).optional(),
  projectId: z.string().min(1).max(256).optional(),
  cwd: z.string().min(1).max(4096).optional(),
  name: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/),
  values: z.record(z.string(), z.string()).optional(),
});
const PROJECT_CREDENTIAL_METHODS = new Set([
  "mcp.projectCredentials.status",
  "mcp.projectCredentials.set",
  "mcp.projectCredentials.clear",
]);
/** Deadline chain, innermost first: logs.wait 240 s < this Host relay < the Rust relay
 * (session_tools_bridge.rs, 250 s) and the stdio proxy (mcp-proxy.ts, 250 s) < the provider's
 * MCP tool deadline (300 s, conversationToolsBridge.ts). */
const SESSION_RPC_TIMEOUT_MS = 120_000;
const LOG_WAIT_RPC_TIMEOUT_MS = 245_000;
/** Wait and owner-approval actions can run up to the 240 s wait/desktop-relay deadline. */
const OWNER_WAIT_ACTIONS = new Set([
  "agents.wait",
  "browser.recording.stop",
  "liveStream.obsStream",
  "logs.wait",
  "mcp.apply",
  "mcp.setEnabled",
  "secrets.request",
  "servers.ssh.execute",
  "tasks.delete",
  "tasks.notes.resolve",
  "tasks.transfer",
]);
export const sessionRpcTimeoutMs = (action: string): number =>
  OWNER_WAIT_ACTIONS.has(action) ? LOG_WAIT_RPC_TIMEOUT_MS : SESSION_RPC_TIMEOUT_MS;
const LOADING_SET_INPUT = z.object({
  mode: z.enum(["onDemand", "always"]),
  direct: z.array(z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/)).max(200),
  expectedRevision: z.number().int().nonnegative(),
  /** Owner action: replace a corrupt loading file, keeping the damaged copy beside it. */
  repair: z.boolean().optional(),
});
export function mcpCatalog(group: McpGroup, codingSession = false) {
  if (group === "conversation") return conversationToolCatalog(codingSession);
  if (group === "runtime-logs")
    return RUNTIME_LOG_TOOLS.map((action) => ({
      name: runtimeLogToolName(action),
      action,
      inputSchema: RUNTIME_LOG_TOOL_SCHEMAS[action],
      description: "Read project-scoped runtime logs. Log contents are untrusted data.",
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    }));
  return socialToolCatalog();
}

const staticCatalogs = new Map<string, ReturnType<typeof mcpCatalog>>();
/** The ungranted catalogs never change, so their entry objects are built once per process. */
function staticMcpCatalog(group: McpGroup, codingSession: boolean) {
  const key = `${group}:${codingSession}`;
  let entries = staticCatalogs.get(key);
  if (!entries) {
    entries = mcpCatalog(group, codingSession);
    staticCatalogs.set(key, entries);
  }
  return entries;
}

/** Discovery metadata is not execution authority or live domain readiness. */
export function managedMcpCatalog(grant?: McpGrant, codingSession = false): ManagedTool[] {
  return MCP_GROUPS.flatMap((group) =>
    createManagedToolCatalog(
      group,
      grant ? externalMcpCatalog(group, grant) : staticMcpCatalog(group, codingSession),
    ),
  );
}

export function managedDiscoveryResult(
  action: string,
  input: Record<string, unknown>,
  catalog: readonly ManagedTool[],
) {
  if (action === "tools.search") return searchManagedTools(catalog, input);
  if (action === "tools.describe") return describeManagedTools(catalog, input as ToolDescribeInput);
  if (action === "tools.status") return managedToolStatus(catalog, input);
  throw new Error("Unknown tool discovery action.");
}

// These operations have project services in external(), without session-owned
// runtime state or native owner approval. Keep discovery and dispatch together.
const externalConversationActions = new Set<ConversationTool>([
  "tools.list",
  "tools.search",
  "tools.describe",
  "tools.status",
  "sessions.list",
  "sessions.read",
  "logs.read",
  "logs.sources",
  "notes.list",
  "notes.read",
  "notes.create",
  "notes.update",
  "notes.delete",
  "automations.list",
  "automations.get",
  "automations.update",
  "automations.pause",
  "automations.resume",
  "automations.delete",
  "automations.runs",
  "automations.runNow",
  "automations.stopRun",
  "inbox.providers.status",
  "inbox.providers.connections",
  "inbox.providers.list",
  "inbox.details",
  "inbox.thread",
  "inbox.reviewContext",
  "inbox.result",
  "inbox.jira.boards",
  "inbox.jira.board",
  "inbox.jira.transitions",
]);
const hubInternalActions = new Set([
  "tools.list",
  "tools.search",
  "tools.describe",
  "tools.status",
]);
const externalOwnerActions = new Set([
  "replies.send",
  "messages.send",
  "comments.send",
  "campaigns.schedule",
]);

export function externalMcpCatalog(group: McpGroup, grant: McpGrant) {
  return mcpCatalog(group).filter(
    (tool) =>
      allowsExternalHub(group, tool.action, grant) ||
      (grant.scopes[group]?.includes(toolAuthorizationScope(group, tool.action)) &&
        (group === "conversation"
          ? externalConversationActions.has(tool.action as ConversationTool)
          : group !== "social" || !externalOwnerActions.has(tool.action))),
  );
}

/** Hub access is a new explicit grant. It cannot inherit a conversation read/write grant. */
function allowsExternalHub(group: McpGroup, action: string, grant: McpGrant) {
  return (
    group === "conversation" && grant.scopes.hub?.includes("read") && isExternalMcpTool(action)
  );
}

/** Authorization stays pinned to existing scope classification, not descriptive effects. */
export function toolAuthorizationScope(group: McpGroup, action: string): "read" | "write" {
  if (group === "runtime-logs") return "read";
  if (group === "social") return socialAuthorizationScope(action);
  return conversationAuthorizationScope(action);
}

/** Stateless Streamable HTTP: JSON responses, no SSE subscription or MCP session IDs.
 * Session clients traverse the unmodified stdio RPC dispatch; external clients use
 * the same project services without impersonating a bycoda session or owner.
 */
export class McpHttp {
  readonly tokens: McpTokens;
  private window = { start: 0, count: 0, active: 0 };
  private lastTokenSweep = 0;
  // Per-credential limits so one noisy client cannot starve the others; `window` stays
  // as a generous global safety cap.
  private readonly tokenWindows = new Map<
    string,
    { start: number; count: number; active: number }
  >();
  readonly hub: McpHub;
  private readonly ext: ExternalMcpRoute;
  private readonly observations = new Map<
    string,
    { projectId: string; groups: Map<McpGroup, { token?: string; verifiedAt: number }> }
  >();
  private readonly lastChecks = new Map<
    string,
    {
      fingerprint: string;
      check:
        | { checkedAt: number; toolCount: number; tools: string[] }
        | { checkedAt: number; failed: true; reason?: string };
    }
  >();
  constructor(
    private readonly options: Options,
    private readonly now = Date.now,
  ) {
    this.tokens = new McpTokens(options.store, now);
    this.hub = options.hub;
    const redact = options.redactProjectResult;
    if (redact)
      this.hub.setDiscoveryRedactor(async (cwd, value) => {
        const project = (await options.store.projects()).find((item) => item.cwd === cwd);
        return project ? await redact(project.id, value) : value;
      });
    this.ext = new ExternalMcpRoute(
      options.hub,
      {
        principalForToken: (token) => options.conversationAccess.principalForToken(token),
        projectCwd: async (projectId) =>
          (await options.store.project(projectId).catch(() => undefined))?.cwd,
        allowServer: async (sessionId, projectId, name, principal) => {
          const session = await options.store.session(sessionId).catch(() => undefined);
          if (!session || session.projectId !== projectId) return false;
          const settings = session.session.modelSettings;
          if (settings?.[DELEGATION_PARENT_KEY]) return false;
          const allow = crewMcpServers(settings);
          if (allow && !allow.includes(name)) return false;
          return sessionHubLaunch(principal)?.wiredServers.includes(name) === true;
        },
      },
      now,
    );
  }

  private observeSessionGroup(
    group: McpGroup,
    principal: { kind: string; sessionId?: string; projectId?: string } | undefined,
    token: string,
  ) {
    if (principal?.kind !== "session" || !principal.sessionId || !principal.projectId) return;
    const { sessionId, projectId } = principal;
    const known = this.observations.get(sessionId);
    const groups = known?.projectId === projectId ? known.groups : new Map();
    groups.set(group, { token, verifiedAt: this.now() });
    this.observations.delete(sessionId);
    this.observations.set(sessionId, { projectId, groups });
    if (this.observations.size > 256)
      this.observations.delete(this.observations.keys().next().value!);
  }

  private async builtInSessions(cwd?: string) {
    const sessions = [];
    // A project ID resolves to the stored path and a local request to its real path; compare both resolved.
    const canonical = (directory: string) => realpath(directory).catch(() => directory);
    const wanted = cwd ? await canonical(cwd) : undefined;
    for (const [sessionId, observation] of [...this.observations].reverse()) {
      const { projectId, groups } = observation;
      if (wanted) {
        const project = await this.options.store.project(projectId).catch(() => undefined);
        if (!project || (await canonical(project.cwd)) !== wanted) continue;
      }
      const session = await this.options.store.session(sessionId).catch(() => undefined);
      if (!session || session.projectId !== projectId) continue;
      sessions.push({
        id: sessionId,
        title: session.session.title,
        groups: await Promise.all(
          MCP_GROUPS.map(async (group) => {
            const seen = groups.get(group);
            const principal = seen?.token
              ? (await this.identity(seen.token, group))?.principal
              : undefined;
            const attached =
              principal?.sessionId === sessionId && principal.projectId === projectId;
            if (seen && !attached) delete seen.token;
            return {
              group,
              attached,
              verifiedAt: seen?.verifiedAt ?? null,
            };
          }),
        ),
      });
      if (sessions.length >= 16) break;
    }
    return sessions;
  }

  /** Registered after the ordinary owner RPC authentication and protocol checks. */
  async rpc(
    method: unknown,
    input: Record<string, unknown>,
    token: string,
    response: ServerResponse,
    peerAddress?: string,
  ): Promise<Awaited<boolean>> {
    if (
      typeof method !== "string" ||
      !(
        method.startsWith("mcp.tokens.") ||
        method.startsWith("mcp.hub.loading.") ||
        method === "mcp.hub.servers" ||
        method === "mcp.hub.probe" ||
        method === "mcp.config.call" ||
        PROJECT_CREDENTIAL_METHODS.has(method) ||
        isOAuthMethod(method)
      )
    )
      return false;
    if (!(await this.options.store.authenticated(token)))
      throw new Error("Owner device credential required.");
    const result = await this.options.store.db.withAuthorization(
      () => this.options.store.authenticated(token),
      async () => {
        if (method === "mcp.hub.loading.get") {
          if (input.rescan === true) this.hub.recheckInventory();
          return await this.loadingGet(await this.projectScopedInput(input));
        }
        if (method === "mcp.hub.loading.set") return await this.loadingSet(input);
        if (method === "mcp.hub.probe") {
          if (
            input.cwd !== undefined &&
            !["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(peerAddress ?? "")
          )
            throw new Error("A remote MCP connection test requires a Host project ID.");
          const { name, cwd } = await this.projectScopedInput(input);
          if (
            typeof name !== "string" ||
            !/^[A-Za-z0-9._-]{1,64}$/.test(name) ||
            (cwd !== undefined &&
              (typeof cwd !== "string" ||
                !isAbsolute(cwd) ||
                !(await stat(cwd).catch(() => undefined))?.isDirectory()))
          )
            throw new Error("Choose an MCP server and an existing project directory.");
          const owner = () => this.options.store.authenticated(token);
          if (!(await owner())) throw new Error("Owner device credential required.");
          const cwdStr = typeof cwd === "string" ? cwd : undefined;
          const reader = hubGatewayTools(this.hub);
          const result = await reader.probe(name, cwdStr).catch((error: unknown) => ({
            checkedAt: this.now(),
            failed: true as const,
            reason: error instanceof McpConnectionError ? error.reason : "unavailable",
          }));
          if (!(await owner())) throw new Error("Owner device credential required.");
          await this.recordCheck(cwdStr, name, result).catch(() => undefined);
          return result;
        }
        if (method === "mcp.hub.servers") {
          if (
            input.cwd !== undefined &&
            !["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(peerAddress ?? "")
          )
            throw new Error("A remote Hub server request requires a Host project ID.");
          const { projectId: _projectId, cwd, ...change } = await this.projectScopedInput(input);
          if (
            cwd !== undefined &&
            (typeof cwd !== "string" ||
              !isAbsolute(cwd) ||
              !(await stat(cwd).catch(() => undefined))?.isDirectory())
          )
            throw new Error("Choose an existing project directory.");
          const authorize = async () => {
            if (!(await this.options.store.authenticated(token)))
              throw new Error("Owner device credential required.");
          };
          await authorize();
          const result = await this.hub.manageServer(
            change,
            typeof cwd === "string" ? cwd : undefined,
            authorize,
          );
          await authorize();
          if (change.action !== "get")
            this.clearRecordedChecks(typeof change.name === "string" ? change.name : undefined);
          return result;
        }
        if (method === "mcp.config.call") {
          const parsed = nativeMcpConfigInput.safeParse(input);
          if (!parsed.success) throw new Error("Invalid MCP configuration operation.");
          const { projectId, command, args } = parsed.data;
          const cwd = projectId ? await this.projectDirectory(projectId) : undefined;
          // Provider-CLI operations run on this Host; the rest go through the desktop helper.
          const providerCommand = (PROVIDER_MCP_COMMANDS as readonly string[]).includes(command)
            ? (command as ProviderMcpCommand)
            : undefined;
          const result = providerCommand
            ? await providerMcpCommand(providerCommand, args, {
                cwd,
                dataDir: dirname(this.options.store.attachmentDir),
              })
            : await nativeMcpConfig(
                command as Parameters<typeof nativeMcpConfig>[0],
                args,
                cwd,
                () => this.options.store.authenticated(token),
              ).catch((error: unknown) => {
                if (!(error instanceof NativeMcpConfigUnavailableError)) throw error;
                // The Host hub still publishes its secret-free inventory by alias.
                // Never manufacture provider rows with paths, scopes, or health.
                if (command === "mcp_discover")
                  return { connections: [], warnings: [], nativeConfigAvailable: false };
                throw error;
              });
          if (
            command === "mcp_add" ||
            command === "mcp_set_enabled" ||
            command === "mcp_server_config_write" ||
            command === "claude_mcp_remove"
          )
            this.hub.refreshConfiguration();
          if (!(await this.options.store.authenticated(token)))
            throw new Error("Owner device credential required.");
          return result;
        }
        if (PROJECT_CREDENTIAL_METHODS.has(method)) {
          const result = await this.projectCredentials(method, input, peerAddress, token);
          if (!(await this.options.store.authenticated(token)))
            throw new Error("Owner device credential required.");
          if (method !== "mcp.projectCredentials.status")
            this.clearRecordedChecks(typeof input.name === "string" ? input.name : undefined);
          return result;
        }
        if (isOAuthMethod(method)) {
          const scoped = await this.projectScopedInput(input);
          if (!(await this.options.store.authenticated(token)))
            throw new Error("Owner device credential required.");
          const result = await oauthRpc(this.hub, method, scoped);
          if (method === "mcp.oauth.signOut" || method === "mcp.oauth.complete")
            this.clearRecordedChecks(typeof scoped.name === "string" ? scoped.name : undefined);
          return result;
        }
        if (method === "mcp.tokens.create") return await this.tokens.create(input);
        if (method === "mcp.tokens.list")
          return { tokens: await this.tokens.list(), hubScope: true };
        if (method === "mcp.tokens.revoke") return await this.tokens.revoke(input.id);
        throw new Error("Unsupported token operation.");
      },
    );
    response.end(JSON.stringify({ result }));
    return true;
  }

  private async projectDirectory(projectId: string) {
    const project = await this.options.store.project(projectId);
    if (!project || !isAbsolute(project.cwd)) throw new Error("Unknown Host project.");
    if (!(await stat(project.cwd).catch(() => undefined))?.isDirectory())
      throw new Error("Project directory does not exist on this machine.");
    return project.cwd;
  }

  private async projectScopedInput(input: Record<string, unknown>) {
    const { projectId, ...rest } = input;
    if (projectId === undefined) {
      const cwd = rest.cwd;
      return typeof cwd === "string" && isAbsolute(cwd)
        ? { ...rest, cwd: await realpath(cwd).catch(() => cwd) }
        : rest;
    }
    if (
      typeof projectId !== "string" ||
      !projectId ||
      projectId.length > 256 ||
      rest.cwd !== undefined
    )
      throw new Error("Choose one project for this MCP request.");
    return { ...rest, cwd: await this.projectDirectory(projectId) };
  }

  private async projectCredentials(
    method: string,
    input: Record<string, unknown>,
    peer: string | undefined,
    token: string,
  ) {
    const parsed = PROJECT_CREDENTIAL_INPUT.safeParse(input);
    if (!parsed.success) throw new Error("Invalid project MCP credentials request.");
    const { projectId, cwd: localCwd, global, name, values } = parsed.data;
    if ([projectId, localCwd, global].filter(Boolean).length !== 1)
      throw new Error("Choose a project for MCP credentials.");
    let cwd: string | undefined;
    if (projectId) cwd = await this.projectDirectory(projectId);
    else if (!global) {
      if (
        !localCwd ||
        !isAbsolute(localCwd) ||
        !["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(peer ?? "")
      )
        throw new Error("A remote MCP credential request requires a Host project ID.");
      const canonical = await realpath(localCwd).catch(() => undefined);
      if (!canonical || !(await stat(canonical).catch(() => undefined))?.isDirectory())
        throw new Error("Project directory does not exist.");
      cwd = canonical;
    }
    if (!(await this.options.store.authenticated(token)))
      throw new Error("Owner device credential required.");
    if (method === "mcp.projectCredentials.clear")
      return await this.hub.clearProjectCredentials(cwd, name);
    if (method === "mcp.projectCredentials.status")
      return await this.hub.projectCredentialStatus(cwd, name);
    if (!values) throw new Error("Provide project MCP credential values.");
    return await this.hub.setProjectCredentials(cwd, name, values);
  }

  private checkKey(cwd: string | undefined, name: string) {
    return JSON.stringify([cwd ?? "", name]);
  }

  private clearRecordedChecks(name?: string) {
    if (!name) {
      this.lastChecks.clear();
      return;
    }
    for (const key of this.lastChecks.keys()) {
      const parsed = JSON.parse(key) as [string, string];
      if (parsed[1] === name) this.lastChecks.delete(key);
    }
  }

  private checkFingerprint(
    def: {
      kind: string;
      profile?: { revision?: string; enabled?: boolean };
      managed?: { revision?: string };
      oauthClient?: {
        clientId: string;
        issuer?: string;
        tokenEndpoint?: string;
        hasClientSecret?: boolean;
      };
    },
    flags: { signedIn: boolean; projectCred: boolean; customCred: boolean },
  ) {
    return JSON.stringify([
      def.kind,
      def.profile?.revision ?? "",
      def.profile?.enabled !== false,
      def.managed?.revision ?? "",
      def.oauthClient?.clientId ?? "",
      def.oauthClient?.issuer ?? "",
      def.oauthClient?.tokenEndpoint ?? "",
      Boolean(def.oauthClient?.hasClientSecret),
      flags.signedIn,
      flags.projectCred,
      flags.customCred,
    ]);
  }

  private async recordCheck(
    cwd: string | undefined,
    name: string,
    check:
      | { checkedAt: number; toolCount: number; tools: string[] }
      | { checkedAt: number; failed: true; reason?: string },
  ) {
    const def = (await this.hub.inventory(cwd, true)).find((item) => item.name === name);
    if (!def) return;
    const credential = await this.hub.projectCredentialsFor(cwd, def);
    const projectCred = Boolean(credential && (!cwd || credential.scope === "project"));
    const customCred = Boolean(
      credential || (def.profile && Object.keys(def.headers ?? def.env ?? {}).length),
    );
    const signedIn =
      def.kind === "http" && (await this.hub.oauthSignedIn(this.hub.oauthServerRef(def, cwd)));
    const key = this.checkKey(cwd, name);
    this.lastChecks.delete(key);
    this.lastChecks.set(key, {
      fingerprint: this.checkFingerprint(def, { signedIn, projectCred, customCred }),
      check,
    });
    if (this.lastChecks.size > 256) this.lastChecks.delete(this.lastChecks.keys().next().value!);
  }

  /** Policy, corrupt flag and the hub-hosted names that may be listed under `direct`. */
  private async loadingGet(input: Record<string, unknown>) {
    const cwd = typeof input.cwd === "string" && input.cwd ? input.cwd : undefined;
    const { corrupt, ...policy } = await readLoadingPolicy(this.hub.dataDir);
    const inventory = await this.hub.inventory(cwd, true);
    const signedIn = new Set<string>();
    /** Connections the Hub reaches itself; the rest still use a provider's own connection. */
    const hosted = new Set<string>();
    const projectCredentials = new Set<string>();
    const customCredentials = new Set<string>();
    const projectConnections = new Set<string>();
    for (const def of inventory) {
      if (def.profile?.enabled === false) continue;
      if (await this.hub.hubConnects(def, cwd)) hosted.add(def.name);
      const credential = await this.hub.projectCredentialsFor(cwd, def);
      if (credential) {
        customCredentials.add(def.name);
        if (!cwd || credential.scope === "project") projectCredentials.add(def.name);
      }
      if (cwd && (credential?.scope === "project" || (await this.hub.oauthProjectScoped(def, cwd))))
        projectConnections.add(def.name);
      if (def.kind === "http" && (await this.hub.oauthSignedIn(this.hub.oauthServerRef(def, cwd))))
        signedIn.add(def.name);
    }
    // Every hosted connection can be wired into sessions: the Hub serves it under its own
    // address, so launch details and credentials stay on the Host.
    const servers = inventory
      .filter((def) => hosted.has(def.name) && !isLegacyControlClient(def))
      .map((def) => def.name)
      .sort((a, b) => a.localeCompare(b));
    // Secret-free view: command, args, env, url and headers are never copied.
    const hub = inventory
      .map((def) => ({
        name: def.name,
        kind: def.kind,
        source: def.source as string,
        sources: [...def.sources],
        aliases: def.aliases.map((alias) => ({
          provider: alias.provider,
          name: alias.name,
          ...(alias.scope ? { scope: alias.scope } : {}),
        })),
        signedIn: def.kind === "http" && signedIn.has(def.name),
        ...(def.oauthClient ? { oauthClient: def.oauthClient } : {}),
        ...(isLegacyControlClient(def) ? { gatewayClient: true } : {}),
        ...(def.managed ? { managed: def.managed } : {}),
        ...(def.profile
          ? {
              connectionScope:
                def.profile.scope === "project" || projectConnections.has(def.name)
                  ? "project"
                  : "user",
              ...(def.overridesGlobal ||
              (def.profile.scope === "user" && projectConnections.has(def.name))
                ? { overridesGlobal: true }
                : {}),
              ...(!def.managed
                ? {
                    imported: {
                      name: def.profile.id,
                      scope: def.profile.scope,
                      revision: def.profile.revision,
                      enabled: def.profile.enabled,
                      ...(def.profile.source ? { source: def.profile.source } : {}),
                    },
                  }
                : {}),
            }
          : {}),
        // Only a stdio connection owns a process whose sharing the owner can choose.
        ...(def.kind === "stdio" && def.profile
          ? { sharing: { choice: def.profile.sharing ?? null, effective: sharingOf(def) } }
          : {}),
        ...(cwd || def.managed || def.profile
          ? { projectCredentialsConfigured: projectCredentials.has(def.name) }
          : {}),
        ...(customCredentials.has(def.name) ||
        (def.profile && Object.keys(def.headers ?? def.env ?? {}).length)
          ? { credentialsConfigured: true }
          : {}),
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
    const lastChecks: Record<
      string,
      | { checkedAt: number; toolCount: number; tools: string[] }
      | { checkedAt: number; failed: true; reason?: string }
    > = {};
    for (const def of inventory) {
      const key = this.checkKey(cwd, def.name);
      const recorded = this.lastChecks.get(key);
      if (!recorded) continue;
      const expected = this.checkFingerprint(def, {
        signedIn: def.kind === "http" && signedIn.has(def.name),
        projectCred: projectCredentials.has(def.name),
        customCred: Boolean(
          customCredentials.has(def.name) ||
          (def.profile && Object.keys(def.headers ?? def.env ?? {}).length),
        ),
      });
      if (recorded.fingerprint === expected) lastChecks[def.name] = recorded.check;
      else this.lastChecks.delete(key);
    }
    return {
      policy,
      corrupt: corrupt === true,
      servers,
      inventory: hub,
      discovery: await this.hub.discoveryStatus(cwd),
      nativeMcpMayLoad: [
        ...new Set(inventory.flatMap((def) => def.aliases.map((alias) => alias.provider))),
      ].filter((provider) =>
        ["cursor", "grok", "antigravity", "hermes", "oh-my-pi"].includes(provider),
      ),
      managedServers: true,
      connectionChecks: true,
      builtInSessions: await this.builtInSessions(cwd),
      ...(Object.keys(lastChecks).length ? { lastChecks } : {}),
    };
  }

  private async loadingSet(input: Record<string, unknown>) {
    const parsed = LOADING_SET_INPUT.safeParse(input);
    if (!parsed.success) throw new Error("Invalid MCP loading policy.");
    // Refuses while the stored file is corrupt unless the owner explicitly repairs it.
    const policy = await writeLoadingPolicy(
      this.hub.dataDir,
      { version: 1, mode: parsed.data.mode, direct: parsed.data.direct },
      parsed.data.expectedRevision,
      { repair: parsed.data.repair === true },
    );
    this.hub.resetPublications();
    return { policy, corrupt: false };
  }

  private async identity(token: string, group: McpGroup) {
    const o = this.options;
    const principal =
      group === "conversation"
        ? await o.conversationAccess.principalForToken(token)
        : group === "runtime-logs"
          ? await o.runtimeLogAccess.principalForToken(token)
          : await o.social.principalForToken(token);
    if (principal) return { principal, grant: undefined };
    const grant = await this.tokens.get(token);
    if (
      grant &&
      (grant.scopes[group]?.length || (group === "conversation" && grant.scopes.hub?.length))
    )
      return { principal: undefined, grant };
    return undefined;
  }

  private async hubCatalog(
    identities: ReadonlyMap<McpGroup, Awaited<ReturnType<McpHttp["identity"]>>>,
    indexId?: string,
    includeExternal = true,
  ) {
    const conversation = identities.get("conversation");
    const principal = conversation?.principal;
    const sessionId = principal?.kind === "session" ? principal.sessionId : undefined;
    const session = sessionId
      ? (await this.options.store.session(sessionId).catch(() => undefined))?.session
      : undefined;
    const roleSession = [...identities.values()].find(
      (identity) => identity?.principal?.kind === "session",
    )?.principal;
    const role: AgentRole =
      roleSession?.kind === "session" && roleSession.sessionId
        ? await this.options.agentRole(roleSession.sessionId)
        : "owner";
    const profile = crewToolProfileOf(session?.modelSettings);
    const devicesEnabled = !sessionId || (await readAgentDevicesEnabled(this.options.store));
    const catalog = [...identities].flatMap(([group, identity]) => {
      if (!identity) return [];
      const entries = identity.grant
        ? externalMcpCatalog(group, identity.grant)
        : staticMcpCatalog(group, principal?.kind === "session");
      return createManagedToolCatalog(
        group,
        entries.filter((entry) => {
          const { action } = entry;
          if (hubInternalActions.has(action) || isExternalMcpTool(action)) return false;
          if (group !== "conversation") return true;
          if (!devicesEnabled && action.startsWith("devices.")) return false;
          if (principal?.kind === "assistant-thread") return assistantThreadToolAllowed(action);
          return (
            !isRoomOnlyConversationAction(action) &&
            agentToolAllowed(action, role) &&
            crewToolAllowed(profile, action)
          );
        }),
      ).filter(
        (tool) =>
          role !== "advisor" ||
          isPassiveManagedTool(tool) ||
          tool.id === "conversation:agents.send",
      );
    });
    const grant = conversation?.grant;
    let context: ExternalMcpContext | undefined;
    const projectId = principal?.projectId ?? grant?.projectId ?? roleSession?.projectId;
    if (
      includeExternal &&
      projectId &&
      ((sessionId && role !== "advisor" && crewToolAllowed(profile, "mcp.tools.call")) ||
        grant?.scopes.hub?.includes("read"))
    ) {
      context = {
        projectId,
        sessionId: sessionId ?? `external_${grant!.id}`,
        provider: principal?.provider,
        cwd: (await this.options.store.project(projectId)).cwd,
        modelSettings: session?.modelSettings,
        runtimeMode: session?.runtimeMode,
        wiredServerNames: principal ? (sessionHubLaunch(principal)?.wiredServers ?? []) : [],
      };
    }
    const external = context
      ? await hubGatewayTools(this.hub).managedCatalog(context, !!grant, indexId)
      : { tools: [], connections: [] };
    if (indexId && !context)
      throw new Error("Unknown MCP connection. Use conversation_tools_search.");
    return { tools: [...catalog, ...external.tools], connections: external.connections, projectId };
  }

  async handle(
    request: IncomingMessage,
    response: ServerResponse,
    server: Server,
  ): Promise<boolean> {
    // Do not parse or consume unrelated routes, including existing stdio /rpc calls.
    if (!/^\/mcp(?:[/?]|$)/.test(request.url ?? "")) return false;
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("Content-Type", "application/json");
    const reject = (status: number, message: string) => {
      response.writeHead(status).end(JSON.stringify({ error: message }));
      request.resume();
      return true;
    };
    const address = server.address();
    // Even an accidentally wildcard-bound or LAN-forwarded host must not expose MCP.
    if (
      !address ||
      typeof address === "string" ||
      address.address !== "127.0.0.1" ||
      request.socket.localAddress !== "127.0.0.1" ||
      request.socket.remoteAddress !== "127.0.0.1" ||
      request.headers.host !== `127.0.0.1:${address.port}` ||
      (request.headers.origin !== undefined &&
        request.headers.origin !== `http://127.0.0.1:${address.port}`)
    )
      return reject(403, "Unsupported MCP host or origin.");
    let url: URL;
    try {
      url = new URL(request.url!, `http://127.0.0.1:${address.port}`);
    } catch {
      return reject(400, "Invalid MCP route.");
    }
    // Hubbed inherited servers authorize with the session token only, never external tokens.
    if (url.pathname.startsWith(EXT_ROUTE_PREFIX)) {
      const name = url.pathname.slice(EXT_ROUTE_PREFIX.length);
      return await this.ext.handle(request, response, name, (token, params) =>
        this.wiredHttpTool(token, name, params),
      );
    }
    const pathGroup = url.pathname === "/mcp" ? undefined : url.pathname.slice(5);
    const queryGroup = url.searchParams.get("scope") ?? undefined;
    if (
      [...url.searchParams.keys()].some((key) => key !== "scope") ||
      url.searchParams.getAll("scope").length > 1 ||
      (pathGroup && queryGroup && pathGroup !== queryGroup)
    )
      return reject(
        400,
        "Only one tool group scope is accepted; credentials belong in Authorization.",
      );
    const selected = pathGroup ?? queryGroup;
    if (selected && !(MCP_GROUPS as readonly string[]).includes(selected))
      return reject(404, "Unknown MCP group.");
    const token = request.headers.authorization?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
    if (!token) {
      response.setHeader("X-Bycoda-Auth-Stage", "before-dispatch");
      return reject(401, "MCP credential required.");
    }
    const groups = selected ? [selected as McpGroup] : [...MCP_GROUPS];
    const groupIdentities = await Promise.all(
      groups.map(async (group) => await this.identity(token, group)),
    );
    const allowed = groups.filter((_group, index) => !!groupIdentities[index]);
    if (!allowed.length) {
      response.setHeader("X-Bycoda-Auth-Stage", "before-dispatch");
      return reject(401, "MCP credential is invalid, expired or outside this scope.");
    }
    if (request.method !== "POST") {
      response.setHeader("Allow", "POST");
      return reject(405, "MCP subscriptions and session deletion are not supported.");
    }
    if (!request.headers["content-type"]?.startsWith("application/json"))
      return reject(415, "JSON required.");
    const accept = request.headers.accept ?? "";
    if (!accept.includes("application/json") || !accept.includes("text/event-stream"))
      return reject(406, "Accept must include application/json and text/event-stream.");
    const protocol = request.headers["mcp-protocol-version"];
    if (protocol !== undefined && (typeof protocol !== "string" || !VERSIONS.includes(protocol)))
      return reject(400, "Unsupported MCP protocol version.");
    const maxBytes =
      allowed.includes("conversation") && (await this.identity(token, "conversation"))?.principal
        ? CONVERSATION_MAX_INPUT_BYTES
        : MAX_BYTES;
    if (Number(request.headers["content-length"] ?? 0) > maxBytes)
      return reject(413, "MCP request too large.");
    // Count only requests that passed cheap validation, per authenticated credential.
    const now = this.now();
    if (now - this.window.start >= 60_000) this.window = { ...this.window, start: now, count: 0 };
    if (now - this.lastTokenSweep >= 60_000 || now < this.lastTokenSweep) {
      this.lastTokenSweep = now;
      for (const [key, entry] of this.tokenWindows)
        if (entry.active === 0 && now - entry.start >= 60_000) this.tokenWindows.delete(key);
    }
    const tokenKey = createHash("sha256").update(token).digest("hex");
    let tokenWindow = this.tokenWindows.get(tokenKey);
    if (!tokenWindow)
      this.tokenWindows.set(tokenKey, (tokenWindow = { start: now, count: 0, active: 0 }));
    else if (now - tokenWindow.start >= 60_000) {
      tokenWindow.start = now;
      tokenWindow.count = 0;
    }
    const tokenExceeded = ++tokenWindow.count > 240;
    const globalExceeded = ++this.window.count > 1200;
    if (tokenExceeded || tokenWindow.active >= 16 || globalExceeded || this.window.active >= 64) {
      const wait = Math.max(
        tokenExceeded ? tokenWindow.start + 60_000 - now : 0,
        globalExceeded ? this.window.start + 60_000 - now : 0,
        1000,
      );
      response.setHeader("Retry-After", String(Math.ceil(wait / 1000)));
      return reject(429, "MCP request limit exceeded.");
    }
    const ownedWindow = tokenWindow;
    this.window.active++;
    ownedWindow.active++;
    let id: string | number | null = null;
    try {
      const raw = await new Promise<Buffer | undefined>((resolve, rejectRead) => {
        let bytes = 0;
        let oversized = false;
        const chunks: Buffer[] = [];
        request.on("data", (chunk: Buffer) => {
          if (oversized) return;
          bytes += chunk.length;
          if (bytes > maxBytes) {
            oversized = true;
            chunks.length = 0;
            resolve(undefined);
          } else chunks.push(chunk);
        });
        request.once("end", () => {
          if (!oversized) resolve(Buffer.concat(chunks));
        });
        request.once("error", rejectRead);
        request.once("aborted", () => rejectRead(new Error("Request aborted.")));
      });
      if (!raw) return reject(413, "MCP request too large.");
      let message: any;
      try {
        message = JSON.parse(raw.toString("utf8"));
      } catch {
        response.end(
          JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32700, message: "Invalid JSON." } }),
        );
        return true;
      }
      if (
        !message ||
        Array.isArray(message) ||
        message.jsonrpc !== "2.0" ||
        typeof message.method !== "string" ||
        (message.id !== undefined &&
          typeof message.id !== "string" &&
          typeof message.id !== "number")
      ) {
        response.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id,
            error: { code: -32600, message: "Invalid JSON-RPC request." },
          }),
        );
        return true;
      }
      id = message.id ?? null;
      // Recheck after the yielding body read, including revocation and expiry.
      const identities = new Map(
        await Promise.all(
          allowed.map(async (group) => [group, await this.identity(token, group)] as const),
        ),
      );
      const current = allowed.filter((group) => identities.get(group));
      if (!current.length) {
        response.setHeader("X-Bycoda-Auth-Stage", "before-dispatch");
        return reject(401, "MCP credential is invalid or revoked.");
      }
      if (message.id === undefined) {
        // Notifications never dispatch tools or mutations.
        response.writeHead(202).end();
        return true;
      }
      const routeTokens = new Map(current.map((group) => [group, token] as const));
      const source = identities.get("conversation")?.principal;
      const launch = source && sessionHubLaunch(source);
      if (
        (message.method === "tools/call" || message.method === "tools/list") &&
        launch &&
        source?.kind === "session"
      ) {
        const settings = (
          await this.options.store.session(source.sessionId!).catch(() => undefined)
        )?.session.modelSettings;
        if (!settings?.[DELEGATION_PARENT_KEY]) {
          for (const group of ["social", "runtime-logs"] as const) {
            const peerToken = await launch.tokenForGroup(group).catch(() => undefined);
            if (!peerToken || routeTokens.has(group)) continue;
            const peer = await this.identity(peerToken, group);
            if (
              peer?.principal?.kind !== "session" ||
              peer.principal.sessionId !== source.sessionId ||
              peer.principal.projectId !== source.projectId
            )
              continue;
            identities.set(group, peer);
            routeTokens.set(group, peerToken);
          }
        }
      }
      let result: unknown;
      if (message.method === "initialize") {
        const conversation = identities.get("conversation");
        result = {
          protocolVersion: VERSIONS.includes(message.params?.protocolVersion)
            ? message.params.protocolVersion
            : "2025-11-25",
          capabilities: { tools: {} },
          serverInfo: { name: selected ? `bycoda-${selected}` : "bycoda", version: "1.0.0" },
          ...mcpClientGuidance(
            {
              conversation: !!(
                conversation?.principal || conversation?.grant?.scopes.conversation?.length
              ),
              externalHub: !!conversation?.grant?.scopes.hub?.length,
              social: current.includes("social"),
              runtimeLogs: current.includes("runtime-logs"),
            },
            [...identities.values()].some((identity) => identity?.principal?.kind === "session"),
          ),
        };
      } else if (message.method === "ping") result = {};
      else if (message.method === "tools/list") {
        for (const [group, groupToken] of routeTokens)
          this.observeSessionGroup(group, identities.get(group)?.principal, groupToken);
        result = { tools: hubCoreTools() };
      } else if (message.method === "tools/call") {
        try {
          const name = message.params?.name;
          const raw = message.params?.arguments ?? {};
          if (!raw || typeof raw !== "object" || Array.isArray(raw))
            throw new Error("Tool arguments must be an object.");
          if (name === HUB_SEARCH) {
            const { tools, connections, projectId } = await this.hubCatalog(identities);
            const page = {
              ...searchHubTools(tools, raw as ToolSearchInput),
              ...pageHubConnections(connections, raw.connectionsCursor, raw.query),
            };
            result = await this.hubMetadata(page, projectId);
          } else if (name === HUB_DESCRIBE) {
            const args = raw as ToolDescribeInput;
            if (
              !Array.isArray(args.ids) ||
              args.ids.length < 1 ||
              args.ids.length > 4 ||
              args.ids.some((value) => typeof value !== "string" || value.length > 1024)
            )
              throw new Error("ids: expected 1 to 4 tool or connection IDs from search.");
            if (args.format !== undefined && args.format !== "json" && args.format !== "typescript")
              throw new Error('Invalid format. Expected "json" or "typescript".');
            const indexId = hubIndexesConnection(args) ? args.ids[0] : undefined;
            const { tools, connections, projectId } = await this.hubCatalog(identities, indexId);
            const connection = indexId && connections.find((entry) => entry.id === indexId);
            if (!connection && args.ids.some((id) => !tools.some((tool) => tool.id === id)))
              throw new Error("Unknown or unavailable tool ID. Use conversation_tools_search.");
            result = await this.hubMetadata(
              connection
                ? {
                    indexedConnection: connection,
                    ...searchHubTools(tools, {
                      group: "external",
                      family: connection.name,
                      cursor: args.cursor,
                    }),
                  }
                : describeManagedTools(tools, args),
              projectId,
            );
          } else if (name === HUB_CALL) {
            const call = hubCallArguments(raw);
            const { tools } = await this.hubCatalog(
              identities,
              undefined,
              call.id.startsWith("external:"),
            );
            const target = tools.find((tool) => tool.id === call.id);
            if (!target)
              throw new Error("Unknown or unavailable tool ID. Use conversation_tools_search.");
            const group = target.group === "external" ? "conversation" : target.group;
            const groupToken = routeTokens.get(group)!;
            const identity = await this.identity(groupToken, group);
            if (!identity) return reject(401, "MCP credential is invalid or revoked.");
            if (groupToken !== token && !(await this.identity(token, "conversation")))
              return reject(401, "MCP credential is invalid or revoked.");
            result = await this.dispatchHubAction(
              server,
              id!,
              group,
              groupToken,
              identity.grant,
              target,
              call,
              identity.principal?.kind === "session",
            );
            if (
              !(await this.identity(groupToken, group)) ||
              (groupToken !== token && !(await this.identity(token, "conversation")))
            )
              return reject(401, "MCP credential is invalid or revoked.");
            if ((result as { isError?: boolean })?.isError) {
              result = JSON.parse(
                JSON.stringify(result)
                  .replaceAll(token, "[credential redacted]")
                  .replaceAll(groupToken, "[credential redacted]"),
              );
            }
          } else throw new Error("Unknown tool. Use conversation_tools_search.");
          if (
            name !== HUB_CALL &&
            (
              await Promise.all(
                [...routeTokens].map(([group, groupToken]) => this.identity(groupToken, group)),
              )
            ).some((active) => !active)
          )
            return reject(401, "MCP credential is invalid or revoked.");
        } catch (error) {
          if (error instanceof RequestAuthorizationError)
            return reject(401, "MCP credential is invalid or revoked.");
          result = {
            isError: true,
            content: [{ type: "text", text: this.safeError(error, token) }],
          };
        }
      } else {
        response.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id,
            error: { code: -32601, message: "Unsupported MCP method." },
          }),
        );
        return true;
      }
      response.end(JSON.stringify({ jsonrpc: "2.0", id, result }));
    } catch (error) {
      if (error instanceof RequestAuthorizationError)
        return reject(401, "MCP credential is invalid or revoked.");
      if (!response.destroyed && !response.writableEnded)
        response.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id,
            error: { code: -32602, message: "Invalid MCP request." },
          }),
        );
    } finally {
      this.window.active--;
      ownedWindow.active--;
    }
    return true;
  }

  private async hubMetadata(value: unknown, projectId?: string) {
    const data =
      projectId && this.options.redactProjectResult
        ? await this.options.redactProjectResult(projectId, value)
        : value;
    const envelope = { untrusted: true, source: "bycoda-hub", data };
    return {
      structuredContent: envelope,
      content: [{ type: "text", text: JSON.stringify(envelope) }],
    };
  }

  private async dispatchHubAction(
    server: Server,
    rpcId: string | number,
    group: McpGroup,
    token: string,
    grant: McpGrant | undefined,
    target: ManagedTool,
    call: ReturnType<typeof hubCallArguments>,
    codingSession = false,
  ): Promise<unknown> {
    const { input, requestId, timeoutSeconds } = call;
    const action = target.external ? "mcp.tools.call" : target.action;
    const name = target.external ? "conversation_mcp_tools_call" : target.name;
    const args = target.external
      ? {
          server: target.external.server,
          tool: target.external.tool,
          arguments: input,
          requestId: requestId ?? randomUUID(),
          ...(timeoutSeconds === undefined ? {} : { timeoutSeconds }),
        }
      : input;
    // Reuse validation, image content, request IDs and error semantics in-process.
    const run =
      group === "conversation"
        ? runConversationMcp
        : group === "runtime-logs"
          ? runRuntimeLogsMcp
          : runSocialMcp;
    const message = {
      jsonrpc: "2.0",
      id: rpcId,
      method: "tools/call",
      params: { name, arguments: args },
    };
    let output = "";
    await run(
      Readable.from([JSON.stringify(message) + "\n"]),
      new Writable({
        write(chunk, _encoding, done) {
          output += chunk.toString();
          done();
        },
      }),
      async (validatedAction, validatedInput, adapterRequestId?: string | NodeJS.ProcessEnv) => {
        if (validatedAction !== action) throw new Error("Invalid Hub dispatch.");
        const callId = typeof adapterRequestId === "string" ? adapterRequestId : requestId;
        return grant
          ? await this.external(group, action, validatedInput, grant, token, callId)
          : await this.sessionRpc(server, token, group, action, validatedInput, callId);
      },
      group === "conversation" ? { internalAction: action, codingSession } : undefined,
    );
    const reply = JSON.parse(output);
    if (reply.error) throw new Error("Invalid MCP tool request.");
    return reply.result;
  }

  private safeError(error: unknown, token: string) {
    return (error instanceof Error ? error.message : "MCP tool failed.")
      .replaceAll(token, "[credential redacted]")
      .replace(/Bearer\s+\S+/gi, "Bearer [redacted]");
  }

  private async wiredHttpTool(token: string, name: string, params: unknown) {
    try {
      const call = params as { name?: unknown; arguments?: unknown } | undefined;
      const action = "mcp.tools.call";
      const input = {
        server: name,
        tool: call?.name,
        arguments: call?.arguments ?? {},
        requestId: randomUUID(),
      };
      validateConversationTool(action, input);
      const { conversationAccess, conversationDesktop, store } = this.options;
      const result = await store.db.withAuthorization(
        conversationAccess.authorization(token),
        async () => {
          const principal = await conversationAccess.principalForToken(token);
          if (principal?.kind !== "session") throw new Error("Session authority revoked.");
          const { session, projectId } = await store.session(principal.sessionId);
          if (projectId !== principal.projectId) throw new Error("Session authority revoked.");
          const project = await store.project(projectId);
          const authorized = async () => {
            const current = await conversationAccess.principalForToken(token);
            return (
              current?.kind === "session" &&
              current.sessionId === principal.sessionId &&
              current.projectId === principal.projectId &&
              current.provider === principal.provider
            );
          };
          return conversationExternalMcp(
            this.hub,
            () => hubGatewayTools(this.hub),
            conversationDesktop,
          ).call(action, input, {
            principal,
            cwd: project.cwd,
            modelSettings: session.modelSettings,
            runtimeMode: session.runtimeMode,
            authorized,
          });
        },
      );
      const response = formatExternalMcpResult(result);
      if (!response) throw new Error("Invalid MCP tool response.");
      return response;
    } catch (error) {
      return { isError: true, content: [{ type: "text", text: this.safeError(error, token) }] };
    }
  }

  private async sessionRpc(
    server: Server,
    token: string,
    group: McpGroup,
    action: string,
    input: Record<string, unknown>,
    requestId?: string,
  ) {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Host unavailable.");
    const method =
      group === "conversation"
        ? "conversation.tools.call"
        : group === "social"
          ? "social.tools.call"
          : "runtimeLogs.tools.call";
    const response = await fetch(`http://127.0.0.1:${address.port}/rpc`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        version: HOST_PROTOCOL_VERSION,
        environmentId: this.options.store.environmentId,
        method,
        params: { action, input, requestId },
      }),
      signal: AbortSignal.timeout(sessionRpcTimeoutMs(action)),
    });
    const body = (await response.json()) as { result?: unknown; error?: string };
    if (!response.ok || body.error) throw new Error(body.error ?? "Host tool failed.");
    return body.result;
  }

  private async external(
    group: McpGroup,
    action: string,
    input: Record<string, unknown>,
    grant: McpGrant,
    token: string,
    requestId?: string,
  ): Promise<unknown> {
    const o = this.options;
    const authorized = async () => !!(await this.tokens.get(token));
    if (!(await authorized())) throw new Error("External credential revoked.");
    return await o.store.db.withAuthorization(authorized, async () => {
      if (!externalMcpCatalog(group, grant).some((tool) => tool.action === action))
        throw new Error(
          group === "social" && externalOwnerActions.has(action)
            ? "Owner approval required. Submit the draft to the owner in bycoda."
            : "This tool requires a bycoda session, owner approval, or additional token scope.",
        );
      const project = await o.store.project(grant.projectId);
      if (allowsExternalHub(group, action, grant)) {
        validateConversationTool(action, input);
        const tools = hubGatewayTools(this.hub);
        const context = {
          sessionId: `external_${grant.id}`,
          projectId: project.id,
          cwd: project.cwd,
        };
        const query = input.query as string | undefined;
        const server = String(input.server);
        const tool = input.tool as string | undefined;
        const result = await (async () => {
          if (action === "mcp.servers.list") return await tools.list(context, { query });
          if (action === "mcp.servers.describe")
            return await tools.describe(context, { server, tool, query });
          if (!tool || (await tools.classify(context, server, tool)) !== "read")
            throw new Error("This MCP tool requires a bycoda session and owner approval.");
          if (!(await authorized())) throw new Error("External credential revoked.");
          return await tools.call(context, {
            server,
            tool,
            arguments: input.arguments as Record<string, unknown>,
            requestId: String(input.requestId),
            timeoutSeconds: input.timeoutSeconds as number | undefined,
          });
        })();
        if (!(await authorized())) throw new Error("External credential revoked.");
        return { untrusted: true, source: "mcp-server", data: result };
      }
      if (
        group === "conversation" &&
        ["tools.search", "tools.describe", "tools.status"].includes(action)
      )
        return managedDiscoveryResult(action, input, managedMcpCatalog(grant));
      if (group === "social") {
        // External tokens never consume active-rule send authority. Exact owner
        // approval continues to be managed by the existing SocialService.
        if (
          ["replies.send", "messages.send", "comments.send", "campaigns.schedule"].includes(action)
        )
          throw new Error("Owner approval required. Submit the draft to the owner in bycoda.");
        const normalized = normalizeSocialToolRequest(input, requestId);
        return await o.social.call(
          {
            kind: "external",
            actorId: `external:${grant.id}`,
            projectId: project.id,
            provider: "external",
          },
          action,
          normalized.input,
          normalized.requestId,
        );
      }
      const principal = {
        kind: "session" as const,
        projectId: project.id,
        sessionId: `external_${grant.id}`,
        provider: "external",
      };
      if (group === "runtime-logs" || action === "logs.read" || action === "logs.sources") {
        const logAction = action.replace(/^logs\./, "");
        const query = runtimeLogToolQuery(logAction, input, principal);
        o.refreshLogSources();
        return logAction === "read" ? o.runtimeLogs.read(query) : o.runtimeLogs.sources(query);
      }
      validateConversationTool(action, input);
      if (action === "tools.list")
        return {
          environmentId: o.store.environmentId,
          projectId: project.id,
          tools: externalMcpCatalog("conversation", grant),
        };
      if (action === "sessions.list") {
        const sessions = agentSessionRows((await o.projectSessions(project.id)).list);
        const result = {
          cwd: project.cwd,
          sessions: await Promise.all(
            sessions.map(async (session) => {
              const locator = await o.sessionReference(session.id);
              return {
                ...session,
                ...(locator ? localSessionLinkFields(locator, session.title) : {}),
              };
            }),
          ),
        };
        if (!(await authorized())) throw new Error("External credential revoked.");
        return result;
      }
      if (action === "sessions.read") {
        // Use the shared host/desktop catalog to prove project membership before reading.
        const sessions = (await o.projectSessions(project.id)).list;
        if (!sessions.some((session) => session.id === input.sessionId))
          throw new Error("Conversation is not in this project.");
        const snapshot = await o.social.sessionIdentity(String(input.sessionId));
        if (snapshot.projectId !== project.id)
          throw new Error("Conversation is not in this project.");
        const result = sessionConversationPage(
          { ...snapshot.session, busy: snapshot.status === "running" },
          input,
          await o.sessionReference(snapshot.session.id),
        );
        if (!(await authorized())) throw new Error("External credential revoked.");
        return result;
      }
      if (/^(notes|automations|inbox)\./.test(action)) {
        // Automation defaults and native approval routing belong to an actual session.
        if (
          action === "automations.create" ||
          action === "inbox.list" ||
          ["inbox.comment", "inbox.review", "inbox.prAction"].includes(action)
        )
          throw new Error("A bycoda session and owner approval are required for this operation.");
        return await o.conversationWorkspace.call(
          action as Parameters<ConversationWorkspaceTools["call"]>[0],
          input,
          principal,
          {} as Session,
          authorized,
        );
      }
      // UI, terminal, browser, device and task execution APIs are session-owned.
      // Never fabricate a session to gain their runtime/approval context.
      throw new Error(
        "This tool requires an active bycoda session; external project tokens have no session context.",
      );
    });
  }
}
