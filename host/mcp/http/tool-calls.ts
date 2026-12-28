import { randomUUID } from "node:crypto";
import { compactBywireResult } from "./bywire-result";
import { compactBywireCall } from "./bywire-call-result";
import type { BywireParsedRequest } from "./bywire";
import { BYWIRE_RESOURCE_TOOL_PREFIX } from "../../../src/shared/model/bycoda-tool-guidance";
import { mcpOperationId } from "../../../src/shared/model/host-contracts/mcp-apps";
import type { Server } from "node:http";
import { Readable, Writable } from "node:stream";
import { HOST_PROTOCOL_VERSION } from "../../../src/features/connections/model/protocol";
import { sessionConversationPage } from "../../../src/features/agent-app/model/sessionConversation";
import type { Session } from "../../../src/features/sessions/model/session";
import { localSessionLinkFields } from "../../../src/features/sessions/model/localSessionReference";
import type { HubCall, ManagedTool } from "../../conversation/tool-management";
import {
  validateConversationTool,
  runConversationMcp,
} from "../../conversation/conversation-tools";
import { runtimeLogToolQuery, runRuntimeLogsMcp } from "../../execution/runtime-log-tools";
import { runSocialMcp, normalizeSocialToolRequest } from "../../social/social-tools";
import {
  conversationExternalMcp,
  formatExternalMcpResult,
  type ExternalMcpCallContext,
} from "../../conversation/conversation-external-mcp-tools";
import { managedProvider } from "../../conversation/managed-integrations";
import type { ConversationWorkspaceTools } from "../../conversation/conversation-workspace-tools";
import { RequestAuthorizationError } from "../../store-db";
import { agentSessionRows } from "../../sessions/agent-session-rows";
import { executePlan } from "../hub/execution-plan";
import { hubGatewayTools } from "../hub/external-tools";
import { untrustedRepoServerMessage } from "../hub/mcp-primitives";
import type { McpGrant, McpGroup, McpTokens } from "../mcp-tokens";
import type { McpHttpOptions } from "../mcp-http";
import {
  allowsExternalHub,
  externalMcpCatalog,
  externalOwnerActions,
  managedDiscoveryResult,
  managedMcpCatalog,
} from "./grant-scope";
import { combineAbortSignals } from "./request-gate";

type ExternalMcpCallContextWithSignal = ExternalMcpCallContext & { signal?: AbortSignal };

function abortError(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new Error("MCP request cancelled.");
}

/** Deadline chain, innermost first: logs.wait 240 s < this Host relay < the Rust relay
 * (session_tools_bridge.rs, 250 s) and the stdio proxy (mcp-proxy.ts, 250 s) < the provider's
 * MCP tool deadline (300 s, conversationToolsBridge.ts). */
const SESSION_RPC_TIMEOUT_MS = 120_000;
const LOG_WAIT_RPC_TIMEOUT_MS = 245_000;
/** Wait and owner-approval actions can run up to the 240 s wait/desktop-relay deadline. */
const OWNER_WAIT_ACTIONS = new Set([
  "agents.wait",
  "browser.recording.stop",
  "devices.boot",
  "devices.open",
  "liveStream.obsStream",
  "logs.wait",
  "sessionMail.search",
  "sessionMail.read",
  "mcp.apply",
  "mcp.setEnabled",
  "mcp.workflow",
  "mcp.messages",
  "owner.run",
  "secrets.request",
  "servers.ssh.execute",
  "sessions.wait",
  "tasks.delete",
  "tasks.notes.resolve",
  "tasks.transfer",
]);
export const sessionRpcTimeoutMs = (action: string): number =>
  OWNER_WAIT_ACTIONS.has(action) ? LOG_WAIT_RPC_TIMEOUT_MS : SESSION_RPC_TIMEOUT_MS;

export function safeMcpError(error: unknown, token: string) {
  return (error instanceof Error ? error.message : "MCP tool failed.")
    .replaceAll(token, "[credential redacted]")
    .replace(/Bearer\s+\S+/gi, "Bearer [redacted]");
}

/** Runs granted tools: Hub dispatch, wired `/mcp/ext` calls, the session relay and external grants. */
export class McpToolCalls {
  constructor(
    private readonly options: McpHttpOptions,
    private readonly tokens: McpTokens,
  ) {}

  async dispatch(
    server: Server,
    rpcId: string | number,
    group: McpGroup,
    token: string,
    grant: McpGrant | undefined,
    target: ManagedTool,
    call: HubCall,
    codingSession = false,
    signal?: AbortSignal,
    presentation?: "bywire",
  ): Promise<unknown> {
    if (signal?.aborted) throw abortError(signal);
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
      : // An agent may still hold the id of a project that was merged into another one.
        this.options.store.currentProjectIds(input);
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
      async (
        validatedAction,
        validatedInput,
        adapterRequestId?: string | NodeJS.ProcessEnv,
        _fetcher?: typeof fetch | NodeJS.ProcessEnv,
        callCancel?: AbortSignal | typeof fetch,
        socialCancel?: AbortSignal,
      ) => {
        if (validatedAction !== action) throw new Error("Invalid Hub dispatch.");
        const callId = typeof adapterRequestId === "string" ? adapterRequestId : requestId;
        const effectiveSignal = combineAbortSignals(
          signal,
          callCancel instanceof AbortSignal ? callCancel : undefined,
          socialCancel instanceof AbortSignal ? socialCancel : undefined,
        );
        const result = grant
          ? await this.external(
              group,
              action,
              validatedInput,
              grant,
              token,
              callId,
              effectiveSignal,
            )
          : await this.sessionRpc(
              server,
              token,
              group,
              action,
              validatedInput,
              callId,
              effectiveSignal,
            );
        // Keep the trust envelope intact for both text and structured MCP clients.
        if (
          presentation === "bywire" &&
          (action === "mcp.execute" || action === "mcp.tools.call") &&
          result &&
          typeof result === "object" &&
          "untrusted" in result &&
          result.untrusted === true &&
          "data" in result
        )
          return {
            ...result,
            data:
              action === "mcp.execute"
                ? compactBywireResult(result.data)
                : compactBywireCall(result.data),
          };
        return result;
      },
      group === "conversation" ? { internalAction: action, codingSession, signal } : undefined,
    );
    if (signal?.aborted) throw abortError(signal);
    if (!output) throw new Error("MCP request cancelled.");
    const reply = JSON.parse(output);
    if (reply.error) throw new Error("Invalid MCP tool request.");
    return reply.result;
  }

  /** A `tools/call` on a wired `/mcp/ext` server, authorized with the session token only. */
  async wired(token: string, name: string, params: unknown, signal?: AbortSignal) {
    try {
      const call = params as { name?: unknown; arguments?: unknown; _meta?: unknown } | undefined;
      const requestId = mcpOperationId(call?._meta);
      if (requestId === null) throw new Error("Invalid bycoda.dev/requestId.");
      const action = "mcp.tools.call";
      const input = {
        server: name,
        tool: call?.name,
        arguments: call?.arguments ?? {},
        requestId: requestId ?? randomUUID(),
      };
      validateConversationTool(action, input);
      const { conversationAccess, conversationDesktop, store, hub, mcpDelegation } = this.options;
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
          const callSignal = combineAbortSignals(
            signal,
            conversationAccess.revocationSignal?.(token),
          );
          const callContext: ExternalMcpCallContextWithSignal = {
            principal,
            cwd: project.cwd,
            modelSettings: session.modelSettings,
            runtimeMode: session.runtimeMode,
            authorized,
            route: "wired",
            unkeyedWired: requestId === undefined,
            parentSession: async (id) => {
              const parent = await store.session(id);
              // A parent is always in the child's project; anything else bounds the child.
              if (parent.projectId !== projectId) return undefined;
              return { runtimeMode: parent.session.runtimeMode, title: parent.session.title };
            },
            delegation: () => mcpDelegation(principal.sessionId, session.modelSettings),
            ...(callSignal ? { signal: callSignal } : {}),
          };
          return conversationExternalMcp(hub, () => hubGatewayTools(hub), conversationDesktop).call(
            action,
            input,
            callContext,
          );
        },
      );
      const response = formatExternalMcpResult(result);
      if (!response) throw new Error("Invalid MCP tool response.");
      return response;
    } catch (error) {
      return { isError: true, content: [{ type: "text", text: safeMcpError(error, token) }] };
    }
  }

  /**
   * A wired `/mcp/ext` `tools/list` page for this session. An advisor or another read-only child
   * sees only the tools its calls may reach, classified like the gateway catalog (trusted, pinned
   * read annotations); everyone else sees the server's list unchanged.
   */
  async wiredTools(token: string, name: string, tools: unknown[]): Promise<unknown[]> {
    const { conversationAccess, store, hub, mcpDelegation } = this.options;
    return await store.db.withAuthorization(conversationAccess.authorization(token), async () => {
      const principal = await conversationAccess.principalForToken(token);
      if (principal?.kind !== "session") throw new Error("Session authority revoked.");
      const { session, projectId } = await store.session(principal.sessionId);
      if (projectId !== principal.projectId) throw new Error("Session authority revoked.");
      const delegation = await mcpDelegation(principal.sessionId, session.modelSettings);
      if (!delegation?.readOnly) return tools;
      const ctx = {
        sessionId: principal.sessionId,
        projectId,
        provider: principal.provider,
        cwd: (await store.project(projectId)).cwd,
        modelSettings: session.modelSettings,
      };
      const gateway = hubGatewayTools(hub);
      const access = await Promise.all(
        tools.map(async (tool) => {
          const toolName = (tool as { name?: unknown } | null)?.name;
          return typeof toolName === "string"
            ? await gateway.classify(ctx, name, toolName).catch(() => "write")
            : "write";
        }),
      );
      return tools.filter((_, index) => access[index] === "read");
    });
  }

  private async sessionRpc(
    server: Server,
    token: string,
    group: McpGroup,
    action: string,
    input: Record<string, unknown>,
    requestId?: string,
    signal?: AbortSignal,
  ) {
    if (signal?.aborted) throw abortError(signal);
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Host unavailable.");
    const method =
      group === "conversation"
        ? "conversation.tools.call"
        : group === "social"
          ? "social.tools.call"
          : "runtimeLogs.tools.call";
    const timeout = AbortSignal.timeout(sessionRpcTimeoutMs(action));
    const response = await fetch(`http://127.0.0.1:${address.port}/rpc`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        version: HOST_PROTOCOL_VERSION,
        environmentId: this.options.store.environmentId,
        method,
        params: { action, input, requestId },
      }),
      signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
    });
    const body = (await response.json()) as { result?: unknown; error?: string };
    if (!response.ok || body.error) throw new Error(body.error ?? "Host tool failed.");
    return body.result;
  }

  /** Runs a read-only ByWire execution plan for an external `hub:read` grant against external Hub tools only. */
  async externalBywirePlan(
    grant: McpGrant,
    token: string,
    planInput: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<unknown> {
    if (signal?.aborted) throw abortError(signal);
    if (!grant.scopes.hub?.includes("read"))
      throw new Error(
        "This tool requires a bycoda session, owner approval, or additional token scope.",
      );
    const o = this.options;
    const authorized = async () => !!(await this.tokens.get(token));
    if (!(await authorized())) throw new RequestAuthorizationError();
    return await o.store.db.withAuthorization(authorized, async () => {
      if (signal?.aborted) throw abortError(signal);
      validateConversationTool("mcp.execute", planInput);
      const project = await o.store.project(grant.projectId);
      const tools = hubGatewayTools(o.hub);
      const context = {
        sessionId: `external_${grant.id}`,
        projectId: project.id,
        cwd: project.cwd,
      };
      const sources = planInput.sources;
      const result = await executePlan(
        planInput,
        async ({ server, tool }, needsTypes) => {
          signal?.throwIfAborted();
          if (!(await authorized())) throw new RequestAuthorizationError();
          if (managedProvider(server))
            throw new Error("Managed integrations require a bycoda session.");
          if (tool.startsWith(BYWIRE_RESOURCE_TOOL_PREFIX)) {
            if ((await tools.serverAccess(context, server)) !== "read")
              throw new Error(untrustedRepoServerMessage(server));
            return { server, name: tool, description: "", access: "read" as const, signature: "" };
          }
          if (needsTypes) {
            const description = await tools.describe(context, { server, tool });
            if (!("access" in description) || description.access !== "read")
              throw new Error("MCP plans require trusted read-only tools.");
            return description;
          }
          if ((await tools.classify(context, server, tool)) !== "read")
            throw new Error("MCP plans require trusted read-only tools.");
        },
        async (
          { server, tool, arguments: args, requestId, timeoutSeconds, analysis },
          cachedOnly,
          stepSignal,
        ) => {
          stepSignal.throwIfAborted();
          if (!(await authorized())) throw new RequestAuthorizationError();
          if (managedProvider(server))
            throw new Error("Managed integrations require a bycoda session.");
          if (tool.startsWith(BYWIRE_RESOURCE_TOOL_PREFIX)) {
            return await tools.readResource(context, {
              server,
              uri: tool.slice(BYWIRE_RESOURCE_TOOL_PREFIX.length),
              readOnly: true,
              forPlan: true,
              ...(analysis ? { analysis } : {}),
              timeoutSeconds,
              signal: stepSignal,
            });
          }
          return await tools.call(context, {
            signal: stepSignal,
            ...(analysis ? { analysis } : {}),
            server,
            tool,
            arguments: args,
            requestId,
            cachedOnly,
            forPlan: true,
            continuation:
              !!planInput.program ||
              (Array.isArray(sources) &&
                !sources.some(
                  (source) => (source as { requestId?: string } | null)?.requestId === requestId,
                )),
            timeoutSeconds,
          });
        },
        signal,
      );
      if (!(await authorized())) throw new RequestAuthorizationError();
      const response = formatExternalMcpResult({
        untrusted: true,
        source: "mcp-server",
        data: compactBywireResult(result),
      });
      if (!response) throw new Error("Invalid MCP tool response.");
      return response;
    });
  }

  /** Runs a ByWire MCP resource or prompt request for either an external `hub:read` grant or a Bycoda session. */
  async bywirePrimitive(
    grant: McpGrant | undefined,
    token: string,
    request: Extract<BywireParsedRequest, { kind: "resource" | "prompt" }>,
    signal?: AbortSignal,
  ): Promise<unknown> {
    if (signal?.aborted) throw abortError(signal);
    const o = this.options;
    if (grant) {
      if (!grant.scopes.hub?.includes("read"))
        throw new Error(
          "This tool requires a bycoda session, owner approval, or additional token scope.",
        );
      const authorized = async () => !!(await this.tokens.get(token));
      if (!(await authorized())) throw new RequestAuthorizationError();
      return await o.store.db.withAuthorization(authorized, async () => {
        if (signal?.aborted) throw abortError(signal);
        if (managedProvider(request.server))
          throw new Error("Managed integrations require a bycoda session.");
        const project = await o.store.project(grant.projectId);
        const tools = hubGatewayTools(o.hub);
        const context = {
          sessionId: `external_${grant.id}`,
          projectId: project.id,
          cwd: project.cwd,
        };
        let payload: unknown;
        if (request.kind === "resource") {
          if (!request.uri) {
            const listed = await tools.listPrimitives(context, request.server, true);
            payload = {
              untrusted: true,
              source: "bycoda-hub",
              data: {
                server: listed.server,
                resources: listed.resources ?? [],
                resourceTemplates: listed.resourceTemplates ?? [],
              },
            };
          } else {
            const res = await tools.readResource(context, {
              server: request.server,
              uri: request.uri,
              readOnly: true,
              timeoutSeconds: request.timeoutSeconds,
              signal,
            });
            payload = {
              untrusted: true,
              source: "mcp-server",
              data: { server: request.server, uri: request.uri, ...res },
            };
          }
        } else if (!request.prompt) {
          const listed = await tools.listPrimitives(context, request.server, true);
          payload = {
            untrusted: true,
            source: "bycoda-hub",
            data: { server: listed.server, prompts: listed.prompts ?? [] },
          };
        } else {
          const promptResult = await tools.getPrompt(context, {
            server: request.server,
            name: request.prompt,
            arguments: request.arguments,
            readOnly: true,
            timeoutSeconds: request.timeoutSeconds,
            signal,
          });
          payload = { untrusted: true, source: "mcp-server", data: promptResult };
        }
        if (!(await authorized())) throw new RequestAuthorizationError();
        const formatted = formatExternalMcpResult(payload);
        if (!formatted) throw new Error("Invalid MCP tool response.");
        return formatted;
      });
    }

    const { conversationAccess, conversationDesktop, store, hub, mcpDelegation } = o;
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
        const callSignal = combineAbortSignals(
          signal,
          conversationAccess.revocationSignal?.(token),
        );
        const callContext: ExternalMcpCallContextWithSignal = {
          principal,
          cwd: project.cwd,
          modelSettings: session.modelSettings,
          runtimeMode: session.runtimeMode,
          authorized,
          route: "gateway",
          parentSession: async (id) => {
            const parent = await store.session(id);
            if (parent.projectId !== projectId) return undefined;
            return { runtimeMode: parent.session.runtimeMode, title: parent.session.title };
          },
          delegation: () => mcpDelegation(principal.sessionId, session.modelSettings),
          ...(callSignal ? { signal: callSignal } : {}),
        };
        return await conversationExternalMcp(
          hub,
          () => hubGatewayTools(hub),
          conversationDesktop,
        ).primitive(request, callContext);
      },
    );
    const formatted = formatExternalMcpResult(result);
    if (!formatted) throw new Error("Invalid MCP tool response.");
    return formatted;
  }

  /** External project grants reach project services and read-only Hub tools, never a session's. */
  private async external(
    group: McpGroup,
    action: string,
    input: Record<string, unknown>,
    grant: McpGrant,
    token: string,
    requestId?: string,
    signal?: AbortSignal,
  ): Promise<unknown> {
    if (signal?.aborted) throw abortError(signal);
    const o = this.options;
    const authorized = async () => !!(await this.tokens.get(token));
    if (!(await authorized())) throw new Error("External credential revoked.");
    return await o.store.db.withAuthorization(authorized, async () => {
      if (signal?.aborted) throw abortError(signal);
      if (!externalMcpCatalog(group, grant).some((tool) => tool.action === action))
        throw new Error(
          group === "social" && externalOwnerActions.has(action)
            ? "Owner approval required. Submit the draft to the owner in bycoda."
            : "This tool requires a bycoda session, owner approval, or additional token scope.",
        );
      const project = await o.store.project(grant.projectId);
      if (allowsExternalHub(group, action, grant)) {
        validateConversationTool(action, input);
        const tools = hubGatewayTools(o.hub);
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
            ...(signal ? { signal } : {}),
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
