import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { HostSessionSummary } from "../../src/features/connections/model/protocol";
import type { LocalSessionLocator } from "../../src/features/sessions/model/localSessionReference";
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
import { BuiltInMcpSessions } from "./http/built-in-sessions";
import { McpGrantScope } from "./http/grant-scope";
import { McpJsonRpc } from "./http/json-rpc";
import { McpOwnerRpc } from "./http/owner-rpc";
import {
  directLoopbackOrigin,
  isMcpRoute,
  loopbackMcpUrl,
  mcpReject,
  McpRequestGate,
} from "./http/request-gate";
import { McpToolCalls } from "./http/tool-calls";
import { isOAuthRoute, McpOAuthServer } from "./oauth-server/server";

export type McpHttpOptions = {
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
  /** Tells the owner's phones that a consent page now shows its match code. */
  notifyMcpConsent?: (consentId: string) => void;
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
  ): Promise<boolean> {
    // This phase serves the authorization server to this computer only (loopback issuer).
    if (isOAuthRoute(request.url)) {
      await this.oauth.handle(request, response, directLoopbackOrigin(request, server));
      return true;
    }
    if (!isMcpRoute(request.url)) return false;
    const reject = mcpReject(request, response);
    const url = loopbackMcpUrl(request, server, reject);
    if (url === true) return true;
    // Hubbed inherited servers authorize with the session token only, never external tokens.
    if (url.pathname.startsWith(EXT_ROUTE_PREFIX)) {
      const name = url.pathname.slice(EXT_ROUTE_PREFIX.length);
      return await this.ext.handle(request, response, name, (token, params) =>
        this.calls.wired(token, name, params),
      );
    }
    const admission = await this.gate.admit(
      request,
      response,
      url,
      reject,
      (token, group) => this.scope.identity(token, group),
      url.origin,
    );
    if (admission === true) return true;
    return await this.jsonRpc.handle(request, response, server, admission, reject);
  }
}
