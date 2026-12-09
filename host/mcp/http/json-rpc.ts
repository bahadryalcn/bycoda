import type { IncomingMessage, Server, ServerResponse } from "node:http";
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
import type { BuiltInMcpSessions } from "./built-in-sessions";
import type { McpGrantScope } from "./grant-scope";
import {
  MCP_PROTOCOL_VERSIONS,
  readMcpBody,
  type McpAdmission,
  type McpReject,
} from "./request-gate";
import { safeMcpError, type McpToolCalls } from "./tool-calls";

/** JSON-RPC methods of the `/mcp` group routes: initialize, ping, tools/list and the Hub tools. */
export class McpJsonRpc {
  constructor(
    private readonly options: Pick<McpHttpOptions, "store" | "redactProjectResult">,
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
  ): Promise<true> {
    const { token, selected, allowed, maxBytes } = admission;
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
            const { tools, connections, projectId } = await this.scope.hubCatalog(
              identities,
              indexId,
            );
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
            const { tools } = await this.scope.hubCatalog(
              identities,
              undefined,
              call.id.startsWith("external:"),
            );
            const target = tools.find((tool) => tool.id === call.id);
            if (!target)
              throw new Error("Unknown or unavailable tool ID. Use conversation_tools_search.");
            const group = target.group === "external" ? "conversation" : target.group;
            const groupToken = routeTokens.get(group)!;
            const identity = await this.scope.identity(groupToken, group);
            if (!identity) return reject(401, "MCP credential is invalid or revoked.");
            if (groupToken !== token && !(await this.scope.identity(token, "conversation")))
              return reject(401, "MCP credential is invalid or revoked.");
            result = await this.calls.dispatch(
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
          if (error instanceof RequestAuthorizationError)
            return reject(401, "MCP credential is invalid or revoked.");
          result = {
            isError: true,
            content: [{ type: "text", text: safeMcpError(error, token) }],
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
      admission.release();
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
}
