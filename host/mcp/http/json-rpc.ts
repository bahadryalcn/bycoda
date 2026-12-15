import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import {
  hubIndexesConnection,
  mcpClientGuidance,
} from "../../../src/shared/model/bycoda-tool-guidance";
import { DELEGATION_PARENT_KEY } from "../../../src/shared/model/host-contracts/delegation";
import {
  searchHubTools,
  describeManagedTools,
  pageHubConnections,
  hubCoreTools,
  hubCallArguments,
  HUB_SEARCH,
  HUB_DESCRIBE,
  HUB_CALL,
  type ToolDescribeInput,
  type ToolSearchInput,
} from "../../conversation/tool-management";
import { RequestAuthorizationError } from "../../store-db";
import { sessionHubLaunch } from "../../sessions/session-caller";
import type { McpHttpOptions } from "../mcp-http";
import { tokenDigest } from "../mcp-tokens";
import type { BuiltInMcpSessions } from "./built-in-sessions";
import type { McpGrantScope } from "./grant-scope";
import {
  combineAbortSignals,
  MCP_PROTOCOL_VERSIONS,
  mcpRequestAbort,
  readMcpBody,
  type McpAdmission,
  type McpReject,
} from "./request-gate";
import { safeMcpError, type McpToolCalls } from "./tool-calls";

/** JSON-RPC methods of the `/mcp` group routes: initialize, ping, tools/list and the Hub tools. */
export class McpJsonRpc {
  /** In-flight tool calls keyed by credential (and optional Mcp-Session-Id) digest and JSON-RPC request id. */
  private readonly inFlight = new Map<string, Map<string | number, Set<AbortController>>>();

  constructor(
    private readonly options: Pick<
      McpHttpOptions,
      "store" | "redactProjectResult" | "conversationAccess" | "runtimeLogAccess"
    >,
    private readonly scope: McpGrantScope,
    private readonly calls: McpToolCalls,
    private readonly builtIn: BuiltInMcpSessions,
  ) {}

  /** Answers one admitted request and releases its admission once settled. */
  async handle(
    request: IncomingMessage,
    response: ServerResponse,
    server: Server,
    admission: McpAdmission,
    reject: McpReject,
    upstreamSignal?: AbortSignal,
  ): Promise<true> {
    const { token, selected, allowed, maxBytes } = admission;
    const sessionId = mcpSessionId(request);
    const requestAbort = mcpRequestAbort(response, upstreamSignal);
    let id: string | number | null = null;
    try {
      const raw = await readMcpBody(request, maxBytes);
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
          allowed.map(async (group) => [group, await this.scope.identity(token, group)] as const),
        ),
      );
      const current = allowed.filter((group) => identities.get(group));
      if (!current.length) {
        response.setHeader("X-Bycoda-Auth-Stage", "before-dispatch");
        return reject(401, "MCP credential is invalid or revoked.");
      }
      if (message.id === undefined) {
        if (message.method === "notifications/cancelled")
          this.cancelInFlight(token, sessionId, message.params?.requestId);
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
            const peer = await this.scope.identity(peerToken, group);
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
          protocolVersion: MCP_PROTOCOL_VERSIONS.includes(message.params?.protocolVersion)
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
          this.builtIn.observe(group, identities.get(group)?.principal, groupToken);
        result = { tools: hubCoreTools() };
      } else if (message.method === "tools/call") {
        let callRevocationSignal: AbortSignal | undefined;
        try {
          const name = message.params?.name;
          const raw = message.params?.arguments ?? {};
          if (!raw || typeof raw !== "object" || Array.isArray(raw))
            throw new Error("Tool arguments must be an object.");
          if (name === HUB_SEARCH) {
            const { tools, connections, projectId } = await this.scope.hubCatalog(identities);
            const page = {
              ...searchHubTools(tools, raw as ToolSearchInput),
              ...pageHubConnections(connections, raw.connectionsCursor, raw.query),
            };
            result = await this.hubMetadata(page, projectId);
          } else if (name === HUB_DESCRIBE) {
            // Recover a mistaken singular built-in lookup without another model turn.
            // Connection indexing requires canonical ids at every approval boundary.
            const singular = Object.hasOwn(raw, "id");
            if (singular && Object.hasOwn(raw, "ids"))
              throw new Error("Use ids alone for describe.");
            const args: ToolDescribeInput =
              singular && typeof raw.id === "string" && raw.id.startsWith("conversation:")
                ? { format: "typescript", ...raw, ids: [raw.id] }
                : (raw as ToolDescribeInput);
            if (
              !Array.isArray(args.ids) ||
              args.ids.length < 1 ||
              args.ids.length > 4 ||
              args.ids.some((value) => typeof value !== "string" || value.length > 1024)
            )
              throw new Error(
                "ids: expected 1 to 4 tool or connection IDs from search." +
                  (Object.hasOwn(raw, "id") ? ' Use {"ids":["…"]} instead of {"id":"…"}.' : ""),
              );
            if (args.format !== undefined && args.format !== "json" && args.format !== "typescript")
              throw new Error('Invalid format. Expected "json" or "typescript".');
            const indexId = hubIndexesConnection(args) ? args.ids[0] : undefined;
            const { tools, connections, projectId } = await this.scope.hubCatalog(
              identities,
              indexId,
              args.ids.some((id) => id.startsWith("external:")),
            );
            const connection = indexId && connections.find((entry) => entry.id === indexId);
            if (
              args.ids.length > 1 &&
              args.ids.some((id) => connections.some((entry) => entry.id === id))
            )
              throw new Error(
                "Describe one MCP connection ID per call. Only tool IDs can be combined.",
              );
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
            let call = hubCallArguments(raw);
            const { tools } = await this.scope.hubCatalog(
              identities,
              undefined,
              call.id.startsWith("external:"),
            );
            let target = tools.find((tool) => tool.id === call.id);
            if (!target)
              throw new Error("Unknown or unavailable tool ID. Use conversation_tools_search.");
            if (call.transform) {
              // Both actions must be visible. The plan rechecks the live tool's read classification.
              const plan = tools.find((tool) => tool.id === "conversation:mcp.execute");
              if (!plan || !target.external || target.authorization.legacyScope !== "read")
                throw new Error(
                  "Transform requires a permitted read-only MCP tool and mcp.execute.",
                );
              const isContinuation = call.offset !== undefined && call.offset > 0;
              const sourceRequestId = call.requestId ?? (isContinuation ? undefined : randomUUID());
              if (!sourceRequestId)
                throw new Error(
                  "Continuing a transform with offset requires the previous requestId.",
                );
              call = hubCallArguments({
                id: plan.id,
                input: {
                  sources: [
                    {
                      server: target.external.server,
                      tool: target.external.tool,
                      arguments: call.input,
                      requestId: sourceRequestId,
                      timeoutSeconds: call.timeoutSeconds,
                      path: call.path,
                    },
                  ],
                  transform: call.transform,
                  offset: call.offset,
                  cachedOnly: isContinuation,
                },
              });
              target = plan;
            }
            if (target.external && target.authorization.legacyScope !== "read" && !call.requestId)
              throw new Error(
                "External writes require a stable requestId alongside id and input. Reuse it only for the same operation.",
              );
            const group = target.group === "external" ? "conversation" : target.group;
            const groupToken = routeTokens.get(group)!;
            const identity = await this.scope.identity(groupToken, group);
            if (!identity) return reject(401, "MCP credential is invalid or revoked.");
            if (groupToken !== token && !(await this.scope.identity(token, "conversation")))
              return reject(401, "MCP credential is invalid or revoked.");
            callRevocationSignal = !identity.grant
              ? combineAbortSignals(
                  group === "conversation"
                    ? this.options.conversationAccess?.revocationSignal?.(groupToken)
                    : group === "runtime-logs"
                      ? this.options.runtimeLogAccess?.revocationSignal?.(groupToken)
                      : undefined,
                  groupToken !== token
                    ? this.options.conversationAccess?.revocationSignal?.(token)
                    : undefined,
                )
              : undefined;
            const dispatchSignal = combineAbortSignals(requestAbort.signal, callRevocationSignal);
            const untrack = this.trackInFlight(token, sessionId, id!, requestAbort.controller);
            try {
              result = await this.calls.dispatch(
                server,
                id!,
                group,
                groupToken,
                identity.grant,
                target,
                call,
                identity.principal?.kind === "session",
                dispatchSignal,
              );
            } finally {
              untrack();
            }
            if (
              callRevocationSignal?.aborted ||
              !(await this.scope.identity(groupToken, group)) ||
              (groupToken !== token && !(await this.scope.identity(token, "conversation")))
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
                [...routeTokens].map(([group, groupToken]) =>
                  this.scope.identity(groupToken, group),
                ),
              )
            ).some((active) => !active)
          )
            return reject(401, "MCP credential is invalid or revoked.");
        } catch (error) {
          if (error instanceof RequestAuthorizationError || callRevocationSignal?.aborted)
            return reject(401, "MCP credential is invalid or revoked.");
          if (response.destroyed || response.writableEnded) return true;
          result = {
            isError: true,
            content: [{ type: "text", text: safeMcpError(error, token) }],
          };
        }
      } else {
        if (!response.destroyed && !response.writableEnded)
          response.end(
            JSON.stringify({
              jsonrpc: "2.0",
              id,
              error: { code: -32601, message: "Unsupported MCP method." },
            }),
          );
        return true;
      }
      if (!response.destroyed && !response.writableEnded)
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
      requestAbort.dispose();
      admission.release();
    }
    return true;
  }

  private inFlightKey(token: string, sessionId: string | undefined): string {
    const digest = tokenDigest(token);
    return sessionId === undefined ? digest : `${digest}:${tokenDigest(sessionId)}`;
  }

  private trackInFlight(
    token: string,
    sessionId: string | undefined,
    requestId: string | number,
    controller: AbortController,
  ): () => void {
    const key = this.inFlightKey(token, sessionId);
    let byId = this.inFlight.get(key);
    if (!byId) this.inFlight.set(key, (byId = new Map()));
    let controllers = byId.get(requestId);
    if (!controllers) byId.set(requestId, (controllers = new Set()));
    controllers.add(controller);
    return () => {
      controllers.delete(controller);
      if (controllers.size === 0) byId.delete(requestId);
      if (byId.size === 0) this.inFlight.delete(key);
    };
  }

  private cancelInFlight(token: string, sessionId: string | undefined, requestId: unknown): void {
    if (typeof requestId !== "string" && typeof requestId !== "number") return;
    const controllers = this.inFlight.get(this.inFlightKey(token, sessionId))?.get(requestId);
    if (!controllers) return;
    for (const controller of controllers) controller.abort(new Error("MCP request cancelled."));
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
}

/** Optional Streamable HTTP `Mcp-Session-Id` header value, used only to scope cancellations. */
function mcpSessionId(request: IncomingMessage): string | undefined {
  const raw = request.headers["mcp-session-id"];
  const value = Array.isArray(raw)
    ? raw
        .map((part) => part.trim())
        .filter(Boolean)
        .join(", ")
    : typeof raw === "string"
      ? raw.trim()
      : "";
  return value.length > 0 ? value : undefined;
}
