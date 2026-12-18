import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { HostSessionSummary } from "../../src/features/connections/model/protocol";
import type { LocalSessionLocator } from "../../src/features/sessions/model/localSessionReference";
import type { AgentQuotaCapabilities } from "../delegation/service";
import type { AgentRole } from "../delegation/tools";
import type { RuntimeLogAccess } from "../execution/runtime-log-tools";
import type { RuntimeLogsService } from "../execution/runtime-logs";
import type { conversationExternalMcp } from "../conversation/conversation-external-mcp-tools";
import type { ConversationWorkspaceTools } from "../conversation/conversation-workspace-tools";
import type { SocialService } from "../social/social";
import type { HostStore } from "../store";
import { McpTokens } from "./mcp-tokens";
import { EXT_ROUTE_PREFIX, ExternalMcpRoute } from "./hub/http";
import type { McpHub } from "./hub/hub";
import type { McpDelegation } from "./hub/approval-policy";
import { BuiltInMcpSessions } from "./http/built-in-sessions";
import { McpGrantScope } from "./http/grant-scope";
import { McpJsonRpc } from "./http/json-rpc";
import { McpOwnerRpc } from "./http/owner-rpc";
import {
  directLoopbackOrigin,
  isMcpRoute,
  loopbackMcpUrl,
  mcpReject,
  mcpRequestAbort,
  McpRequestGate,
  mcpUrl,
  remoteMcpOrigin,
  REMOTE_MCP_LIMITS,
  type McpReject,
} from "./http/request-gate";
import { McpToolCalls } from "./http/tool-calls";
import { resourcePath } from "./oauth-server/scopes";
import { isOAuthRoute, McpOAuthServer, type OAuthRealm } from "./oauth-server/server";

/** The owner's remote MCP setting and the public origins it admits (the Host's tunnels). */
export type RemoteMcpAccess = {
  allowsRemoteMcp(): boolean;
  setRemoteMcp(input: Record<string, unknown>): Promise<{ remoteMcp: boolean }>;
  /** Live public https origins while the setting is on; empty while off. */
  remoteMcpOrigins(): string[];
};

export type McpHttpOptions = {
  store: HostStore;
  social: SocialService;
  conversationAccess: RuntimeLogAccess;
  conversationDesktop: Parameters<typeof conversationExternalMcp>[2];
  delegateModelCount?: (caller: { sessionId: string; projectId: string }) => Promise<number>;
  agentCapabilities?: (caller: {
    sessionId: string;
    projectId: string;
  }) => Promise<AgentQuotaCapabilities>;
  agentRole: (sessionId: string) => Promise<AgentRole>;
  /** The Host's one delegation reading (`ConversationDelegation.mcpDelegation`). */
  mcpDelegation: (
    sessionId: string,
    settings?: Readonly<Record<string, string>>,
  ) => Promise<McpDelegation | undefined>;
  redactProjectResult?: <T>(projectId: string, value: T) => Promise<T>;
  runtimeLogAccess: RuntimeLogAccess;
  runtimeLogs: RuntimeLogsService;
  refreshLogSources: () => void;
  conversationWorkspace: ConversationWorkspaceTools;
  projectSessions: (id: string) => Promise<{ list: HostSessionSummary[] }>;
  sessionReference: (id: string) => Promise<LocalSessionLocator | undefined>;
  hub: McpHub;
  /** Tells the owner's phones that a consent page now shows its match code. */
  notifyMcpConsent?: (consentId: string) => void;
  /** Without it, MCP and the authorization server serve this computer only. */
  remote?: RemoteMcpAccess;
};

/** Stateless Streamable HTTP: JSON responses, no SSE subscription or MCP session IDs.
 * Session clients traverse the unmodified stdio RPC dispatch; external clients use
 * the same project services without impersonating a bycoda session or owner.
 */
export class McpHttp {
  readonly tokens: McpTokens;
  readonly hub: McpHub;
  readonly oauth: McpOAuthServer;
  private readonly gate: McpRequestGate;
  private readonly remoteGate: McpRequestGate;
  private readonly remote: RemoteMcpAccess | undefined;
  private readonly scope: McpGrantScope;
  private readonly calls: McpToolCalls;
  private readonly jsonRpc: McpJsonRpc;
  private readonly owner: McpOwnerRpc;
  private readonly ext: ExternalMcpRoute;

  constructor(options: McpHttpOptions, now = Date.now) {
    this.oauth = new McpOAuthServer(options.store, now, options.notifyMcpConsent);
    this.tokens = new McpTokens(options.store, now, (token) => this.oauth.tokens.resolve(token));
    this.hub = options.hub;
    const redact = options.redactProjectResult;
    if (redact)
      this.hub.setDiscoveryRedactor(async (cwd, value) => {
        const project = (await options.store.projects()).find((item) => item.cwd === cwd);
        return project ? await redact(project.id, value) : value;
      });
    this.gate = new McpRequestGate(now);
    this.remoteGate = new McpRequestGate(now, REMOTE_MCP_LIMITS);
    this.remote = options.remote;
    this.scope = new McpGrantScope(options, this.tokens);
    this.calls = new McpToolCalls(options, this.tokens);
    const builtIn = new BuiltInMcpSessions(options, this.scope, now);
    this.jsonRpc = new McpJsonRpc(options, this.scope, this.calls, builtIn);
    this.owner = new McpOwnerRpc(options, this.tokens, builtIn, now, this.oauth);
    this.ext = new ExternalMcpRoute(
      options.hub,
      {
        principalForToken: (token) => options.conversationAccess.principalForToken(token),
        projectCwd: async (projectId) =>
          (await options.store.project(projectId).catch(() => undefined))?.cwd,
        allowServer: (sessionId, projectId, name, principal) =>
          this.scope.allowServer(sessionId, projectId, name, principal),
      },
      now,
    );
  }

  /** Registered after the ordinary owner RPC authentication and protocol checks. */
  async rpc(
    method: unknown,
    input: Record<string, unknown>,
    token: string,
    response: ServerResponse,
    peerAddress?: string,
  ): Promise<Awaited<boolean>> {
    return await this.owner.rpc(method, input, token, response, peerAddress);
  }

  async handle(
    request: IncomingMessage,
    response: ServerResponse,
    server: Server,
    signal?: AbortSignal,
  ): Promise<boolean> {
    const oauthRoute = isOAuthRoute(request.url);
    if (!oauthRoute && !isMcpRoute(request.url)) return false;
    // The owner's setting and live tunnels are read per request: turning it off refuses the next one.
    const remoteAccess = this.remote;
    const remote = remoteAccess
      ? remoteMcpOrigin(request, () => remoteAccess.remoteMcpOrigins())
      : undefined;
    if (oauthRoute) {
      const local = directLoopbackOrigin(request, server);
      const realm: OAuthRealm | undefined = remote
        ? { issuer: remote, remote: true }
        : local
          ? { issuer: local, remote: false }
          : undefined;
      await this.oauth.handle(request, response, realm);
      return true;
    }
    const reject = mcpReject(request, response);
    if (remote) return await this.remoteMcp(request, response, server, remote, reject, signal);
    const url = loopbackMcpUrl(request, server, reject);
    if (url === true) return true;
    // Hubbed inherited servers authorize with the session token only, never external tokens.
    if (url.pathname.startsWith(EXT_ROUTE_PREFIX)) {
      const name = url.pathname.slice(EXT_ROUTE_PREFIX.length);
      const requestAbort = mcpRequestAbort(response, signal);
      try {
        return await this.ext.handle(
          request,
          response,
          name,
          (token, params, callSignal) =>
            this.calls.wired(
              token,
              name,
              params,
              AbortSignal.any([requestAbort.signal, callSignal]),
            ),
          (token, tools) => this.calls.wiredTools(token, name, tools),
        );
      } finally {
        requestAbort.dispose();
      }
    }
    const admission = await this.gate.admit(
      request,
      response,
      url,
      reject,
      (token, group) => this.scope.identity(token, group),
      { issuer: url.origin, remote: false },
    );
    if (admission === true) return true;
    return await this.jsonRpc.handle(request, response, server, admission, reject, signal);
  }

  /**
   * A request through the tunnel ingress for the configured public origin: the group routes
   * only (never the wired `/mcp/ext` servers), OAuth tokens bound to that origin only, and the
   * smaller remote limits.
   */
  private async remoteMcp(
    request: IncomingMessage,
    response: ServerResponse,
    server: Server,
    origin: string,
    reject: McpReject,
    signal?: AbortSignal,
  ): Promise<true> {
    const url = mcpUrl(request, origin, reject);
    if (url === true) return true;
    if (!resourcePath(url.pathname)) return reject(404, "Unknown MCP route.");
    const admission = await this.remoteGate.admit(
      request,
      response,
      url,
      reject,
      (token, group) => this.scope.identity(token, group),
      { issuer: origin, remote: true },
    );
    if (admission === true) return true;
    return await this.jsonRpc.handle(request, response, server, admission, reject, signal);
  }
}
