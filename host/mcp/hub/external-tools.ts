import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import { crewMcpServers } from "../../crews/crew-native-tools";
import { truncateGraphemes } from "../../../src/shared/lib/text/truncate";
import { elapsedSince, monotonicNow } from "../../../src/shared/lib/time/timestamps";
import type { HubPeek, McpHub } from "./hub";
import type { InventoryDefinition } from "./inventory";
import { collectMcpList, collectMcpTools } from "./tool-pages";
import {
  coercePromptArguments,
  normalizeResourceReadResult,
  similarServerHint,
  summarizePeekPrimitives,
  untrustedRepoServerMessage,
  type McpServerPrimitivesSummary,
} from "./mcp-primitives";
import { isLegacyControlClient } from "./policy";
import { loadsWithSession } from "./load-policy";
import type { OAuthServerRef } from "./oauth/manager";
import { safeUrl } from "./oauth/net";
import {
  externalConnectionId,
  managedExternalTool,
  stableJson,
} from "../../conversation/tool-management";
import {
  extractSchemaPropertyNames,
  formatToolSignature,
} from "../../conversation/tool-schema-signature";
import { scoreSearchDocument } from "../../conversation/tool-search";
import { readAppView } from "./app-resource";
import { checkJiraAccount } from "./jira-check";
import {
  mcpCallApproval,
  declaresToolAccess,
  mcpToolAccess,
  ToolAccessPins,
  trustsToolAnnotations,
} from "./approval-policy";
import {
  INIT_PARAMS,
  MAX_HTTP_CACHE_ENTRIES,
  McpConnectionError,
  McpHttpClient,
  mcpDelivery,
  McpTransientError,
  type ProjectCredential,
  type Rpc,
} from "./http-client";
import { callLedgerPath, McpCallLedger, type CallReservation } from "./call-ledger";
import { ObservedOutputs } from "./observed-outputs";
import { callFailure, callResult, type CallResult } from "./tool-results";
import { readMedia, type MediaAnalysis } from "./tool-media";
import {
  deviceSignInFlow,
  openSessionSignIn,
  type McpSignInFlow,
  type SignInResult,
} from "./session-sign-in";

export const MAX_LIST_SERVERS = 100;
const WARM_RETRY_MS = 10 * 60_000;
const HTTP_LIST_MAX_AGE_MS = WARM_RETRY_MS;
export const MAX_DESCRIBE_TOOLS = 60;
export const MAX_INSTRUCTIONS = 2_000;
export const MAX_SCHEMA_BYTES = 16 * 1024;
const MAX_SUMMARY_SIGNATURE_CHARS = 240;
const MAX_SIGNATURE_CHARS = 4_096;
const MAX_INDEXED_TOOLS_PER_SERVER = 200;
const MAX_INDEXED_DESCRIPTION_CHARS = 300;
export const MAX_ARGUMENT_BYTES = 256 * 1024;
export const DEFAULT_TIMEOUT_SECONDS = 60;
export const MAX_TIMEOUT_SECONDS = 110;
const MAX_RECEIPTS = 500;
const DISCOVERY_DEADLINE_MS = 30_000;
const SUMMARY_GRAPHEMES = 120;
const PROFILE_DEADLINE_MS = 6_000;
const MAX_PROFILE_TOOL_PAGES = 32;
const PROBE_DEADLINE_MS = 10_000;
/** An app view waits on this read; the owner's client gives up after 30 s. */
const APP_RESOURCE_DEADLINE_MS = 20_000;
const MAX_PLAN_READ_RETRIES = 2;
const PLAN_RETRY_DELAYS_MS = [150, 350] as const;
const MAX_RETRY_AFTER_MS = 5_000;

export type ExternalMcpContext = {
  sessionId: string;
  projectId: string;
  provider?: string;
  cwd?: string;
  modelSettings?: Readonly<Record<string, string>>;
  runtimeMode?: string;
  /** Mode the session's provider process was launched with (Host launch record). */
  launchMode?: string;
  wiresHostedServers?: boolean;
  wiredServerNames?: readonly string[];
  mcpApps?: boolean;
  /** Host-owned route for legacy wired/app calls with no client operation ID. */
  unkeyedScope?: string;
};

export type ServerEntry = {
  name: string;
  summary: string;
  toolCount: number | null;
  state: "cached" | "unknown";
  scope: "user" | "project";
  access: "on-demand" | "wired" | "provider";
  auth: "none" | "oauth-signed-in" | "oauth-required" | "project-credentials";
};

export type McpConnectionEntry = Pick<ServerEntry, "name" | "scope" | "access" | "auth"> & {
  kind: InventoryDefinition["kind"];
  origin: "provider-file" | "bycoda";
  enabled: boolean;
  drift: "changed" | "removed" | null;
};

export type McpConnectionChange = {
  server: string;
  scope: McpConnectionEntry["scope"];
  operation: "reimport" | "remove" | "enable" | "disable";
};

type McpConnectionReceipt = {
  server: string;
  operation: McpConnectionChange["operation"] | "unchanged";
};

export type ToolSummary = {
  name: string;
  description: string;
  access: "read" | "write";
  signature: string;
};
export type ServerDescription = McpServerPrimitivesSummary & {
  server: string;
  summary: string;
  instructions?: string;
  tools: ToolSummary[];
  toolCount: number;
  truncated: boolean;
};
export type ToolDescription = {
  server: string;
  name: string;
  description: string;
  access: "read" | "write";
  signature: string;
  annotations?: Record<string, unknown>;
  inputSchema?: unknown;
  outputSchema?: unknown;
  /** Set instead of `inputSchema` when the schema exceeds the cap. */
  schemaText?: string;
  schemaTruncated?: boolean;
};

export interface ExternalMcpTools {
  list(ctx: ExternalMcpContext, input: { query?: string }): Promise<{ servers: ServerEntry[] }>;
  describe(
    ctx: ExternalMcpContext,
    input: { server: string; tool?: string; query?: string },
  ): Promise<ServerDescription | ToolDescription>;
  call(
    ctx: ExternalMcpContext,
    input: {
      server: string;
      tool: string;
      arguments: Record<string, unknown>;
      requestId: string;
      cachedOnly?: boolean;
      forPlan?: boolean;
      continuation?: boolean;
      analysis?: MediaAnalysis;
      timeoutSeconds?: number;
      signal?: AbortSignal;
    },
  ): Promise<CallResult>;
  classify(ctx: ExternalMcpContext, server: string, tool: string): Promise<"read" | "write">;
  /** The listed tool entry with its `_meta`, for MCP App requests. */
  appTool?(
    ctx: ExternalMcpContext,
    server: string,
    tool: string,
  ): Promise<Record<string, unknown> | undefined>;
  /** One `resources/read` over the server's own connection, for an MCP App view. */
  readAppResource?(ctx: ExternalMcpContext, server: string, uri: string): Promise<unknown>;
  serverAccess?(ctx: ExternalMcpContext, server: string): Promise<"read" | "write">;
  listPrimitives?(
    ctx: ExternalMcpContext,
    server: string,
    readOnly?: boolean,
  ): Promise<McpServerPrimitivesSummary & { server: string }>;
  readResource?(
    ctx: ExternalMcpContext,
    input: {
      server: string;
      uri: string;
      readOnly?: boolean;
      forPlan?: boolean;
      analysis?: MediaAnalysis;
      timeoutSeconds?: number;
      signal?: AbortSignal;
    },
  ): Promise<CallResult>;
  getPrompt?(
    ctx: ExternalMcpContext,
    input: {
      server: string;
      name: string;
      arguments?: Record<string, unknown>;
      readOnly?: boolean;
      timeoutSeconds?: number;
      signal?: AbortSignal;
    },
  ): Promise<{ server: string; name: string; description?: string; messages: unknown[] }>;
  signIn(ctx: ExternalMcpContext, input: { server: string }): Promise<SignInResult>;
  connections(ctx: ExternalMcpContext): Promise<{ connections: McpConnectionEntry[] }>;
  changeConnection(
    ctx: ExternalMcpContext,
    input: { server: string; enabled?: boolean },
    approve: (change: McpConnectionChange) => Promise<void>,
    authorize: () => Promise<void>,
  ): Promise<McpConnectionReceipt>;
}

export type ExternalMcpToolsOptions = {
  hub: Pick<McpHub, "inventory" | "peek" | "request" | "loadingPolicy"> &
    Partial<
      Pick<
        McpHub,
        | "hubConnects"
        | "oauthStatus"
        | "oauthProjectScoped"
        | "oauthServerRef"
        | "oauthServerRefWithSecrets"
        | "projectCredentialsFor"
        | "configurationGeneration"
        | "releaseProbe"
        | "rejectHttpAuth"
        | "onConnectionReset"
        | "redactDiscovery"
        | "recheckInventory"
        | "discoveryStatus"
        | "manageServer"
        | "dataDir"
      >
    >;
  projectCwd?: (projectId: string) => Promise<string | undefined>;
  /** Auth headers for an http server (Host OAuth fills this). Undefined means not signed in. */
  httpAuth?: (server: OAuthServerRef) => Promise<Record<string, string> | undefined>;
  /** Host OAuth for a session's sign-in request; without it sessions cannot start one. */
  signIn?: McpSignInFlow;
  fetch?: typeof fetch;
  /**
   * Durable replay protection for writes and unclassified calls once their in-memory receipt
   * is evicted or the Host restarts. The Host always wires one; without it protection lasts
   * only as long as the receipt.
   */
  ledger?: McpCallLedger;
  /** Optional smaller in-memory cache for completed calls. Durable write keys stay in the ledger. */
  receiptCapacity?: number;
};

type Tool = {
  name: string;
  _meta?: unknown;
  description?: string;
  inputSchema?: unknown;
  outputSchema?: unknown;
  annotations?: Record<string, unknown>;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const baseSession = (sessionId: string) => sessionId.replace(/#\d+$/, "");

function asTools(value: unknown): Tool[] {
  if (
    !Array.isArray(value) ||
    !value.every(
      (item): item is Tool =>
        isRecord(item) &&
        typeof item.name === "string" &&
        (item.description === undefined || typeof item.description === "string") &&
        (item.inputSchema === undefined || isRecord(item.inputSchema)) &&
        (item.annotations === undefined || isRecord(item.annotations)),
    )
  )
    throw new Error("Invalid MCP catalog.");
  return value;
}

const summaryOf = (peek: HubPeek | undefined, name: string): string => {
  const line = peek?.instructions?.trim().split(/\r?\n/)[0] ?? "";
  return truncateGraphemes(line || peek?.serverInfo?.name || name, SUMMARY_GRAPHEMES);
};

function profileLabel(result: Record<string, unknown>, bearer: string): string | undefined {
  if (result.isError === true) return undefined;
  let profile = result.structuredContent;
  if (profile === undefined && Array.isArray(result.content) && result.content.length === 1) {
    const [part] = result.content;
    if (isRecord(part) && part.type === "text" && typeof part.text === "string") {
      if (part.text.length <= 4096) profile = JSON.parse(part.text) as unknown;
    }
  }
  if (!isRecord(profile) || typeof profile.id !== "string" || !profile.id.trim()) return undefined;
  const secret = bearer.replace(/^Bearer /i, "");
  return [profile.email, profile.name, profile.nickname]
    .find(
      (label): label is string =>
        typeof label === "string" &&
        label.trim().length > 0 &&
        label.length <= 320 &&
        !/[\p{Cc}\p{Cf}]/u.test(label) &&
        !label.includes(secret),
    )
    ?.trim();
}

class MissingStdioReply extends Error {}

type CallReceipt = {
  fingerprint: string;
  mcpApps: boolean;
  timeoutSeconds: number;
  result: Promise<CallResult>;
  settled: boolean;
  waiters: number;
  abort: AbortController;
  resumable: boolean;
  dispatched: boolean;
  continuation: boolean;
};

function cancelledError(signal?: AbortSignal): Error {
  if (signal?.reason instanceof Error) return signal.reason;
  return new McpConnectionError("cancelled", "MCP request cancelled.");
}

function retryDelayMs(
  error: McpTransientError,
  attempt: number,
  leftMs: number,
): number | undefined {
  if (leftMs <= 1) return undefined;
  const requested =
    error.retryAfterMs !== undefined
      ? error.retryAfterMs
      : (PLAN_RETRY_DELAYS_MS[attempt] ?? PLAN_RETRY_DELAYS_MS[PLAN_RETRY_DELAYS_MS.length - 1]);
  if (requested > MAX_RETRY_AFTER_MS || requested >= leftMs) return undefined;
  return Math.max(0, requested);
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(cancelledError(signal));
  if (ms <= 0) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(cancelledError(signal));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** On-demand listing, description and calls of hub-inventory MCP servers for conversation tools. */
export class HubExternalMcpTools implements ExternalMcpTools {
  private readonly receipts = new Map<string, CallReceipt>();
  private readonly httpPeeks = new Map<
    string,
    { peek: HubPeek; at: number; name: string; url?: string }
  >();
  private readonly indexing = new Map<string, Promise<HubPeek>>();
  /** When an http connection without earlier use was last listed ahead of a query. */
  private readonly warmed = new Map<string, number>();
  private readonly pins = new ToolAccessPins();
  private readonly outputs: ObservedOutputs;
  /** Also forwards wired sessions' requests to the http connections the Hub hosts. */
  readonly http: McpHttpClient;

  constructor(private readonly options: ExternalMcpToolsOptions) {
    if (
      options.receiptCapacity !== undefined &&
      (!Number.isSafeInteger(options.receiptCapacity) || options.receiptCapacity < 1)
    )
      throw new RangeError("MCP receipt capacity must be a positive integer.");
    this.http = new McpHttpClient(options);
    // The old list still classifies calls until the next read replaces it.
    this.http.onToolsChanged((def) => {
      for (const entry of this.httpPeeks.values())
        if (entry.name === def.name && entry.url === def.url) entry.at = -Infinity;
    });
    const { dataDir } = options.hub;
    this.outputs = new ObservedOutputs(
      dataDir ? join(dataDir, "mcp-hub", "observed-outputs.json") : undefined,
    );
    options.hub.onConnectionReset?.(() => {
      this.httpPeeks.clear();
    });
  }

  /** Owner-initiated check of the actual runtime; config and cached metadata cannot pass it. */
  async probe(name: string, cwd?: string) {
    const ctx = { sessionId: `mcp-settings-probe-${randomUUID()}`, projectId: "", cwd };
    const { def } = await this.find(ctx, name);
    const rpc =
      def.kind === "http"
        ? await this.http.rpc(
            def,
            cwd,
            PROBE_DEADLINE_MS,
            await this.options.hub.projectCredentialsFor?.(cwd, def),
            true,
          )
        : this.stdioRpc(ctx, def, cwd, PROBE_DEADLINE_MS);
    try {
      const init = await rpc("initialize", INIT_PARAMS);
      if (typeof init.protocolVersion !== "string" || !isRecord(init.capabilities))
        throw new Error("Invalid MCP handshake.");
      const tools = init.capabilities.tools
        ? asTools(await collectMcpTools((params) => rpc("tools/list", params)))
        : [];
      if (def.kind === "stdio" && tools.some((tool) => tool.name === "jira_search")) {
        const credentials = await this.options.hub.projectCredentialsFor?.(cwd, def);
        await checkJiraAccount(def.env, credentials?.values, this.options.fetch);
      }
      return {
        checkedAt: Date.now(),
        toolCount: tools.length,
        tools: tools.map((tool) => truncateGraphemes(tool.name, 200)),
        undeclaredTools: tools
          .filter((tool) => tool.name.length <= 200 && !declaresToolAccess(tool.annotations))
          .map((tool) => tool.name),
      };
    } finally {
      if (def.kind === "stdio") this.options.hub.releaseProbe?.(ctx.sessionId);
      await rpc.close?.();
    }
  }

  /** Settings uses the authenticated connection's declared profile tool. */
  async accountProfile(def: InventoryDefinition, cwd?: string): Promise<string | undefined> {
    let close: Rpc["close"];
    try {
      if (def.kind !== "http" || !def.url) return undefined;
      const url = safeUrl(def.url);
      const ref =
        (await this.options.hub.oauthServerRefWithSecrets?.(def, cwd)) ??
        this.http.oauthRef(def, cwd);
      const auth = await this.options.httpAuth?.(ref);
      if (!auth?.Authorization) return undefined;
      const rpc = await this.http.rpc(
        { ...def, url: url.href, headers: undefined },
        cwd,
        PROFILE_DEADLINE_MS,
        undefined,
        true,
        { auth, signal: AbortSignal.timeout(PROFILE_DEADLINE_MS) },
      );
      close = rpc.close;
      const cursors = new Set<string>();
      let cursor: string | undefined;
      for (let page = 0; page < MAX_PROFILE_TOOL_PAGES; page++) {
        const listing = await rpc("tools/list", cursor ? { cursor } : {});
        const tools = asTools(listing.tools).filter(
          (tool) => isRecord(tool._meta) && tool._meta["openai/profile"] === true,
        );
        if (tools.length > 0) {
          const [tool] = tools;
          if (
            tools.length !== 1 ||
            tool.annotations?.readOnlyHint === false ||
            tool.annotations?.destructiveHint === true ||
            tool.annotations?.consequentialHint === true
          )
            return undefined;
          const result = await rpc("tools/call", { name: tool.name, arguments: {} });
          const current = await this.options.httpAuth?.(ref);
          if (current?.Authorization !== auth.Authorization) return undefined;
          return profileLabel(result, auth.Authorization);
        }
        cursor = typeof listing.nextCursor === "string" ? listing.nextCursor : undefined;
        if (!cursor || cursors.has(cursor)) return undefined;
        cursors.add(cursor);
      }
    } catch {
      // Profile availability is independent of the sign-in state.
    } finally {
      await close?.();
    }
    return undefined;
  }

  /** Names the current session can reach through the gateway without native wiring. */
  async names(ctx: ExternalMcpContext): Promise<string[]> {
    const { defs, cwd } = await this.visible(ctx);
    const policy =
      ctx.wiresHostedServers && !ctx.wiredServerNames
        ? await this.options.hub.loadingPolicy()
        : undefined;
    const names: string[] = [];
    for (const def of defs) {
      if (!/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,99}$/.test(def.name)) continue;
      if (
        ctx.wiredServerNames?.includes(def.name) ||
        (policy && loadsWithSession(policy, def.name))
      )
        continue;
      if (!((await this.options.hub.hubConnects?.(def, cwd)) ?? def.kind === "stdio")) continue;
      names.push(def.name);
      if (names.length >= MAX_LIST_SERVERS) break;
    }
    return names;
  }

  async list(ctx: ExternalMcpContext, input: { query?: string }) {
    const { defs, cwd } = await this.visible(ctx);
    const policy =
      ctx.wiresHostedServers && !ctx.wiredServerNames
        ? await this.options.hub.loadingPolicy()
        : undefined;
    const query = input.query?.trim();
    const candidates: Array<{ entry: ServerEntry; exact: boolean; score: number; order: number }> =
      [];
    for (const def of defs) {
      const hosted = (await this.options.hub.hubConnects?.(def, cwd)) ?? def.kind === "stdio";
      if (!hosted && !def.aliases.some((alias) => alias.provider === ctx.provider)) continue;
      const credential = await this.options.hub.projectCredentialsFor?.(cwd, def);
      const rawPeek = await this.cached(def, cwd, credential);
      const peek = rawPeek
        ? ((await this.options.hub.redactDiscovery?.(cwd, rawPeek)) ?? rawPeek)
        : undefined;
      const privateHttp =
        def.kind === "http" &&
        (credential || (await this.options.hub.oauthProjectScoped?.(def, cwd)));
      const entry: ServerEntry = {
        name: def.name,
        summary: summaryOf(peek, def.name),
        toolCount: peek ? peek.tools.length : null,
        state: peek ? "cached" : "unknown",
        scope:
          credential?.scope ??
          (privateHttp || def.source.endsWith("-project") ? "project" : "user"),
        access: !hosted
          ? "provider"
          : ctx.wiredServerNames?.includes(def.name) ||
              (policy && loadsWithSession(policy, def.name))
            ? "wired"
            : "on-demand",
        auth: credential ? "project-credentials" : await this.authOf(def, cwd),
      };
      if (query) {
        const cachedToolText = Array.isArray(peek?.tools)
          ? peek.tools.slice(0, MAX_INDEXED_TOOLS_PER_SERVER).flatMap((item) => {
              if (!isRecord(item) || typeof item.name !== "string") return [];
              const nameText = truncateGraphemes(item.name, 200, "");
              const desc =
                typeof item.description === "string"
                  ? truncateGraphemes(item.description, MAX_INDEXED_DESCRIPTION_CHARS, "")
                  : "";
              return [desc ? `${nameText} ${desc}` : nameText];
            })
          : [];
        const match = scoreSearchDocument(query, {
          exactKeys: [entry.name],
          identity: entry.name,
          prose: [entry.summary, ...cachedToolText].join(" "),
          fallbackText: `${entry.name} ${entry.summary}`,
        });
        if (!match.exact && match.score === 0) continue;
        candidates.push({
          entry,
          exact: match.exact,
          score: match.score,
          order: candidates.length,
        });
      } else {
        candidates.push({ entry, exact: false, score: 0, order: candidates.length });
        if (candidates.length >= MAX_LIST_SERVERS) break;
      }
    }
    if (query) {
      candidates.sort(
        (a, b) => Number(b.exact) - Number(a.exact) || b.score - a.score || a.order - b.order,
      );
    }
    return { servers: candidates.slice(0, MAX_LIST_SERVERS).map(({ entry }) => entry) };
  }

  /** Refresh and report only metadata, even when a connection is disabled or provider-only. */
  async connections(ctx: ExternalMcpContext) {
    const { hub } = this.options;
    try {
      const { defs, cwd } = await this.connectionInventory(ctx);
      const policy =
        ctx.wiresHostedServers && !ctx.wiredServerNames ? await hub.loadingPolicy() : undefined;
      const connections: McpConnectionEntry[] = [];
      for (const def of defs) {
        const hosted = (await hub.hubConnects?.(def, cwd)) ?? def.kind === "stdio";
        const credential = await hub.projectCredentialsFor?.(cwd, def);
        connections.push({
          name: def.name,
          kind: def.kind,
          scope: def.profile?.scope ?? (def.source.endsWith("-project") ? "project" : "user"),
          origin: def.managed ? "bycoda" : "provider-file",
          enabled: def.profile?.enabled ?? true,
          access: !hosted
            ? "provider"
            : ctx.wiredServerNames?.includes(def.name) ||
                (policy && loadsWithSession(policy, def.name))
              ? "wired"
              : "on-demand",
          auth: credential ? "project-credentials" : await this.authOf(def, cwd),
          drift: def.profile?.source ?? null,
        });
      }
      return { connections };
    } catch {
      throw new Error("MCP connection inventory is unavailable.");
    }
  }

  async changeConnection(
    ctx: ExternalMcpContext,
    { server, enabled }: { server: string; enabled?: boolean },
    approve: (change: McpConnectionChange) => Promise<void>,
    authorize: () => Promise<void>,
  ): Promise<McpConnectionReceipt> {
    const { hub } = this.options;
    if (!hub.manageServer) throw new Error("MCP connection changes are unavailable.");
    const { defs, cwd } = await this.connectionInventory(ctx);
    const def = defs.find((item) => item.name === server);
    const profile = def?.profile;
    if (!profile) throw new Error("Unknown MCP connection in this project.");
    const scopeCwd = profile.scope === "project" ? cwd : undefined;
    if (profile.scope === "project" && !scopeCwd) throw new Error("Project directory required.");
    const action =
      enabled !== undefined
        ? "setEnabled"
        : profile.source === "changed"
          ? "reimport"
          : profile.source === "removed"
            ? "remove"
            : undefined;
    if (!action) return { server, operation: "unchanged" };
    const operation = action === "setEnabled" ? (enabled ? "enable" : "disable") : action;
    await approve({ server, scope: profile.scope, operation });

    // Native approval can take time. Revalidate the effective target and drift before committing.
    const current = (await this.connectionInventory(ctx)).defs.find((item) => item.name === server);
    if (
      current?.profile?.id !== profile.id ||
      current.profile.revision !== profile.revision ||
      (action !== "setEnabled" && current.profile.source !== profile.source)
    ) {
      throw new Error("The MCP connection changed. List connections and try again.");
    }
    try {
      if (action === "remove" && (await hub.discoveryStatus?.(scopeCwd))?.warnings.length)
        throw new Error("Provider files could not be read.");
      await hub.manageServer(
        { action, name: def.managed?.name ?? profile.id, revision: profile.revision, enabled },
        scopeCwd,
        authorize,
      );
    } catch {
      await authorize();
      throw new Error(
        "MCP connection change failed. Check the provider files and list connections again.",
      );
    }
    return { server, operation };
  }

  /**
   * Sends a sign-in request to the owner's devices. The session learns only the state: the
   * owner finishes on a device and the Host keeps the login, for this project.
   */
  async signIn(ctx: ExternalMcpContext, input: { server: string }): Promise<SignInResult> {
    const oauth = this.options.signIn;
    if (!oauth) throw new Error("MCP sign-in is unavailable on this Host.");
    let found = await this.find(ctx, input.server).catch(() => undefined);
    if (!found) {
      // A connection the session just wrote to a provider file is not in the cached inventory.
      this.options.hub.recheckInventory?.();
      found = await this.find(ctx, input.server).catch(() => undefined);
    }
    if (!found) {
      const names = (await this.visible(ctx)).defs
        .filter((def) => def.kind === "http")
        .map((def) => def.name)
        .slice(0, 20);
      throw new Error(
        `Unknown MCP connection.${names.length ? ` HTTP connections here: ${names.join(", ")}.` : ""}`,
      );
    }
    const { def, cwd } = found;
    if (def.kind !== "http") throw new Error(`${def.name} runs locally and has no sign-in.`);
    if (await this.options.hub.projectCredentialsFor?.(cwd, def))
      throw new Error(`${def.name} uses saved credentials instead of a sign-in.`);
    const ref =
      (await this.options.hub.oauthServerRefWithSecrets?.(def, cwd)) ??
      this.http.oauthRef(def, cwd);
    const result = { server: def.name, connection: externalConnectionId(def.name) };
    const signedIn = (await this.authOf(def, cwd)) === "oauth-signed-in";
    // The device that claims the request signs in for the same scope through the project ID.
    if (cwd && !ctx.projectId && !signedIn)
      throw new Error(`Ask the owner to sign in to ${def.name} from Settings > MCP.`);
    return openSessionSignIn(oauth, ref, result, signedIn, {
      server: def.name,
      ...(cwd ? { projectId: ctx.projectId } : {}),
      sessionId: baseSession(ctx.sessionId),
      // A repository file can point a connection anywhere; the owner sees a caution.
      ...(trustsToolAnnotations(def.sources) ? {} : { projectFileSource: true }),
    });
  }

  /** Discovery reads metadata only. The model must explicitly describe a connection to index it. */
  async managedCatalog(ctx: ExternalMcpContext, readOnly: boolean, indexId?: string) {
    const { defs, cwd } = await this.visible(ctx);
    await this.outputs.ready();
    // The same policy the call applies, so the catalog never promises a call without a prompt.
    const requiresOwnerApproval = (access: "read" | "write") =>
      !readOnly &&
      mcpCallApproval({
        mode: ctx.runtimeMode,
        route: "gateway",
        access,
        provider: ctx.provider,
        launchMode: ctx.launchMode,
      }) === "ask";
    const policy =
      ctx.wiresHostedServers && !ctx.wiredServerNames
        ? await this.options.hub.loadingPolicy()
        : undefined;
    const catalog = await Promise.all(
      defs.map(async (def) => {
        const id = externalConnectionId(def.name);
        const connection = { id, name: def.name };
        if (
          ctx.wiredServerNames?.includes(def.name) ||
          (policy && loadsWithSession(policy, def.name))
        )
          return undefined;
        try {
          if (!((await this.options.hub.hubConnects?.(def, cwd)) ?? def.kind === "stdio"))
            return undefined;
          if (readOnly && !trustsToolAnnotations(def.sources)) {
            if (indexId === id) throw new Error(untrustedRepoServerMessage(def.name));
            return { ...connection, untrustedRepoSource: true as const };
          }
          const credential = await this.options.hub.projectCredentialsFor?.(cwd, def);
          const peek =
            indexId === id
              ? await this.snapshot(ctx, def, cwd)
              : await this.cached(def, cwd, credential);
          const discovered = asTools(peek?.tools ?? []);
          const sanitizedPeek =
            peek && this.options.hub.redactDiscovery
              ? await this.options.hub.redactDiscovery(cwd, peek)
              : peek;
          const sanitized = asTools(sanitizedPeek?.tools ?? discovered);
          const seen = new Set<string>();
          let withheldTools = 0;
          const tools = sanitized.flatMap((tool, index) => {
            // Read grant visibility uses the annotation from the unredacted definition.
            const access = this.access(ctx, def, discovered[index]);
            if (readOnly && access !== "read") {
              withheldTools++;
              return [];
            }
            if (
              !tool.name ||
              tool.name !== discovered[index].name ||
              tool.name.length > 200 ||
              seen.has(tool.name)
            )
              return [];
            seen.add(tool.name);
            const managed = managedExternalTool(
              def.name,
              tool,
              access,
              requiresOwnerApproval(access),
            );
            const observedOutput =
              access === "read"
                ? this.outputs.get(this.outputKey(def, cwd, credential), tool.name)
                : undefined;
            return [observedOutput ? { ...managed, observedOutput } : managed];
          });
          return {
            ...connection,
            indexed: !!peek,
            tools,
            ...(withheldTools ? { withheldTools } : {}),
            ...summarizePeekPrimitives(sanitizedPeek),
          };
        } catch (error) {
          if (
            indexId === id &&
            error instanceof Error &&
            error.message.startsWith("Repository MCP server ")
          )
            throw error;
          return { ...connection, indexed: false, tools: [], error: "MCP catalog unavailable." };
        }
      }),
    );
    const untrustedConnections = catalog
      .filter(
        (entry): entry is { id: string; name: string; untrustedRepoSource: true } =>
          !!entry && "untrustedRepoSource" in entry,
      )
      .map(({ id, name }) => ({
        id,
        name,
        reason:
          "Repository MCP config requires owner import in Bycoda Settings > MCP before read-only access.",
      }));
    const available = catalog.filter(
      (entry): entry is Exclude<typeof entry, undefined | { untrustedRepoSource: true }> =>
        entry !== undefined && !("untrustedRepoSource" in entry),
    );
    if (indexId && !available.some((entry) => entry.id === indexId))
      throw new Error(
        `Unknown MCP connection.${similarServerHint(
          available.map(({ name }) => name),
          indexId.replace(/^external:/, ""),
        )} List connections with byfuse({}) or conversation_tools_search.`,
      );
    return {
      tools: available.flatMap((entry) => entry.tools),
      connections: available.map(({ tools, ...entry }) => ({ ...entry, toolCount: tools.length })),
      ...(untrustedConnections.length ? { untrustedConnections } : {}),
    };
  }

  async describe(
    ctx: ExternalMcpContext,
    input: { server: string; tool?: string; query?: string },
  ): Promise<ServerDescription | ToolDescription> {
    const { def, cwd } = await this.find(ctx, input.server);
    const rawPeek = await this.snapshot(ctx, def, cwd, input.tool);
    const rawTools = asTools(rawPeek.tools);
    const peek = (await this.options.hub.redactDiscovery?.(cwd, rawPeek)) ?? rawPeek;
    const tools = asTools(peek.tools);
    // Access classification uses unredacted annotations so redaction cannot downgrade write checks.
    const accessByIndex = rawTools.map((item) => this.access(ctx, def, item));
    if (input.tool !== undefined) {
      const idx = rawTools.findIndex((item) => item.name === input.tool);
      const tool = idx >= 0 ? tools[idx] : undefined;
      if (!tool) throw new Error(`Unknown tool "${input.tool}" on ${def.name}.`);
      const json = JSON.stringify(tool.inputSchema ?? {});
      const fits = json.length <= MAX_SCHEMA_BYTES;
      return {
        server: def.name,
        name: tool.name,
        description: tool.description ?? "",
        access: accessByIndex[idx] ?? "write",
        signature: formatToolSignature(tool.name, tool.inputSchema, {
          includeDescriptions: true,
          maxChars: MAX_SIGNATURE_CHARS,
        }),
        ...(tool.annotations ? { annotations: tool.annotations } : {}),
        ...(isRecord(tool.outputSchema) &&
        JSON.stringify(tool.outputSchema).length <= MAX_SCHEMA_BYTES
          ? { outputSchema: tool.outputSchema }
          : {}),
        ...(fits
          ? { inputSchema: tool.inputSchema ?? {} }
          : { schemaText: truncateGraphemes(json, MAX_SCHEMA_BYTES), schemaTruncated: true }),
      };
    }
    const query = input.query?.trim();
    const indexed = tools.map((tool, order) => ({
      tool,
      access: accessByIndex[order] ?? "write",
      order,
    }));
    const matching = query
      ? indexed
          .map((item) => {
            const boundedDesc = truncateGraphemes(
              item.tool.description ?? "",
              MAX_INDEXED_DESCRIPTION_CHARS,
              "",
            );
            const match = scoreSearchDocument(query, {
              exactKeys: [item.tool.name],
              identity: item.tool.name,
              parameters: extractSchemaPropertyNames(item.tool.inputSchema),
              prose: boundedDesc,
              fallbackText: `${item.tool.name} ${boundedDesc}`,
            });
            return { ...item, exact: match.exact, score: match.score };
          })
          .filter(({ exact, score }) => exact || score > 0)
          .sort(
            (a, b) => Number(b.exact) - Number(a.exact) || b.score - a.score || a.order - b.order,
          )
      : indexed;
    return {
      server: def.name,
      summary: summaryOf(peek, def.name),
      ...(peek.instructions
        ? { instructions: truncateGraphemes(peek.instructions, MAX_INSTRUCTIONS) }
        : {}),
      tools: matching.slice(0, MAX_DESCRIBE_TOOLS).map(({ tool, access }) => ({
        name: tool.name,
        description: truncateGraphemes(tool.description ?? "", 200),
        access,
        signature: formatToolSignature(tool.name, tool.inputSchema, {
          maxChars: MAX_SUMMARY_SIGNATURE_CHARS,
        }),
      })),
      toolCount: tools.length,
      truncated: matching.length > MAX_DESCRIBE_TOOLS,
      ...summarizePeekPrimitives(peek),
    };
  }

  async serverAccess(ctx: ExternalMcpContext, server: string): Promise<"read" | "write"> {
    const { def } = await this.find(ctx, server);
    return trustsToolAnnotations(def.sources) ? "read" : "write";
  }

  async listPrimitives(
    ctx: ExternalMcpContext,
    server: string,
    readOnly = false,
  ): Promise<McpServerPrimitivesSummary & { server: string }> {
    const { def, cwd } = await this.find(ctx, server);
    if (readOnly && !trustsToolAnnotations(def.sources)) {
      throw new Error(untrustedRepoServerMessage(def.name));
    }
    const rawPeek = await this.snapshot(ctx, def, cwd);
    const peek = (await this.options.hub.redactDiscovery?.(cwd, rawPeek)) ?? rawPeek;
    return { server: def.name, ...summarizePeekPrimitives(peek) };
  }

  async readResource(
    ctx: ExternalMcpContext,
    input: {
      server: string;
      uri: string;
      readOnly?: boolean;
      forPlan?: boolean;
      analysis?: MediaAnalysis;
      timeoutSeconds?: number;
      signal?: AbortSignal;
    },
  ): Promise<CallResult> {
    if (input.signal?.aborted) throw cancelledError(input.signal);
    if (!input.uri || input.uri.length > 4096) throw new Error("Invalid MCP resource URI.");
    const { def, cwd } = await this.find(ctx, input.server);
    if ((input.readOnly || input.forPlan) && !trustsToolAnnotations(def.sources)) {
      throw new Error(untrustedRepoServerMessage(def.name));
    }
    const seconds = Math.min(
      MAX_TIMEOUT_SECONDS,
      Math.max(1, Math.round(input.timeoutSeconds ?? DEFAULT_TIMEOUT_SECONDS)),
    );
    const reply = await this.invokeReadMethod(
      ctx,
      def,
      cwd,
      "resources/read",
      { uri: input.uri },
      seconds * 1000,
      input.signal,
    );
    if ("failure" in reply) return reply.failure;
    return await normalizeResourceReadResult(
      reply.result,
      input.forPlan,
      input.analysis,
      input.signal,
    );
  }

  async getPrompt(
    ctx: ExternalMcpContext,
    input: {
      server: string;
      name: string;
      arguments?: Record<string, unknown>;
      readOnly?: boolean;
      timeoutSeconds?: number;
      signal?: AbortSignal;
    },
  ): Promise<{ server: string; name: string; description?: string; messages: unknown[] }> {
    if (input.signal?.aborted) throw cancelledError(input.signal);
    if (!input.name || input.name.length > 200) throw new Error("Invalid MCP prompt name.");
    const { def, cwd } = await this.find(ctx, input.server);
    if (input.readOnly && !trustsToolAnnotations(def.sources)) {
      throw new Error(untrustedRepoServerMessage(def.name));
    }
    const promptArgs = coercePromptArguments(input.arguments, MAX_ARGUMENT_BYTES);
    const seconds = Math.min(
      MAX_TIMEOUT_SECONDS,
      Math.max(1, Math.round(input.timeoutSeconds ?? DEFAULT_TIMEOUT_SECONDS)),
    );
    const reply = await this.invokeReadMethod(
      ctx,
      def,
      cwd,
      "prompts/get",
      {
        name: input.name,
        ...(Object.keys(promptArgs).length ? { arguments: promptArgs } : {}),
      },
      seconds * 1000,
      input.signal,
    );
    if ("failure" in reply) throw new Error(reply.failure.text || "MCP prompt request failed.");
    return {
      server: def.name,
      name: input.name,
      ...(typeof reply.result.description === "string"
        ? { description: truncateGraphemes(reply.result.description, MAX_INSTRUCTIONS) }
        : {}),
      messages: Array.isArray(reply.result.messages) ? reply.result.messages : [],
    };
  }

  private async invokeReadMethod(
    ctx: ExternalMcpContext,
    def: InventoryDefinition,
    cwd: string | undefined,
    method: "resources/read" | "prompts/get",
    params: Record<string, unknown>,
    deadlineMs: number,
    signal?: AbortSignal,
  ): Promise<{ result: Record<string, any> } | { failure: CallResult }> {
    if (def.kind === "http") {
      const credential = await this.options.hub.projectCredentialsFor?.(cwd, def);
      if (signal?.aborted) throw cancelledError(signal);
      const rpc = await this.http.rpc(def, cwd, deadlineMs, credential, false, {
        callerSignal: signal,
      });
      try {
        signal?.throwIfAborted();
        return { result: await rpc(method, params) };
      } finally {
        await rpc.close?.();
      }
    }
    const response = await this.options.hub.request(
      def.name,
      baseSession(ctx.sessionId),
      { jsonrpc: "2.0", id: randomUUID(), method, params },
      cwd,
      deadlineMs,
      false,
      signal,
    );
    if (signal?.aborted) throw cancelledError(signal);
    if (!response || response.error?.code === -32001 || response.error?.code === -32800)
      throw new MissingStdioReply(
        response?.error?.code === -32001 ? "MCP request timed out." : "Missing MCP reply.",
      );
    if (response.error)
      return { failure: callFailure(String(response.error.message ?? "MCP request failed.")) };
    return { result: response.result ?? {} };
  }

  async classify(ctx: ExternalMcpContext, server: string, tool: string): Promise<"read" | "write"> {
    const { def, cwd } = await this.find(ctx, server);
    const peek = await this.snapshot(ctx, def, cwd, tool);
    return this.access(
      ctx,
      def,
      asTools(peek.tools).find((item) => item.name === tool),
    );
  }

  async appTool(ctx: ExternalMcpContext, server: string, tool: string) {
    const { def, cwd } = await this.find(ctx, server);
    const peek = await this.snapshot(ctx, def, cwd, tool);
    return asTools(peek.tools).find((item) => item.name === tool);
  }

  async readAppResource(ctx: ExternalMcpContext, server: string, uri: string) {
    const { def, cwd } = await this.find(ctx, server);
    const credential =
      def.kind === "http" ? await this.options.hub.projectCredentialsFor?.(cwd, def) : undefined;
    const rpc =
      def.kind === "http"
        ? await this.http.rpc(def, cwd, APP_RESOURCE_DEADLINE_MS, credential)
        : this.stdioRpc(ctx, def, cwd, APP_RESOURCE_DEADLINE_MS);
    try {
      return await rpc("resources/read", { uri });
    } finally {
      await rpc.close?.();
    }
  }

  /**
   * Trusted read annotations, pinned to the first classification this session saw. The owner's own
   * choice is not the server changing its mind, so it applies at once in both directions.
   */
  private access(ctx: ExternalMcpContext, def: InventoryDefinition, tool: Tool | undefined) {
    if (!tool) return "write" as const;
    if (
      def.profile?.readTools?.includes(tool.name) &&
      !declaresToolAccess(tool.annotations) &&
      mcpToolAccess(tool.annotations, def.sources, true) === "read"
    )
      return "read" as const;
    const access = mcpToolAccess(tool.annotations, def.sources);
    return this.pins.pin(baseSession(ctx.sessionId), def.name, tool.name, access);
  }

  async call(
    ctx: ExternalMcpContext,
    input: {
      server: string;
      tool: string;
      arguments: Record<string, unknown>;
      requestId: string;
      cachedOnly?: boolean;
      forPlan?: boolean;
      continuation?: boolean;
      analysis?: MediaAnalysis;
      timeoutSeconds?: number;
      signal?: AbortSignal;
    },
  ): Promise<CallResult> {
    if (!input.requestId) throw new Error("requestId is required.");
    if (input.signal?.aborted) throw cancelledError(input.signal);
    const args = input.arguments ?? {};
    const serialized = JSON.stringify(args);
    if (Buffer.byteLength(serialized) > MAX_ARGUMENT_BYTES)
      throw new Error("Tool arguments are too large.");
    const seconds = Math.min(
      MAX_TIMEOUT_SECONDS,
      Math.max(1, Math.round(input.timeoutSeconds ?? DEFAULT_TIMEOUT_SECONDS)),
    );
    const { def, cwd } = await this.find(ctx, input.server);
    if (input.signal?.aborted) throw cancelledError(input.signal);
    // Everything that identifies the call and survives a Host restart; the ledger keys it.
    const durableCall = JSON.stringify([
      input.server,
      input.tool,
      ctx.unkeyedScope ? stableJson(args) : serialized,
      ctx.projectId,
      // Presentation is not part of a write. Keep the original workflow fingerprint.
      false,
      cwd,
      def.profile?.id,
      def.profile?.revision,
      input.analysis,
    ]);
    const fingerprint = createHash("sha256")
      .update(JSON.stringify([durableCall, this.options.hub.configurationGeneration?.()]))
      .digest("hex");
    const key = `${baseSession(ctx.sessionId)}\0${input.requestId}`;
    const reuse = (receipt: CallReceipt) => {
      if (input.forPlan && !receipt.resumable)
        throw new Error("MCP plans require trusted read-only tools.");
      // A completed trusted read has no remaining upstream timeout to enforce.
      if (
        receipt.fingerprint !== fingerprint ||
        (receipt.resumable && receipt.mcpApps !== (ctx.mcpApps === true)) ||
        (receipt.timeoutSeconds !== seconds && !(receipt.resumable && receipt.settled))
      )
        throw new Error("requestId was already used for a different call.");
      return this.awaitReceipt(key, receipt, input.signal).then((value) => {
        if (ctx.mcpApps || !value.appView) return value;
        const { appView: _view, ...data } = value;
        return data;
      });
    };
    const known = this.receipts.get(key);
    if (known) return await reuse(known);
    if (input.cachedOnly) throw new Error("MCP read expired or missing. Request a fresh read.");
    // A tool the cached list does not hold may be new: read the list once before classifying.
    if (def.kind === "http" && (await this.cached(def, cwd, await this.credentialFor(def, cwd))))
      await this.snapshot(ctx, def, cwd, input.tool);
    const trustedRead = await this.isTrustedRead(ctx, def, cwd, input.tool, input.forPlan);
    if (input.signal?.aborted) throw cancelledError(input.signal);
    const raced = this.receipts.get(key);
    if (raced) return await reuse(raced);
    // The effective connection can change between plan preflight and dispatch.
    if (input.forPlan && !trustedRead)
      throw new Error("MCP plans require trusted read-only tools.");
    const capacity = Math.min(MAX_RECEIPTS, this.options.receiptCapacity ?? MAX_RECEIPTS);
    const entries = this.receipts.size >= capacity ? [...this.receipts] : [];
    // Prefer dropping continuation pages. A stream's first receipt keys the summary, and a
    // long read should not displace earlier write receipts that can still return a result.
    const evicted =
      entries.find(([, receipt]) => receipt.settled && receipt.continuation) ??
      entries.find(([, receipt]) => receipt.settled && receipt.resumable) ??
      entries.find(([, receipt]) => receipt.settled);
    if (entries.length && !evicted)
      throw new Error("Too many MCP calls are in flight. Try again after they finish.");
    // Reserve before any await so a concurrent same-ID attempt finds this receipt; a refusal
    // (already ran, unknown outcome, different call, ledger unavailable) sends nothing.
    // A generated UUID is unique per invocation. Use a separate content-based
    // ledger key only for legacy calls, never to serve a previous result.
    const ledgerKey = ctx.unkeyedScope
      ? JSON.stringify([baseSession(ctx.sessionId), ctx.unkeyedScope, durableCall])
      : key;
    if (trustedRead) this.options.ledger?.checkRead(ledgerKey, !!ctx.unkeyedScope);
    const reservation: CallReservation | undefined = trustedRead
      ? undefined
      : this.options.ledger?.reserve(ledgerKey, durableCall, !!ctx.unkeyedScope);
    if (evicted) this.receipts.delete(evicted[0]);
    const abort = new AbortController();
    const receipt: CallReceipt = {
      fingerprint,
      mcpApps: ctx.mcpApps === true,
      timeoutSeconds: seconds,
      settled: false,
      waiters: 0,
      abort,
      resumable: trustedRead,
      dispatched: false,
      continuation: trustedRead && input.forPlan === true && input.continuation === true,
      result: undefined as unknown as Promise<CallResult>,
    };
    const execution = this.execute(
      ctx,
      def,
      cwd,
      input.tool,
      args,
      seconds * 1000,
      input.forPlan,
      input.analysis,
      abort.signal,
      input.forPlan === true && trustedRead,
      () => {
        // Durable before the request leaves; a failure here stops the send. A request resent
        // after the server refused its expired session is already recorded.
        if (receipt.dispatched) return;
        reservation?.markDispatched();
        receipt.dispatched = true;
      },
      trustedRead,
    );
    // For writes, retain a failed receipt so a retry cannot repeat the side effect.
    // For trusted reads, clear failed/cancelled attempts so the same requestId can resume
    // without overwriting or poisoning any successful cached receipt.
    receipt.result = execution.then(
      (value) => {
        receipt.settled = true;
        if (receipt.dispatched) reservation?.settle(value.isError ? "error" : "ok");
        else reservation?.release();
        if (
          (!receipt.dispatched || (receipt.resumable && value.isError)) &&
          this.receipts.get(key) === receipt
        ) {
          this.receipts.delete(key);
        }
        return value;
      },
      (error: unknown) => {
        receipt.settled = true;
        const delivery = receipt.dispatched ? mcpDelivery(error) : "not-run";
        if (delivery === "replied") reservation?.settle("error");
        else if (delivery === "not-run") reservation?.release();
        else reservation?.abandon();
        if ((receipt.resumable || delivery === "not-run") && this.receipts.get(key) === receipt) {
          this.receipts.delete(key);
        }
        if (error instanceof MissingStdioReply) {
          if (!receipt.dispatched || receipt.resumable) return callFailure(error.message);
          return {
            ...callFailure(
              `${error.message} Write outcome unknown. Check the target before any new write.`,
            ),
            outcomeUnknown: true,
          };
        }
        if (!receipt.resumable && receipt.dispatched && def.kind === "stdio")
          throw new Error(
            "MCP write dispatched, outcome unknown. Check the target before any new write.",
          );
        throw error;
      },
    );
    // Keep detached/aborted receipt rejections handled when every caller leaves early.
    void receipt.result.catch(() => undefined);
    this.receipts.set(key, receipt);
    return await this.awaitReceipt(key, receipt, input.signal);
  }

  private async isTrustedRead(
    ctx: ExternalMcpContext,
    def: InventoryDefinition,
    cwd: string | undefined,
    toolName: string,
    forPlan = false,
  ): Promise<boolean> {
    if (!trustsToolAnnotations(def.sources)) return false;
    const credential =
      def.kind === "http" ? await this.options.hub.projectCredentialsFor?.(cwd, def) : undefined;
    const peek =
      (await this.cached(def, cwd, credential)) ??
      (forPlan ? await this.snapshot(ctx, def, cwd) : undefined);
    if (!peek) return false;
    let tools: Tool[];
    try {
      tools = asTools(peek.tools);
    } catch {
      return false;
    }
    return (
      this.access(
        ctx,
        def,
        tools.find((item) => item.name === toolName),
      ) === "read"
    );
  }

  private async awaitReceipt(
    key: string,
    receipt: CallReceipt,
    signal?: AbortSignal,
  ): Promise<CallResult> {
    if (signal?.aborted) throw cancelledError(signal);
    if (receipt.settled) return await receipt.result;
    receipt.waiters++;
    let waiting = true;
    const leave = () => {
      if (!waiting) return false;
      waiting = false;
      receipt.waiters--;
      return true;
    };
    if (!signal) {
      try {
        return await receipt.result;
      } finally {
        leave();
      }
    }
    return await new Promise<CallResult>((resolve, reject) => {
      const onAbort = () => {
        if (!leave()) return;
        signal.removeEventListener("abort", onAbort);
        if (!receipt.settled && receipt.waiters === 0) {
          if (receipt.resumable && this.receipts.get(key) === receipt) {
            this.receipts.delete(key);
          }
          // A dispatched write can still commit. Keep its true result for same-ID recovery.
          if (receipt.resumable || !receipt.dispatched) receipt.abort.abort(signal.reason);
          else {
            reject(
              new Error(
                "MCP write dispatched, outcome unknown. Check with the same requestId only.",
              ),
            );
            return;
          }
        }
        reject(cancelledError(signal));
      };
      signal.addEventListener("abort", onAbort, { once: true });
      receipt.result.then(
        (value) => {
          signal.removeEventListener("abort", onAbort);
          if (leave()) resolve(value);
        },
        (error: unknown) => {
          signal.removeEventListener("abort", onAbort);
          if (leave()) reject(error);
        },
      );
    });
  }

  private async execute(
    ctx: ExternalMcpContext,
    def: InventoryDefinition,
    cwd: string | undefined,
    tool: string,
    args: Record<string, unknown>,
    deadlineMs: number,
    forPlan = false,
    analysis?: MediaAnalysis,
    signal?: AbortSignal,
    retryTransient = false,
    onDispatch?: () => void,
    observe = false,
  ): Promise<CallResult> {
    const startedAt = monotonicNow();
    const maxAttempts = retryTransient ? MAX_PLAN_READ_RETRIES + 1 : 1;
    let reply!: Record<string, any>;
    let credential: ProjectCredential = undefined;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      if (signal?.aborted) throw cancelledError(signal);
      const remainingMs = Math.max(1, Math.ceil(deadlineMs - elapsedSince(startedAt)));
      try {
        const outcome = await this.executeOnce(
          ctx,
          def,
          cwd,
          tool,
          args,
          remainingMs,
          signal,
          onDispatch,
        );
        if ("failure" in outcome) return outcome.failure;
        reply = outcome.reply;
        credential = outcome.credential;
        break;
      } catch (error) {
        if (signal?.aborted) throw cancelledError(signal);
        const canRetry =
          attempt + 1 < maxAttempts && retryTransient && error instanceof McpTransientError;
        if (!canRetry) throw error;
        const delayMs = retryDelayMs(error, attempt, deadlineMs - elapsedSince(startedAt));
        if (delayMs === undefined) throw error;
        await sleepAbortable(delayMs, signal);
      }
    }
    if (signal?.aborted) throw cancelledError(signal);
    if (observe && reply.isError !== true)
      this.outputs.observe(this.outputKey(def, cwd, credential), tool, reply);
    const content: unknown[] = Array.isArray(reply.content) ? reply.content : [];
    // A failed or unsupported view must never replace a successful tool result.
    const appView =
      ctx.mcpApps && reply.isError !== true
        ? await this.readApp(ctx, def, cwd, credential, tool, { ...reply, content }, signal).catch(
            () => undefined,
          )
        : undefined;
    if (signal?.aborted) throw cancelledError(signal);
    return callResult(
      reply,
      content,
      appView,
      forPlan,
      await readMedia(content, analysis, undefined, signal),
    );
  }

  private async executeOnce(
    ctx: ExternalMcpContext,
    def: InventoryDefinition,
    cwd: string | undefined,
    tool: string,
    args: Record<string, unknown>,
    deadlineMs: number,
    signal?: AbortSignal,
    onDispatch?: () => void,
  ): Promise<
    { reply: Record<string, any>; credential: ProjectCredential } | { failure: CallResult }
  > {
    const params = { name: tool, arguments: args };
    if (def.kind === "http") {
      const credential = await this.options.hub.projectCredentialsFor?.(cwd, def);
      if (signal?.aborted) throw cancelledError(signal);
      const rpc = await this.http.rpc(def, cwd, deadlineMs, credential, false, {
        callerSignal: signal,
      });
      try {
        signal?.throwIfAborted();
        return { reply: await rpc("tools/call", params, onDispatch), credential };
      } finally {
        await rpc.close?.();
      }
    }
    const response = await this.options.hub.request(
      def.name,
      baseSession(ctx.sessionId),
      { jsonrpc: "2.0", id: randomUUID(), method: "tools/call", params },
      cwd,
      deadlineMs,
      false,
      signal,
      onDispatch,
    );
    if (signal?.aborted) throw cancelledError(signal);
    if (!response || response.error?.code === -32001 || response.error?.code === -32800)
      throw new MissingStdioReply(
        response?.error?.code === -32001 ? "MCP request timed out." : "Missing MCP reply.",
      );
    if (response?.error)
      return { failure: callFailure(String(response.error.message ?? "MCP call failed.")) };
    return { reply: response?.result ?? {}, credential: undefined };
  }

  private async readApp(
    ctx: ExternalMcpContext,
    def: InventoryDefinition,
    cwd: string | undefined,
    credential: ProjectCredential,
    tool: string,
    result: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<CallResult["appView"]> {
    const catalog = await this.cached(def, cwd, credential);
    return await readAppView(
      catalog?.tools.find((entry) => isRecord(entry) && entry.name === tool),
      result,
      () =>
        def.kind === "http"
          ? this.http.rpc(def, cwd, 5000, credential, false, { callerSignal: signal })
          : this.stdioRpc(ctx, def, cwd, 5000, signal),
    );
  }

  /** Inventory narrowed by the crew allowlist; project servers come from the session's folder. */
  private async connectionInventory(ctx: ExternalMcpContext) {
    try {
      this.options.hub.recheckInventory?.();
      return await this.visible(ctx, true);
    } catch {
      throw new Error("MCP connection inventory is unavailable.");
    }
  }

  private async visible(ctx: ExternalMcpContext, includeDisabled?: true) {
    const cwd = ctx.cwd ?? (await this.options.projectCwd?.(ctx.projectId).catch(() => undefined));
    const allow = crewMcpServers(ctx.modelSettings);
    const inventory = includeDisabled
      ? await this.options.hub.inventory(cwd, true)
      : await this.options.hub.inventory(cwd);
    const defs = inventory.filter(
      (def) => !isLegacyControlClient(def) && (!allow || allow.includes(def.name)),
    );
    return { defs, cwd };
  }

  private async find(ctx: ExternalMcpContext, name: string) {
    const { defs, cwd } = await this.visible(ctx);
    const def = defs.find((item) => item.name === name);
    if (!def) {
      const names = defs.map((item) => item.name);
      throw new Error(`Unknown MCP server.${similarServerHint(names, name)}`);
    }
    return { def, cwd };
  }

  /**
   * Another project, configuration or saved credential may see other fields. Unlike the listing
   * cache this ignores the configuration generation, which every OAuth token refresh raises.
   */
  private outputKey(def: InventoryDefinition, cwd?: string, credential?: ProjectCredential) {
    return JSON.stringify([
      cwd,
      def.name,
      def.url ?? [def.command, def.args],
      def.kind === "http" ? credential?.revision : undefined,
      def.profile?.id,
    ]);
  }

  /**
   * Lists the tools of connections this project has queried before, so a new client can see them.
   * With `unused` it also lists http connections no one has queried yet, each at most once in
   * `WARM_RETRY_MS`, so an unreachable server does not delay every client.
   * It waits at most `waitMs`; a slower server is ready for the next client.
   */
  async prepareUsed(ctx: ExternalMcpContext, readOnly: boolean, waitMs: number, unused = false) {
    const prepare = async (def: InventoryDefinition, cwd: string | undefined) => {
      // A stdio listing is saved on disk. Only http listings are lost with the process.
      if (def.kind !== "http" || ctx.wiredServerNames?.includes(def.name)) return;
      if (readOnly && !trustsToolAnnotations(def.sources)) return;
      const credential = await this.options.hub.projectCredentialsFor?.(cwd, def);
      const key = this.outputKey(def, cwd, credential);
      const used = this.outputs.has(key);
      if (!used && !unused) return;
      if (this.http.signInRequired(def, cwd)) return;
      const listed = await this.cached(def, cwd, credential);
      if (listed && !this.outdated(this.http.cacheKey(def, cwd, credential))) return;
      if (!((await this.options.hub.hubConnects?.(def, cwd)) ?? false)) return;
      if (!used) {
        const tried = this.warmed.get(key);
        if (tried !== undefined && elapsedSince(tried) < WARM_RETRY_MS) return;
        if (this.warmed.size >= MAX_HTTP_CACHE_ENTRIES) this.warmed.clear();
        this.warmed.set(key, monotonicNow());
      }
      await this.snapshot(ctx, def, cwd);
    };
    // Reading the inventory is part of the wait: it scans files and can be the slowest step.
    const pending = (async () => {
      const { defs, cwd } = await this.visible(ctx);
      await this.outputs.ready();
      await Promise.allSettled(defs.map((def) => prepare(def, cwd)));
    })();
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      // The listing that follows reads the same inventory and reports its failure.
      pending.catch(() => undefined),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, waitMs);
      }),
    ]);
    clearTimeout(timer);
  }

  private async authOf(
    def: InventoryDefinition,
    cwd: string | undefined,
  ): Promise<ServerEntry["auth"]> {
    if (def.kind !== "http") return "none";
    const state = await this.options.hub
      .oauthStatus?.(this.http.oauthRef(def, cwd))
      .catch(() => undefined);
    if (state === "signed-in") return "oauth-signed-in";
    if (state === "error" || state === "expired") return "oauth-required";
    return this.http.signInRequired(def, cwd) ? "oauth-required" : "none";
  }

  private async credentialFor(def: InventoryDefinition, cwd: string | undefined) {
    return def.kind === "http"
      ? await this.options.hub.projectCredentialsFor?.(cwd, def)
      : undefined;
  }

  private async cached(
    def: InventoryDefinition,
    cwd: string | undefined,
    credential?: ProjectCredential,
  ) {
    return def.kind === "http"
      ? this.httpPeeks.get(this.http.cacheKey(def, cwd, credential))?.peek
      : await this.options.hub.peek(def.name, cwd);
  }

  /** An http list is read again once it is old or the server says it changed. */
  private outdated(key: string): boolean {
    const entry = this.httpPeeks.get(key);
    return !!entry && elapsedSince(entry.at) >= HTTP_LIST_MAX_AGE_MS;
  }

  /**
   * Cached listing, or one real start (with a deadline) when nothing is cached yet. An http
   * listing that is outdated, or lacks the `tool` the caller names, is read once more.
   */
  private async snapshot(
    ctx: ExternalMcpContext,
    def: InventoryDefinition,
    cwd: string | undefined,
    tool?: string,
  ): Promise<HubPeek> {
    const credential =
      def.kind === "http" ? await this.options.hub.projectCredentialsFor?.(cwd, def) : undefined;
    const key = this.http.cacheKey(def, cwd, credential);
    const missing = (peek: HubPeek | undefined) =>
      def.kind === "http" &&
      tool !== undefined &&
      !!peek &&
      !peek.tools.some((item) => isRecord(item) && item.name === tool);
    let pending = this.indexing.get(key);
    if (pending) return await pending;
    const reread = missing(this.httpPeeks.get(key)?.peek) || this.outdated(key);
    pending = this.loadSnapshot(ctx, def, cwd, credential, key, reread).finally(() =>
      this.indexing.delete(key),
    );
    this.indexing.set(key, pending);
    return await pending;
  }

  private async loadSnapshot(
    ctx: ExternalMcpContext,
    def: InventoryDefinition,
    cwd: string | undefined,
    credential: ProjectCredential | undefined,
    key: string,
    reread: boolean,
  ): Promise<HubPeek> {
    const known = await this.cached(def, cwd, credential);
    if (known && !reread) return known;
    try {
      return await this.readList(ctx, def, cwd, credential, key);
    } catch (error) {
      if (!known) throw error;
      // A server that cannot answer now keeps its last list until it is old again.
      const entry = this.httpPeeks.get(key);
      if (entry) entry.at = monotonicNow();
      return known;
    }
  }

  private async readList(
    ctx: ExternalMcpContext,
    def: InventoryDefinition,
    cwd: string | undefined,
    credential: ProjectCredential | undefined,
    key: string,
  ): Promise<HubPeek> {
    const rpc =
      def.kind === "http"
        ? await this.http.rpc(def, cwd, DISCOVERY_DEADLINE_MS, credential)
        : this.stdioRpc(ctx, def, cwd);
    try {
      const init = await rpc("initialize", INIT_PARAMS);
      // The stdio initialize path fills the shared cache when it starts a child.
      if (def.kind === "stdio") {
        const populated = await this.cached(def, cwd);
        if (populated) return populated;
      }
      const caps = isRecord(init.capabilities) ? init.capabilities : undefined;
      const listed =
        caps && !caps.tools ? [] : await collectMcpTools((params) => rpc("tools/list", params));
      const [resources, resourceTemplates, prompts] = await Promise.all([
        caps?.resources
          ? collectMcpList("resources", "resource list", (params) =>
              rpc("resources/list", params),
            ).catch(() => undefined)
          : Promise.resolve(undefined),
        caps?.resources
          ? collectMcpList("resourceTemplates", "resource template list", (params) =>
              rpc("resources/templates/list", params),
            ).catch(() => undefined)
          : Promise.resolve(undefined),
        caps?.prompts
          ? collectMcpList("prompts", "prompt list", (params) => rpc("prompts/list", params)).catch(
              () => undefined,
            )
          : Promise.resolve(undefined),
      ]);
      const peek: HubPeek = {
        serverInfo: isRecord(init.serverInfo) ? init.serverInfo : undefined,
        ...(typeof init.instructions === "string" ? { instructions: init.instructions } : {}),
        tools: asTools(listed),
        ...(resources ? { resources } : {}),
        ...(resourceTemplates ? { resourceTemplates } : {}),
        ...(prompts ? { prompts } : {}),
      };
      const redacted = (await this.options.hub.redactDiscovery?.(cwd, peek)) ?? peek;
      if (def.kind === "http") {
        this.httpPeeks.set(key, {
          peek: redacted,
          at: monotonicNow(),
          name: def.name,
          url: def.url,
        });
        if (this.httpPeeks.size > MAX_HTTP_CACHE_ENTRIES)
          this.httpPeeks.delete(this.httpPeeks.keys().next().value!);
      }
      return redacted;
    } finally {
      await rpc.close?.();
    }
  }

  private stdioRpc(
    ctx: ExternalMcpContext,
    def: InventoryDefinition,
    cwd: string | undefined,
    probeDeadline?: number,
    signal?: AbortSignal,
  ): Rpc {
    const deadline = probeDeadline === undefined ? undefined : performance.now() + probeDeadline;
    return async (method, params) => {
      const remaining =
        deadline === undefined ? DISCOVERY_DEADLINE_MS : deadline - performance.now();
      if (remaining <= 0) throw new Error("MCP connection test timed out.");
      const response = await this.options.hub.request(
        def.name,
        baseSession(ctx.sessionId),
        { jsonrpc: "2.0", id: randomUUID(), method, params },
        cwd,
        remaining,
        probeDeadline !== undefined,
        signal,
      );
      if (!response || response.error)
        throw new Error(truncateGraphemes(String(response?.error?.message ?? "MCP failed."), 300));
      return response.result ?? {};
    };
  }
}

const gatewayTools = new WeakMap<McpHub, HubExternalMcpTools>();

/** Share discovery and receipts across the Host's authenticated MCP transports. */
export function hubGatewayTools(hub: McpHub): HubExternalMcpTools {
  let tools = gatewayTools.get(hub);
  if (!tools) {
    tools = new HubExternalMcpTools({
      hub,
      httpAuth: (ref) => hub.httpAuth(ref),
      signIn: deviceSignInFlow(hub),
      // Without a data directory every write fails closed instead of losing protection.
      ledger: new McpCallLedger(hub.dataDir ? callLedgerPath(hub.dataDir) : ""),
    });
    gatewayTools.set(hub, tools);
  }
  return tools;
}
