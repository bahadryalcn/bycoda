import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import {
  BYFUSE,
  hubIndexesConnection,
  mcpClientGuidance,
} from "../../../src/shared/model/bycoda-tool-guidance";
import { DELEGATION_PARENT_KEY } from "../../../src/shared/model/host-contracts/delegation";
import { managedProvider } from "../../conversation/managed-integrations";
import {
  searchHubTools,
  describeManagedTools,
  pageHubConnections,
  hubCoreTools,
  hubCallArguments,
  externalConnectionId,
  externalToolId,
  managedListTypeHints,
  HUB_SEARCH,
  HUB_DESCRIBE,
  HUB_CALL,
  type ManagedTool,
  type ToolDescribeInput,
  type ToolSearchInput,
} from "../../conversation/tool-management";
import { quotaAllowsAgentAction } from "../../delegation/service";
import { withDelegateModelRequirement } from "../../delegation/tools";
import { RequestAuthorizationError } from "../../store-db";
import { byfuseBareTool, byfuseTool, parseByfuseRequest } from "./byfuse";
import { ByfuseReuse } from "./byfuse-reuse";
import {
  compactByfuseDiscovery,
  namesConnection,
  unknownToolMessage,
  withheldConnections,
} from "./byfuse-discovery";
import { byfuseInstructions, byfuseListing } from "./byfuse-listing";
import { untrustedRepoServerMessage } from "../hub/mcp-primitives";
import { sessionHubLaunch } from "../../sessions/session-caller";
import { withTimeout } from "../../../src/shared/lib/withTimeout";
import { KEYLESS_CALL } from "../hub/call-ledger";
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

/** How long `initialize` may wait for the connections this project used before. */
const PREPARE_USED_MS = 1_500;
/** How long `initialize` may wait for the listing. The stdio proxy gives up after 5 seconds. */
const LISTING_DEADLINE_MS = 3_500;

/** JSON-RPC methods of the `/mcp` group routes: initialize, ping, tools/list and the Hub tools. */
export class McpJsonRpc {
  /** In-flight tool calls keyed by credential (and optional Mcp-Session-Id) digest and JSON-RPC request id. */
  private readonly inFlight = new Map<string, Map<string | number, Set<AbortController>>>();
  private readonly reuse = new ByfuseReuse();

  constructor(
    private readonly options: Pick<
      McpHttpOptions,
      | "store"
      | "delegateModelCount"
      | "agentCapabilities"
      | "redactProjectResult"
      | "conversationAccess"
      | "runtimeLogAccess"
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
      const conversation = identities.get("conversation");
      const source = conversation?.principal;
      const launch = source && sessionHubLaunch(source);
      const sessionSettings =
        (message.method === "tools/call" || message.method === "tools/list") &&
        source?.kind === "session" &&
        source.sessionId
          ? (await this.options.store.session(source.sessionId).catch(() => undefined))?.session
              .modelSettings
          : undefined;
      const isDelegatedSession = Boolean(sessionSettings?.[DELEGATION_PARENT_KEY]);
      const isByfuseRoute = selected === BYFUSE;
      const externalHubReader = !!conversation?.grant?.scopes.hub?.includes("read");
      const projectReader =
        source?.kind === "session" &&
        !!source.projectId &&
        !conversation?.grant &&
        !isDelegatedSession;
      if (
        (message.method === "tools/call" || message.method === "tools/list") &&
        launch &&
        source?.kind === "session" &&
        !isDelegatedSession
      ) {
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
      let result: unknown;
      if (message.method === "initialize") {
        const conversation = identities.get("conversation");
        const protocolVersion = MCP_PROTOCOL_VERSIONS.includes(message.params?.protocolVersion)
          ? message.params.protocolVersion
          : "2025-11-25";
        // The listing is an extra: an unreadable or slow MCP inventory must not stop the connection.
        const listed =
          (isByfuseRoute && externalHubReader) ||
          (projectReader && (isByfuseRoute || current.includes("conversation")))
            ? await withTimeout(
                this.scope.hubCatalog(identities, undefined, true, PREPARE_USED_MS, true),
                LISTING_DEADLINE_MS,
                "MCP listing",
              ).catch(() => undefined)
            : undefined;
        const sessionListing =
          !isByfuseRoute && listed?.byfuseAllowed
            ? byfuseListing(listed.tools, listed.connections)
            : undefined;
        result = isByfuseRoute
          ? {
              protocolVersion,
              capabilities: { tools: {} },
              serverInfo: { name: BYFUSE, version: "1.0.0" },
              instructions:
                listed?.byfuseAllowed || externalHubReader
                  ? byfuseInstructions(listed?.tools ?? [], listed?.connections ?? [])
                  : byfuseInstructions([], []),
            }
          : {
              protocolVersion,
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
                [...identities.values()].some(
                  (identity) => identity?.principal?.kind === "session",
                ),
              ),
              ...(sessionListing ? { instructions: sessionListing } : {}),
            };
      } else if (message.method === "ping") result = {};
      else if (message.method === "tools/list") {
        for (const [group, groupToken] of routeTokens)
          this.builtIn.observe(group, identities.get(group)?.principal, groupToken);
        const catalog = projectReader
          ? await this.scope.hubCatalog(identities, undefined, false)
          : undefined;
        result = isByfuseRoute
          ? { tools: catalog?.byfuseAllowed || externalHubReader ? [byfuseTool] : [] }
          : { tools: catalog?.byfuseAllowed ? [...hubCoreTools(), byfuseTool] : hubCoreTools() };
      } else if (message.method === "tools/call") {
        let callRevocationSignal: AbortSignal | undefined;
        try {
          const name = message.params?.name;
          const raw = message.params?.arguments ?? {};
          if (!raw || typeof raw !== "object" || Array.isArray(raw))
            throw new Error("Tool arguments must be an object.");
          const discoveryOptions = { includeManagedListTypes: projectReader };
          const caller = this.inFlightKey(token, sessionId);
          // Filter out exhausted agent tools before pagination so cursors stay stable across pages.
          const filterQuotaTools = async (tools: ManagedTool[]) => {
            if (
              !this.options.agentCapabilities ||
              source?.kind !== "session" ||
              !source.sessionId ||
              !source.projectId ||
              conversation?.grant ||
              !tools.some(
                (tool) =>
                  tool.id === "conversation:agents.delegate" ||
                  tool.id === "conversation:agents.consult" ||
                  tool.id === "conversation:agents.options",
              )
            )
              return tools;
            const caller = { sessionId: source.sessionId, projectId: source.projectId };
            const caps = await this.options.agentCapabilities(caller).catch(() => undefined);
            if (!caps || (!caps.subagentsExhausted && !caps.advisorExhausted)) return tools;
            return tools.filter((tool) =>
              quotaAllowsAgentAction(tool.id.replace(/^conversation:/, ""), caps),
            );
          };
          // Only resolve live account and quota state when delegation is on this page.
          // Catalog objects are shared across sessions. Never change them in place.
          const forDelegation = async (tools: ManagedTool[]) => {
            if (
              !this.options.delegateModelCount ||
              source?.kind !== "session" ||
              !source.sessionId ||
              !source.projectId ||
              conversation?.grant
            )
              return tools;
            const caller = { sessionId: source.sessionId, projectId: source.projectId };
            const count = this.options.delegateModelCount;
            return withDelegateModelRequirement(tools, () => count(caller));
          };
          if (isByfuseRoute && name !== BYFUSE)
            throw new Error("Only byfuse is offered on /mcp/byfuse.");
          const dispatchResolvedCall = async (
            target: ManagedTool,
            call: ReturnType<typeof hubCallArguments>,
            presentation?: "byfuse",
          ) => {
            const keyless =
              target.external && target.authorization.legacyScope !== "read" && !call.requestId;
            if (keyless && presentation !== "byfuse")
              throw new Error(
                "External writes require a stable requestId alongside id and input. Reuse it only for the same operation.",
              );
            // The call ledger then refuses the same write again within 30 seconds, or while the
            // outcome of the first one is unknown.
            if (keyless) call = { ...call, requestId: `${KEYLESS_CALL}${randomUUID()}` };
            // A read may follow what this call changed, so it must not see earlier rows.
            const group = target.group === "external" ? "conversation" : target.group;
            const isPlan = target.id === "conversation:mcp.execute";
            if (!isPlan && target.authorization.legacyScope !== "read") this.reuse.forget(caller);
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
            let dispatched: unknown;
            try {
              const run = (input: Record<string, unknown>) =>
                this.calls.dispatch(
                  server,
                  id!,
                  group,
                  groupToken,
                  identity.grant,
                  target,
                  { ...call, input },
                  identity.principal?.kind === "session",
                  dispatchSignal,
                  presentation,
                );
              // A request ID of the caller already says which read to continue.
              dispatched =
                presentation === "byfuse" && isPlan && raw.requestId === undefined
                  ? await this.reuse.run(caller, call.input, run)
                  : await run(call.input);
            } finally {
              untrack();
            }
            if (
              callRevocationSignal?.aborted ||
              !(await this.scope.identity(groupToken, group)) ||
              (groupToken !== token && !(await this.scope.identity(token, "conversation")))
            )
              return reject(401, "MCP credential is invalid or revoked.");
            if ((dispatched as { isError?: boolean })?.isError) {
              dispatched = JSON.parse(
                JSON.stringify(dispatched)
                  .replaceAll(token, "[credential redacted]")
                  .replaceAll(groupToken, "[credential redacted]"),
              );
            }
            result = dispatched;
            return false;
          };
          if (name === HUB_SEARCH) {
            const includeExternal =
              raw.group === undefined ||
              raw.group === "external" ||
              raw.connectionsCursor !== undefined;
            const { tools, connections, projectId, byfuseAllowed } = await this.scope.hubCatalog(
              identities,
              undefined,
              includeExternal,
            );
            const searchOptions = {
              ...discoveryOptions,
              byfuseAllowed: projectReader && byfuseAllowed,
            };
            const availableTools = await filterQuotaTools(tools);
            let found = searchHubTools(availableTools, raw as ToolSearchInput, searchOptions);
            if (found.tools.some((tool) => tool.id === "conversation:agents.delegate")) {
              const scoped = await forDelegation(availableTools);
              if (scoped !== availableTools)
                found = searchHubTools(scoped, raw as ToolSearchInput, searchOptions);
            }
            const page = {
              ...found,
              ...pageHubConnections(connections, raw.connectionsCursor, raw.query),
            };
            result = await this.hubMetadata(page, projectId);
          } else if (name === HUB_DESCRIBE) {
            const args = describeArguments(raw);
            const indexId = hubIndexesConnection(args) ? args.ids[0] : undefined;
            const { tools, connections, projectId, byfuseAllowed } = await this.scope.hubCatalog(
              identities,
              indexId,
              args.ids.some((id) => id.startsWith("external:")),
            );
            const allowByfuse = projectReader && byfuseAllowed;
            const connection = indexId && connections.find((entry) => entry.id === indexId);
            if (
              args.ids.length > 1 &&
              args.ids.some((id) => connections.some((entry) => entry.id === id))
            )
              throw new Error(
                "Describe one MCP connection ID per call. Only tool IDs can be combined.",
              );
            const availableTools = connection ? tools : await filterQuotaTools(tools);
            if (
              !connection &&
              args.ids.some((id) => !availableTools.some((tool) => tool.id === id))
            )
              throw new Error("Unknown or unavailable tool ID. Use conversation_tools_search.");
            result = await this.hubMetadata(
              connection
                ? {
                    indexedConnection: connection,
                    ...searchHubTools(
                      tools,
                      {
                        group: "external",
                        family: connection.name,
                        cursor: args.cursor,
                      },
                      {
                        includeManagedListTypes: false,
                        connectionIndex: true,
                        byfuseAllowed: allowByfuse,
                      },
                    ),
                  }
                : describeManagedTools(
                    args.ids.includes("conversation:agents.delegate")
                      ? await forDelegation(availableTools)
                      : availableTools,
                    args,
                    { ...discoveryOptions, byfuseAllowed: allowByfuse },
                  ),
              projectId,
            );
          } else if (name === BYFUSE && (projectReader || externalHubReader)) {
            const bareTool = byfuseBareTool(raw);
            const matching = bareTool
              ? await this.scope.hubCatalog(identities, undefined, true).catch(() => undefined)
              : undefined;
            const parsed = parseByfuseRequest(
              raw,
              projectReader && !matching?.byfuseAllowed
                ? undefined
                : matching?.tools.flatMap(({ external }) =>
                    external && external.tool === bareTool
                      ? [`${external.server}/${external.tool}`]
                      : [],
                  ),
            );
            if (parsed.kind === "search") {
              let { tools, connections, untrustedConnections, projectId, byfuseAllowed } =
                await this.scope.hubCatalog(identities, undefined, true);
              if (projectReader && !byfuseAllowed)
                throw new Error("ByFuse is unavailable in this session.");
              // The caller would describe a server it names next, so index it now.
              const named = connections.filter(
                (entry) =>
                  parsed.query &&
                  !parsed.cursor &&
                  !entry.indexed &&
                  !("error" in entry && entry.error) &&
                  namesConnection(parsed.query, entry.name),
              );
              for (const entry of named.slice(0, 2))
                ({ tools, connections } = await this.scope
                  .hubCatalog(identities, entry.id, true)
                  .catch(() => ({ tools, connections })));
              const externalTools = tools.filter((tool) => tool.group === "external");
              const found = searchHubTools(
                externalTools,
                {
                  query: parsed.query,
                  limit: parsed.limit,
                  cursor: parsed.cursor,
                  group: "external",
                },
                { includeManagedListTypes: false, byfuseAllowed: true },
              );
              const indexedConnections =
                !parsed.query && !parsed.cursor
                  ? connections
                      .filter((entry) => entry.indexed && !("error" in entry && entry.error))
                      .map((entry) => {
                        const meta = entry as {
                          name: string;
                          toolCount: number;
                          resourceCount?: number;
                          promptCount?: number;
                        };
                        return {
                          server: meta.name,
                          toolCount: meta.toolCount,
                          ...(meta.resourceCount ? { resourceCount: meta.resourceCount } : {}),
                          ...(meta.promptCount ? { promptCount: meta.promptCount } : {}),
                        };
                      })
                  : [];
              const lowerQuery = parsed.query?.toLowerCase();
              const managedHints =
                projectReader &&
                !parsed.cursor &&
                (!lowerQuery ||
                  managedListTypeHints().byfuseReads.some((read) => read.includes(lowerQuery)))
                  ? { managedListTypes: managedListTypeHints() }
                  : {};
              const page = {
                ...found,
                ...(indexedConnections.length ? { indexedConnections } : {}),
                ...(untrustedConnections?.length && !parsed.cursor ? { untrustedConnections } : {}),
                ...(parsed.cursor ? {} : withheldConnections(connections, parsed.query)),
                ...managedHints,
                ...pageHubConnections(connections, undefined, parsed.query, {
                  indexWith: BYFUSE,
                  indexInput: 'Pass {"describe":"<server>"} to index a connection.',
                }),
              };
              result = await this.hubMetadata(
                compactByfuseDiscovery(page, externalTools),
                projectId,
              );
            } else if (parsed.kind === "describe") {
              if (parsed.connection) {
                const indexId = externalConnectionId(parsed.connection);
                const { tools, connections, projectId, byfuseAllowed } =
                  await this.scope.hubCatalog(identities, indexId, true);
                if (projectReader && !byfuseAllowed)
                  throw new Error("ByFuse is unavailable in this session.");
                const connection = connections.find((entry) => entry.id === indexId);
                if (!connection)
                  throw new Error("Unknown MCP connection. Call byfuse({}) to list connections.");
                result = await this.hubMetadata(
                  compactByfuseDiscovery(
                    {
                      indexedConnection: connection,
                      ...searchHubTools(
                        tools.filter((tool) => tool.group === "external"),
                        {
                          group: "external",
                          family: connection.name,
                          cursor: parsed.cursor,
                        },
                        {
                          includeManagedListTypes: false,
                          connectionIndex: true,
                          byfuseAllowed: true,
                        },
                      ),
                    },
                    tools,
                  ),
                  projectId,
                );
              } else {
                let { tools, connections, untrustedConnections, projectId, byfuseAllowed } =
                  await this.scope.hubCatalog(identities, undefined, true);
                if (projectReader && !byfuseAllowed)
                  throw new Error("ByFuse is unavailable in this session.");
                const uniqueServers = [...new Set(parsed.tools!.map((item) => item.server))];
                for (const serverName of uniqueServers) {
                  if (untrustedConnections?.some((entry) => entry.name === serverName)) {
                    throw new Error(untrustedRepoServerMessage(serverName));
                  }
                  if (
                    connections.some(
                      (entry) =>
                        entry.name === serverName &&
                        !entry.indexed &&
                        !("error" in entry && entry.error),
                    )
                  ) {
                    ({ tools, connections, projectId } = await this.scope.hubCatalog(
                      identities,
                      externalConnectionId(serverName),
                      true,
                    ));
                  }
                }
                const externalTools = tools.filter((tool) => tool.group === "external");
                const ids = parsed.tools!.map((item) => externalToolId(item.server, item.tool));
                if (ids.some((toolId) => !externalTools.some((tool) => tool.id === toolId)))
                  throw new Error(
                    unknownToolMessage(
                      connections,
                      uniqueServers.length === 1 ? uniqueServers[0] : "",
                    ),
                  );
                result = await this.hubMetadata(
                  describeManagedTools(
                    externalTools,
                    { ids, cursor: parsed.cursor, format: "typescript" },
                    { includeManagedListTypes: false, byfuseAllowed: true },
                  ),
                  projectId,
                );
              }
            } else if (parsed.kind === "resource" || parsed.kind === "prompt") {
              if (projectReader) {
                const { byfuseAllowed } = await this.scope.hubCatalog(identities, undefined, false);
                if (!byfuseAllowed) throw new Error("ByFuse is unavailable in this session.");
              }
              const identity = await this.scope.identity(token, "conversation");
              if (!identity || (identity.grant && !identity.grant.scopes.hub?.includes("read")))
                return reject(401, "MCP credential is invalid or revoked.");
              const untrack = this.trackInFlight(token, sessionId, id!, requestAbort.controller);
              let dispatched: unknown;
              try {
                dispatched = await this.calls.byfusePrimitive(
                  identity.grant,
                  token,
                  parsed,
                  requestAbort.signal,
                );
              } finally {
                untrack();
              }
              if (!(await this.scope.identity(token, "conversation")))
                return reject(401, "MCP credential is invalid or revoked.");
              if ((dispatched as { isError?: boolean })?.isError) {
                dispatched = JSON.parse(
                  JSON.stringify(dispatched).replaceAll(token, "[credential redacted]"),
                );
              }
              result = dispatched;
            } else if (parsed.kind === "plan" && !projectReader) {
              const identity = await this.scope.identity(token, "conversation");
              if (!identity?.grant?.scopes.hub?.includes("read"))
                return reject(401, "MCP credential is invalid or revoked.");
              const untrack = this.trackInFlight(token, sessionId, id!, requestAbort.controller);
              let dispatched: unknown;
              try {
                const { grant } = identity;
                const run = (input: Record<string, unknown>) =>
                  this.calls.externalByfusePlan(grant, token, input, requestAbort.signal);
                dispatched =
                  raw.requestId === undefined
                    ? await this.reuse.run(caller, parsed.plan.input, run)
                    : await run(parsed.plan.input);
              } finally {
                untrack();
              }
              if (!(await this.scope.identity(token, "conversation")))
                return reject(401, "MCP credential is invalid or revoked.");
              if ((dispatched as { isError?: boolean })?.isError) {
                dispatched = JSON.parse(
                  JSON.stringify(dispatched).replaceAll(token, "[credential redacted]"),
                );
              }
              result = dispatched;
            } else if (parsed.kind === "plan") {
              const call = hubCallArguments(parsed.plan);
              const { tools, byfuseAllowed } = await this.scope.hubCatalog(
                identities,
                undefined,
                false,
              );
              if (!byfuseAllowed) throw new Error("ByFuse is unavailable in this session.");
              const target = tools.find((tool) => tool.id === call.id);
              if (!target) throw new Error("ByFuse is unavailable in this session.");
              if ((await dispatchResolvedCall(target, call, "byfuse")) === true) return true;
            } else {
              let { tools, connections, untrustedConnections, byfuseAllowed } =
                await this.scope.hubCatalog(identities, undefined, true);
              if (projectReader && !byfuseAllowed)
                throw new Error("ByFuse is unavailable in this session.");
              if (managedProvider(parsed.server)) {
                if (!projectReader)
                  throw new Error("Managed integrations require a bycoda session.");
                if (
                  parsed.tool !== "list" &&
                  parsed.tool !== "status" &&
                  parsed.requestId === undefined
                )
                  throw new Error(
                    "External writes require a stable requestId alongside call and arguments. Reuse it only for the same operation.",
                  );
                const target = tools.find((tool) => tool.id === "conversation:mcp.tools.call");
                if (!target) throw new Error("ByFuse is unavailable in this session.");
                const call = hubCallArguments({
                  id: target.id,
                  input: {
                    server: parsed.server,
                    tool: parsed.tool,
                    arguments: parsed.arguments,
                    requestId: parsed.requestId ?? randomUUID(),
                    ...(parsed.timeoutSeconds !== undefined
                      ? { timeoutSeconds: parsed.timeoutSeconds }
                      : {}),
                  },
                });
                if ((await dispatchResolvedCall(target, call)) === true) return true;
              } else {
                if (untrustedConnections?.some((entry) => entry.name === parsed.server)) {
                  throw new Error(untrustedRepoServerMessage(parsed.server));
                }
                const toolId = externalToolId(parsed.server, parsed.tool);
                let target = tools.find((tool) => tool.id === toolId);
                if (
                  !target &&
                  connections.some(
                    (entry) =>
                      entry.name === parsed.server &&
                      !entry.indexed &&
                      !("error" in entry && entry.error),
                  )
                ) {
                  ({ tools, connections } = await this.scope.hubCatalog(
                    identities,
                    externalConnectionId(parsed.server),
                    true,
                  ));
                  target = tools.find((tool) => tool.id === toolId);
                }
                if (!target) throw new Error(unknownToolMessage(connections, parsed.server));
                const call = hubCallArguments({
                  id: target.id,
                  input: parsed.arguments,
                  ...(parsed.requestId !== undefined ? { requestId: parsed.requestId } : {}),
                  ...(parsed.timeoutSeconds !== undefined
                    ? { timeoutSeconds: parsed.timeoutSeconds }
                    : {}),
                });
                if ((await dispatchResolvedCall(target, call, "byfuse")) === true) return true;
              }
            }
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
            if ((await dispatchResolvedCall(target, call)) === true) return true;
          } else throw new Error("Unknown tool. Use conversation_tools_search.");
          if (
            name !== HUB_CALL &&
            name !== BYFUSE &&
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

/** Recover built-in lookups only. The proxy schedules external indexing by the original ids array. */
function describeArguments(raw: Record<string, unknown>): ToolDescribeInput {
  const keys = ["ids", "id", "names"].filter((key) => Object.hasOwn(raw, key));
  const [key = "ids"] = keys;
  const ids = key === "id" ? [raw.id] : raw[key];
  if (
    keys.length !== 1 ||
    !Array.isArray(ids) ||
    ids.length < 1 ||
    ids.length > 4 ||
    ids.some(
      (id) =>
        typeof id !== "string" ||
        !id ||
        id.length > 1024 ||
        (key !== "ids" && !id.startsWith("conversation:")),
    )
  )
    throw new Error('Use {"ids":["…"]} only. Copy 1–4 tool IDs or one connection ID from search.');
  if (raw.format !== undefined && raw.format !== "json" && raw.format !== "typescript")
    throw new Error('Invalid format. Expected "json" or "typescript".');
  return { ...raw, ids, format: raw.format ?? (key === "ids" ? "json" : "typescript") };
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
