import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import {
  BYWIRE,
  bywireInstead,
  mcpClientGuidance,
} from "../../../src/shared/model/bycoda-tool-guidance";
import { DELEGATION_PARENT_KEY } from "../../../src/shared/model/host-contracts/delegation";
import { managedProvider } from "../../conversation/managed-integrations";
import {
  searchHubTools,
  describeManagedTools,
  hubCoreTools,
  hubCallArguments,
  externalConnectionId,
  externalToolId,
  managedListTypeHints,
  HUB_SEARCH,
  HUB_DESCRIBE,
  HUB_CALL,
  type HubCall,
  type ManagedTool,
  type ToolDescribeInput,
  type ToolSearchInput,
} from "../../conversation/tool-management";
import { quotaAllowsAgentAction } from "../../delegation/service";
import { withDelegateModelRequirement } from "../../delegation/tools";
import { RequestAuthorizationError } from "../../store-db";
import { bywireBareTool, bywireTool, parseBywireRequest } from "./bywire";
import { BywireReuse } from "./bywire-reuse";
import {
  attachedServerMessage,
  bywirePointer,
  bywireUnavailable,
  coldConnections,
  compactBywireDiscovery,
  namesConnection,
  unknownToolMessage,
  withheldConnections,
} from "./bywire-discovery";
import { bywireInstructions, bywireListing } from "./bywire-listing";
import { untrustedRepoServerMessage } from "../hub/mcp-primitives";
import { sessionHubLaunch } from "../../sessions/session-caller";
import { withTimeout } from "../../../src/shared/lib/withTimeout";
import { KEYLESS_CALL } from "../hub/call-ledger";
import type { McpHttpOptions } from "../mcp-http";
import { tokenDigest } from "../mcp-tokens";
import type { BuiltInMcpSessions } from "./built-in-sessions";
import { managedCallTarget, type McpGrantScope } from "./grant-scope";
import {
  combineAbortSignals,
  MCP_PROTOCOL_VERSIONS,
  mcpRequestAbort,
  readMcpBody,
  type McpAdmission,
  type McpReject,
} from "./request-gate";
import { safeMcpError, type McpToolCalls } from "./tool-calls";

/** A search for one tool of bycoda's own catalog. */
const BUILT_IN_ID = /^\s*(?:conversation|social|runtime-logs):/;
/** How long `initialize` may wait for the connections this project used before. */
const PREPARE_USED_MS = 1_500;
/** How long `initialize` may wait for the listing. The stdio proxy gives up after 5 seconds. */
const LISTING_DEADLINE_MS = 3_500;

/** JSON-RPC methods of the `/mcp` group routes: initialize, ping, tools/list and the Hub tools. */
export class McpJsonRpc {
  /** In-flight tool calls keyed by credential (and optional Mcp-Session-Id) digest and JSON-RPC request id. */
  private readonly inFlight = new Map<string, Map<string | number, Set<AbortController>>>();
  private readonly reuse = new BywireReuse();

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
        ["initialize", "tools/list", "tools/call"].includes(message.method) &&
        source?.kind === "session" &&
        source.sessionId
          ? (await this.options.store.session(source.sessionId).catch(() => undefined))?.session
              .modelSettings
          : undefined;
      const isDelegatedSession = Boolean(sessionSettings?.[DELEGATION_PARENT_KEY]);
      const isBywireRoute = selected === BYWIRE;
      const externalHubReader = !!conversation?.grant?.scopes.hub?.includes("read");
      const sessionReader =
        source?.kind === "session" && !!source.projectId && !conversation?.grant;
      // Only the parent of a delegation reaches the built-in work connections.
      const projectReader = sessionReader && !isDelegatedSession;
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
          (isBywireRoute && externalHubReader) ||
          (projectReader && (isBywireRoute || current.includes("conversation")))
            ? await withTimeout(
                this.scope.hubCatalog(identities, undefined, true, PREPARE_USED_MS, true),
                LISTING_DEADLINE_MS,
                "MCP listing",
              ).catch(() => undefined)
            : undefined;
        const sessionListing =
          !isBywireRoute && listed?.bywireAllowed
            ? bywireListing(listed.externalTools, listed.connections)
            : undefined;
        result = isBywireRoute
          ? {
              protocolVersion,
              capabilities: { tools: {} },
              serverInfo: { name: BYWIRE, version: "1.0.0" },
              instructions:
                listed?.bywireAllowed || externalHubReader
                  ? bywireInstructions(listed?.externalTools ?? [], listed?.connections ?? [])
                  : bywireInstructions([], []),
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
        const catalog =
          sessionReader || externalHubReader
            ? await this.scope.hubCatalog(identities, undefined, false)
            : undefined;
        const servers = catalog?.bywireAllowed ? [bywireTool] : [];
        // A grant for MCP servers alone has no bycoda tools to search.
        const isServersOnly = isBywireRoute || (servers.length > 0 && !catalog!.tools.length);
        result = { tools: isServersOnly ? servers : [...hubCoreTools(), ...servers] };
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
          if (isBywireRoute && name !== BYWIRE)
            throw new Error("Only bywire is offered on /mcp/bywire.");
          const dispatchResolvedCall = async (
            target: ManagedTool,
            call: HubCall,
            presentation?: "bywire",
          ) => {
            // The call ledger refuses the same write without a requestId again within 30 seconds,
            // or while the outcome of the first one is unknown.
            if (target.external && target.authorization.legacyScope !== "read" && !call.requestId)
              call = { ...call, requestId: `${KEYLESS_CALL}${randomUUID()}` };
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
                presentation === "bywire" && isPlan && raw.requestId === undefined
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
            if (raw.group === "external")
              throw new Error(
                `MCP servers are reached only with ${BYWIRE}. Send ${BYWIRE}({"search":"…"}).`,
              );
            const isGeneral =
              !raw.group && !raw.family && !raw.cursor && !BUILT_IN_ID.test(raw.query);
            const { tools, externalTools, connections, projectId, bywireAllowed } =
              await this.scope.hubCatalog(identities, undefined, isGeneral);
            const availableTools = await filterQuotaTools(tools);
            let found = searchHubTools(availableTools, raw as ToolSearchInput, discoveryOptions);
            if (found.tools.some((tool) => tool.id === "conversation:agents.delegate")) {
              const scoped = await forDelegation(availableTools);
              if (scoped !== availableTools)
                found = searchHubTools(scoped, raw as ToolSearchInput, discoveryOptions);
            }
            result = await this.hubMetadata(
              {
                ...found,
                ...(isGeneral && bywireAllowed
                  ? bywirePointer(externalTools, connections, raw.query?.trim())
                  : {}),
              },
              projectId,
            );
          } else if (name === HUB_DESCRIBE) {
            const args = describeArguments(raw);
            const external = args.ids.find((id) => id.startsWith("external:"));
            if (external) throw new Error(bywireInstead(external, "describe"));
            const { tools, projectId } = await this.scope.hubCatalog(identities, undefined, false);
            const availableTools = await filterQuotaTools(tools);
            if (args.ids.some((id) => !availableTools.some((tool) => tool.id === id)))
              throw new Error("Unknown or unavailable tool ID. Use conversation_tools_search.");
            result = await this.hubMetadata(
              describeManagedTools(
                args.ids.includes("conversation:agents.delegate")
                  ? await forDelegation(availableTools)
                  : availableTools,
                args,
                discoveryOptions,
              ),
              projectId,
            );
          } else if (name === BYWIRE && (sessionReader || externalHubReader)) {
            const bareTool = bywireBareTool(raw);
            const matching = bareTool
              ? await this.scope.hubCatalog(identities, undefined, true).catch(() => undefined)
              : undefined;
            const parsed = parseBywireRequest(
              raw,
              matching?.bywireAllowed
                ? matching.externalTools.flatMap(({ external }) =>
                    external && external.tool === bareTool
                      ? [`${external.server}/${external.tool}`]
                      : [],
                  )
                : undefined,
            );
            if (parsed.kind === "search") {
              let { externalTools, connections, untrustedConnections, projectId, bywireAllowed } =
                await this.scope.hubCatalog(identities, undefined, true);
              if (!bywireAllowed) throw bywireUnavailable();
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
                ({ externalTools, connections } = await this.scope
                  .hubCatalog(identities, entry.id, true)
                  .catch(() => ({ externalTools, connections })));
              const found = searchHubTools(
                externalTools,
                {
                  query: parsed.query,
                  limit: parsed.limit,
                  cursor: parsed.cursor,
                  group: "external",
                },
                { includeManagedListTypes: false },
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
                  managedListTypeHints().bywireReads.some((read) => read.includes(lowerQuery)))
                  ? { managedListTypes: managedListTypeHints() }
                  : {};
              const page = {
                ...found,
                ...(indexedConnections.length ? { indexedConnections } : {}),
                ...(untrustedConnections?.length && !parsed.cursor ? { untrustedConnections } : {}),
                ...(parsed.cursor ? {} : withheldConnections(connections, parsed.query)),
                ...managedHints,
                ...coldConnections(connections, parsed.query),
              };
              result = await this.hubMetadata(
                compactBywireDiscovery(page, externalTools),
                projectId,
              );
            } else if (parsed.kind === "describe") {
              if (parsed.connection) {
                const indexId = externalConnectionId(parsed.connection);
                const { externalTools, connections, projectId, bywireAllowed } =
                  await this.scope.hubCatalog(identities, indexId, true);
                if (!bywireAllowed) throw bywireUnavailable();
                const connection = connections.find((entry) => entry.id === indexId);
                if (!connection)
                  throw new Error("Unknown MCP connection. Call bywire({}) to list connections.");
                result = await this.hubMetadata(
                  compactBywireDiscovery(
                    {
                      indexedConnection: connection,
                      ...searchHubTools(
                        externalTools,
                        {
                          group: "external",
                          family: connection.name,
                          cursor: parsed.cursor,
                        },
                        { includeManagedListTypes: false, connectionIndex: true },
                      ),
                    },
                    externalTools,
                  ),
                  projectId,
                );
              } else {
                let { externalTools, connections, untrustedConnections, projectId, bywireAllowed } =
                  await this.scope.hubCatalog(identities, undefined, true);
                if (!bywireAllowed) throw bywireUnavailable();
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
                    ({ externalTools, connections, projectId } = await this.scope.hubCatalog(
                      identities,
                      externalConnectionId(serverName),
                      true,
                    ));
                  }
                }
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
                    { includeManagedListTypes: false },
                  ),
                  projectId,
                );
              }
            } else if (parsed.kind === "resource" || parsed.kind === "prompt") {
              const { bywireAllowed } = await this.scope.hubCatalog(identities, undefined, false);
              if (!bywireAllowed) throw bywireUnavailable();
              const identity = await this.scope.identity(token, "conversation");
              if (!identity || (identity.grant && !identity.grant.scopes.hub?.includes("read")))
                return reject(401, "MCP credential is invalid or revoked.");
              const untrack = this.trackInFlight(token, sessionId, id!, requestAbort.controller);
              let dispatched: unknown;
              try {
                dispatched = await this.calls.bywirePrimitive(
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
            } else if (parsed.kind === "plan" && !sessionReader) {
              const identity = await this.scope.identity(token, "conversation");
              if (!identity?.grant?.scopes.hub?.includes("read"))
                return reject(401, "MCP credential is invalid or revoked.");
              const untrack = this.trackInFlight(token, sessionId, id!, requestAbort.controller);
              let dispatched: unknown;
              try {
                const { grant } = identity;
                const run = (input: Record<string, unknown>) =>
                  this.calls.externalBywirePlan(grant, token, input, requestAbort.signal);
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
              const { tools, bywireAllowed } = await this.scope.hubCatalog(
                identities,
                undefined,
                false,
              );
              const target = tools.find((tool) => tool.id === parsed.plan.id);
              if (!bywireAllowed || !target) throw bywireUnavailable();
              if ((await dispatchResolvedCall(target, parsed.plan, "bywire")) === true) return true;
            } else {
              let { externalTools, connections, untrustedConnections, bywireAllowed } =
                await this.scope.hubCatalog(identities, undefined, true);
              if (!bywireAllowed) throw bywireUnavailable();
              if (managedProvider(parsed.server)) {
                if (!projectReader)
                  throw new Error(
                    sessionReader
                      ? "Managed integrations require a parent project session with Inbox access."
                      : "Managed integrations require a bycoda session.",
                  );
                if (
                  parsed.tool !== "list" &&
                  parsed.tool !== "status" &&
                  parsed.requestId === undefined
                )
                  throw new Error(
                    "External writes require a stable requestId alongside call and arguments. Reuse it only for the same operation.",
                  );
                const target = managedCallTarget();
                const call = {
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
                };
                if ((await dispatchResolvedCall(target, call)) === true) return true;
              } else {
                if (untrustedConnections?.some((entry) => entry.name === parsed.server)) {
                  throw new Error(untrustedRepoServerMessage(parsed.server));
                }
                const toolId = externalToolId(parsed.server, parsed.tool);
                let target = externalTools.find((tool) => tool.id === toolId);
                if (
                  !target &&
                  connections.some(
                    (entry) =>
                      entry.name === parsed.server &&
                      !entry.indexed &&
                      !("error" in entry && entry.error),
                  )
                ) {
                  ({ externalTools, connections } = await this.scope.hubCatalog(
                    identities,
                    externalConnectionId(parsed.server),
                    true,
                  ));
                  target = externalTools.find((tool) => tool.id === toolId);
                }
                if (!target)
                  throw new Error(
                    launch?.wiredServers.includes(parsed.server)
                      ? attachedServerMessage(parsed.server)
                      : unknownToolMessage(connections, parsed.server),
                  );
                const call: HubCall = {
                  id: target.id,
                  input: parsed.arguments,
                  ...(parsed.requestId !== undefined ? { requestId: parsed.requestId } : {}),
                  ...(parsed.timeoutSeconds !== undefined
                    ? { timeoutSeconds: parsed.timeoutSeconds }
                    : {}),
                };
                if ((await dispatchResolvedCall(target, call, "bywire")) === true) return true;
              }
            }
          } else if (name === HUB_CALL) {
            const call = hubCallArguments(raw);
            const { tools } = await this.scope.hubCatalog(identities, undefined, false);
            const target = tools.find((tool) => tool.id === call.id);
            if (!target)
              throw new Error("Unknown or unavailable tool ID. Use conversation_tools_search.");
            if ((await dispatchResolvedCall(target, call)) === true) return true;
          } else throw new Error("Unknown tool. Use conversation_tools_search.");
          if (
            name !== HUB_CALL &&
            name !== BYWIRE &&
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

/** Accepts the field names models confuse with `ids`. */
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
        (key !== "ids" && !/^(?:conversation|external):/.test(id)),
    )
  )
    throw new Error('Use {"ids":["…"]} only. Copy 1–4 tool IDs from search.');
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
