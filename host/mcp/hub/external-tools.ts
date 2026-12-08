import { createHash, randomUUID } from "node:crypto";
import { crewMcpServers } from "../../crews/crew-native-tools";
import { truncateGraphemes } from "../../../src/shared/lib/text/truncate";
import { isoTimestamp } from "../../../src/shared/lib/time/timestamps";
import { CLIENT_DEADLINE_MS, type HubPeek, type McpHub } from "./hub";
import type { InventoryDefinition } from "./inventory";
import { collectMcpTools } from "./tool-pages";
import { isLegacyControlClient } from "./policy";
import { loadsWithSession } from "./load-policy";
import { expandPlaceholders } from "./inventory-sources";
import type { OAuthServerRef } from "./oauth/manager";
import { safeUrl } from "./oauth/net";
import { McpHttpSessions, type McpHttpConnection } from "./http-sessions";
import { permitsPrivateHeaders } from "./project-credentials";
import { redactSecretValues } from "../../secrets/secret-redact";
import { externalConnectionId, managedExternalTool } from "../../conversation/tool-management";
import {
  extractSchemaPropertyNames,
  formatToolSignature,
} from "../../conversation/tool-schema-signature";
import { scoreSearchDocument } from "../../conversation/tool-search";
import { appResourceHtml, appResourceUri } from "./app-resource";
import { openSystemBrowser } from "../../dev-servers/dev-server-browser";

export const MAX_LIST_SERVERS = 100;
export const MAX_DESCRIBE_TOOLS = 60;
export const MAX_INSTRUCTIONS = 2_000;
export const MAX_SCHEMA_BYTES = 16 * 1024;
const MAX_SUMMARY_SIGNATURE_CHARS = 240;
const MAX_SIGNATURE_CHARS = 4_096;
const MAX_INDEXED_TOOLS_PER_SERVER = 200;
const MAX_INDEXED_DESCRIPTION_CHARS = 300;
export const MAX_ARGUMENT_BYTES = 256 * 1024;
export const MAX_RESULT_GRAPHEMES = 32_000;
const MAX_STRUCTURED_BYTES = 128 * 1024;
const MAX_IMAGE_BASE64_BYTES = 512 * 1024;
const MAX_APP_RESULT_BYTES = 1024 * 1024;
export const DEFAULT_TIMEOUT_SECONDS = 60;
export const MAX_TIMEOUT_SECONDS = 110;
const MAX_RECEIPTS = 500;
const DISCOVERY_DEADLINE_MS = 30_000;
const MAX_HTTP_BYTES = 4 * 1024 * 1024;
const MAX_HTTP_CACHE_ENTRIES = 500;
const SUMMARY_GRAPHEMES = 120;
const PROFILE_DEADLINE_MS = 6_000;
const MAX_PROFILE_TOOL_PAGES = 32;
const PROBE_DEADLINE_MS = 10_000;

export class McpConnectionError extends Error {
  constructor(
    readonly reason: "sign-in" | "forbidden" | "credentials" | "timeout",
    message: string,
  ) {
    super(message);
  }
}

export type ExternalMcpContext = {
  sessionId: string;
  projectId: string;
  provider?: string;
  cwd?: string;
  modelSettings?: Readonly<Record<string, string>>;
  runtimeMode?: string;
  wiresHostedServers?: boolean;
  wiredServerNames?: readonly string[];
  mcpApps?: boolean;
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
/** `opened` and `waiting` mean the owner still has to finish on the provider's page. */
export type SignInResult = {
  server: string;
  signIn: "signed-in" | "opened" | "waiting";
  /** The ID to index with the Hub describe tool once the owner has signed in. */
  connection: string;
  expiresAt?: string;
};
export type ServerDescription = {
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
  /** Set instead of `inputSchema` when the schema exceeds the cap. */
  schemaText?: string;
  schemaTruncated?: boolean;
};
export type CallResult = {
  text: string;
  isError: boolean;
  truncated: boolean;
  structuredContent?: Record<string, unknown>;
  images?: McpResultImage[];
  appView?: { html: string; result: Record<string, unknown> };
  /** Unsupported or oversized content parts that were not returned. */
  omittedParts: number;
};

type McpResultImage = { type: "image"; data: string; mimeType: "image/png" | "image/jpeg" };

function resultImage(part: Record<string, unknown>, budget: number): McpResultImage | undefined {
  const { mimeType, data } = part;
  if (part.type !== "image" || typeof data !== "string" || data.length > budget) return;
  if (mimeType !== "image/png" && mimeType !== "image/jpeg") return;
  if (data.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return;
  if (!data.startsWith(mimeType === "image/png" ? "iVBORw0KGgo" : "/9j/")) return;
  return { type: "image", data, mimeType };
}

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
      timeoutSeconds?: number;
    },
  ): Promise<CallResult>;
  classify(ctx: ExternalMcpContext, server: string, tool: string): Promise<"read" | "write">;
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
      >
    >;
  projectCwd?: (projectId: string) => Promise<string | undefined>;
  /** Auth headers for an http server (Host OAuth fills this). Undefined means not signed in. */
  httpAuth?: (server: OAuthServerRef) => Promise<Record<string, string> | undefined>;
  /** Host OAuth for a session's sign-in request; without it sessions cannot start one. */
  signIn?: {
    start(server: OAuthServerRef): Promise<{ authorizationUrl: string; expiresAt: number }>;
    pendingUntil(server: OAuthServerRef): number | undefined;
    cancel(server: OAuthServerRef, state: string): boolean;
    /** Opens the provider's page for the owner; the address never goes back to the session. */
    open(url: string): Promise<unknown>;
  };
  fetch?: typeof fetch;
};

type Tool = {
  name: string;
  _meta?: unknown;
  description?: string;
  inputSchema?: unknown;
  annotations?: Record<string, unknown>;
};

/** A tool runs without owner approval only when its server marks it read-only and not destructive. */
const toolAccess = (tool: Tool | undefined): "read" | "write" =>
  tool?.annotations?.readOnlyHint === true && tool.annotations.destructiveHint !== true
    ? "read"
    : "write";
type Rpc = ((method: string, params: Record<string, unknown>) => Promise<Record<string, any>>) & {
  close?: () => Promise<void>;
};
type ProjectCredential = Awaited<ReturnType<McpHub["projectCredentialsFor"]>>;

const CLIENT_INFO = { name: "bycoda-mcp-on-demand", version: "1" };
const INIT_PARAMS = {
  protocolVersion: "2025-06-18",
  capabilities: {
    extensions: { "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] } },
  },
  clientInfo: CLIENT_INFO,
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

/** On-demand listing, description and calls of hub-inventory MCP servers for conversation tools. */
export class HubExternalMcpTools implements ExternalMcpTools {
  private readonly receipts = new Map<
    string,
    { fingerprint: string; result: Promise<CallResult>; settled: boolean }
  >();
  private readonly httpPeeks = new Map<string, HubPeek>();
  private readonly indexing = new Map<string, Promise<HubPeek>>();
  private readonly authRequired = new Set<string>();
  private readonly httpSessions = new McpHttpSessions();

  constructor(private readonly options: ExternalMcpToolsOptions) {
    options.hub.onConnectionReset?.(() => {
      this.httpSessions.clear();
      this.httpPeeks.clear();
      this.authRequired.clear();
    });
  }

  /** Owner-initiated check of the actual runtime; config and cached metadata cannot pass it. */
  async probe(name: string, cwd?: string) {
    const ctx = { sessionId: `mcp-settings-probe-${randomUUID()}`, projectId: "", cwd };
    const { def } = await this.find(ctx, name);
    const rpc =
      def.kind === "http"
        ? await this.httpRpc(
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
      return {
        checkedAt: Date.now(),
        toolCount: tools.length,
        tools: tools.map((tool) => truncateGraphemes(tool.name, 200)),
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
        (await this.options.hub.oauthServerRefWithSecrets?.(def, cwd)) ?? this.oauthRef(def, cwd);
      const auth = await this.options.httpAuth?.(ref);
      if (!auth?.Authorization) return undefined;
      const rpc = await this.httpRpc(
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

  /**
   * One request from a wired session to an http connection the Hub hosts. The Hub keeps the
   * upstream session and its credentials, so the caller only ever sees results.
   */
  async forward(
    def: InventoryDefinition,
    cwd: string | undefined,
    message: Record<string, any>,
  ): Promise<Record<string, unknown> | undefined> {
    // The Hub runs the upstream handshake itself; a client notification has nothing to reach.
    if (message.id === undefined) return undefined;
    const reply = (result: unknown) => ({ jsonrpc: "2.0", id: message.id, result });
    if (message.method === "ping") return reply({});
    const credential = await this.options.hub.projectCredentialsFor?.(cwd, def);
    const rpc = await this.httpRpc(def, cwd, CLIENT_DEADLINE_MS, credential);
    try {
      return reply(await rpc(message.method, isRecord(message.params) ? message.params : {}));
    } finally {
      await rpc.close?.();
    }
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
   * Opens the provider's sign-in page for the owner. The session learns only the state: the
   * owner finishes in the browser and the Host keeps the login, for this project.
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
      (await this.options.hub.oauthServerRefWithSecrets?.(def, cwd)) ?? this.oauthRef(def, cwd);
    const result = { server: def.name, connection: externalConnectionId(def.name) };
    if ((await this.authOf(def, cwd)) === "oauth-signed-in")
      return { ...result, signIn: "signed-in" };
    // Starting again would close the address the owner's open page returns to.
    const waiting = oauth.pendingUntil(ref);
    if (waiting) return { ...result, signIn: "waiting", expiresAt: isoTimestamp(waiting) };
    const { authorizationUrl, expiresAt } = await oauth.start(ref);
    try {
      await oauth.open(authorizationUrl);
    } catch {
      oauth.cancel(ref, new URL(authorizationUrl).searchParams.get("state") ?? "");
      throw new Error(
        "The sign-in page could not be opened on the Host computer. Ask the owner to sign in from Settings > MCP.",
      );
    }
    return { ...result, signIn: "opened", expiresAt: isoTimestamp(expiresAt) };
  }

  /** Discovery reads metadata only. The model must explicitly describe a connection to index it. */
  async managedCatalog(ctx: ExternalMcpContext, readOnly: boolean, indexId?: string) {
    const { defs, cwd } = await this.visible(ctx);
    const requiresOwnerApproval = !readOnly && ctx.runtimeMode !== "full-access";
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
          const credential = await this.options.hub.projectCredentialsFor?.(cwd, def);
          const peek =
            indexId === id
              ? await this.snapshot(ctx, def, cwd)
              : await this.cached(def, cwd, credential);
          const discovered = asTools(peek?.tools ?? []);
          const sanitized =
            (await this.options.hub.redactDiscovery?.(cwd, discovered)) ?? discovered;
          const seen = new Set<string>();
          const tools = sanitized.flatMap((tool, index) => {
            // Read grant visibility uses the annotation from the unredacted definition.
            const access = toolAccess(discovered[index]);
            if (
              (readOnly && access !== "read") ||
              !tool.name ||
              tool.name !== discovered[index].name ||
              tool.name.length > 200 ||
              seen.has(tool.name)
            )
              return [];
            seen.add(tool.name);
            return [managedExternalTool(def.name, tool, access, requiresOwnerApproval)];
          });
          return { ...connection, indexed: !!peek, tools };
        } catch {
          return { ...connection, indexed: false, tools: [], error: "MCP catalog unavailable." };
        }
      }),
    );
    const available = catalog.filter((entry) => entry !== undefined);
    if (indexId && !available.some((entry) => entry.id === indexId))
      throw new Error("Unknown MCP connection. Use conversation_tools_search.");
    return {
      tools: available.flatMap((entry) => entry.tools),
      connections: available.map(({ tools, ...entry }) => ({ ...entry, toolCount: tools.length })),
    };
  }

  async describe(
    ctx: ExternalMcpContext,
    input: { server: string; tool?: string; query?: string },
  ): Promise<ServerDescription | ToolDescription> {
    const { def, cwd } = await this.find(ctx, input.server);
    const rawPeek = await this.snapshot(ctx, def, cwd);
    const rawTools = asTools(rawPeek.tools);
    const peek = (await this.options.hub.redactDiscovery?.(cwd, rawPeek)) ?? rawPeek;
    const tools = asTools(peek.tools);
    // Access classification uses unredacted annotations so redaction cannot downgrade write checks.
    const accessByIndex = rawTools.map((item) => toolAccess(item));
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
    };
  }

  async classify(ctx: ExternalMcpContext, server: string, tool: string): Promise<"read" | "write"> {
    const { def, cwd } = await this.find(ctx, server);
    const peek = await this.snapshot(ctx, def, cwd);
    return toolAccess(asTools(peek.tools).find((item) => item.name === tool));
  }

  async call(
    ctx: ExternalMcpContext,
    input: {
      server: string;
      tool: string;
      arguments: Record<string, unknown>;
      requestId: string;
      timeoutSeconds?: number;
    },
  ): Promise<CallResult> {
    if (!input.requestId) throw new Error("requestId is required.");
    const args = input.arguments ?? {};
    const serialized = JSON.stringify(args);
    if (Buffer.byteLength(serialized) > MAX_ARGUMENT_BYTES)
      throw new Error("Tool arguments are too large.");
    const seconds = Math.min(
      MAX_TIMEOUT_SECONDS,
      Math.max(1, Math.round(input.timeoutSeconds ?? DEFAULT_TIMEOUT_SECONDS)),
    );
    const { def, cwd } = await this.find(ctx, input.server);
    const fingerprint = createHash("sha256")
      .update(
        JSON.stringify([
          input.server,
          input.tool,
          serialized,
          seconds,
          ctx.projectId,
          ctx.mcpApps === true,
          cwd,
          def.profile?.id,
          def.profile?.revision,
          this.options.hub.configurationGeneration?.(),
        ]),
      )
      .digest("hex");
    const key = `${baseSession(ctx.sessionId)}\0${input.requestId}`;
    const known = this.receipts.get(key);
    if (known) {
      if (known.fingerprint !== fingerprint)
        throw new Error("requestId was already used for a different call.");
      return await known.result;
    }
    if (this.receipts.size >= MAX_RECEIPTS) {
      const settled = [...this.receipts].find(([, receipt]) => receipt.settled);
      if (!settled)
        throw new Error("Too many MCP calls are in flight. Try again after they finish.");
      this.receipts.delete(settled[0]);
    }
    const receipt = {
      fingerprint,
      settled: false,
      result: this.execute(ctx, def, cwd, input.tool, args, seconds * 1000),
    };
    this.receipts.set(key, receipt);
    // A transport failure may occur after dispatch. Retain it as a receipt so a retry cannot repeat the write.
    try {
      return await receipt.result;
    } finally {
      receipt.settled = true;
    }
  }

  private async execute(
    ctx: ExternalMcpContext,
    def: InventoryDefinition,
    cwd: string | undefined,
    tool: string,
    args: Record<string, unknown>,
    deadlineMs: number,
  ): Promise<CallResult> {
    const params = { name: tool, arguments: args };
    let reply: Record<string, any>;
    let credential: ProjectCredential = undefined;
    if (def.kind === "http") {
      credential = await this.options.hub.projectCredentialsFor?.(cwd, def);
      const rpc = await this.httpRpc(def, cwd, deadlineMs, credential);
      try {
        reply = await rpc("tools/call", params);
      } finally {
        await rpc.close?.();
      }
    } else {
      const response = await this.options.hub.request(
        def.name,
        baseSession(ctx.sessionId),
        { jsonrpc: "2.0", id: randomUUID(), method: "tools/call", params },
        cwd,
        deadlineMs,
      );
      if (response?.error) return failure(String(response.error.message ?? "MCP call failed."));
      reply = response?.result ?? {};
    }
    const content: unknown[] = Array.isArray(reply.content) ? reply.content : [];
    const texts = content.flatMap((part) =>
      isRecord(part) && part.type === "text" && typeof part.text === "string" ? [part.text] : [],
    );
    const full = texts.join("\n");
    const text = truncateGraphemes(full, MAX_RESULT_GRAPHEMES);
    let imageBudget = MAX_IMAGE_BASE64_BYTES;
    const images: McpResultImage[] = [];
    for (const part of content) {
      const image = isRecord(part) ? resultImage(part, imageBudget) : undefined;
      if (!image) continue;
      imageBudget -= image.data.length;
      images.push(image);
    }
    const structured = isRecord(reply.structuredContent) ? reply.structuredContent : undefined;
    const structuredContent =
      structured && Buffer.byteLength(JSON.stringify(structured)) <= MAX_STRUCTURED_BYTES
        ? structured
        : undefined;
    // A failed or unsupported view must never replace a successful tool result.
    const appView =
      ctx.mcpApps && reply.isError !== true
        ? await this.readApp(ctx, def, cwd, credential, tool, { ...reply, content }).catch(
            () => undefined,
          )
        : undefined;
    return {
      text,
      isError: reply.isError === true,
      truncated: text !== full || (structured !== undefined && !structuredContent),
      ...(structuredContent ? { structuredContent } : {}),
      ...(images.length ? { images } : {}),
      ...(appView ? { appView } : {}),
      omittedParts: content.length - texts.length - images.length,
    };
  }

  private async readApp(
    ctx: ExternalMcpContext,
    def: InventoryDefinition,
    cwd: string | undefined,
    credential: ProjectCredential,
    tool: string,
    result: Record<string, unknown>,
  ): Promise<CallResult["appView"]> {
    const catalog = await this.cached(def, cwd, credential);
    const uri = appResourceUri(
      catalog?.tools.find((entry) => isRecord(entry) && entry.name === tool),
    );
    if (!uri || Buffer.byteLength(JSON.stringify(result)) > MAX_APP_RESULT_BYTES) return;
    const rpc =
      def.kind === "http"
        ? await this.httpRpc(def, cwd, 5000, credential)
        : this.stdioRpc(ctx, def, cwd, 5000);
    try {
      const html = appResourceHtml(await rpc("resources/read", { uri }), uri);
      return html ? { html, result } : undefined;
    } finally {
      await rpc.close?.();
    }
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
    if (!def) throw new Error("Unknown MCP server.");
    return { def, cwd };
  }

  private oauthRef(def: InventoryDefinition, cwd?: string): OAuthServerRef {
    return this.options.hub.oauthServerRef?.(def, cwd) ?? { name: def.name, url: def.url! };
  }

  private async authOf(
    def: InventoryDefinition,
    cwd: string | undefined,
  ): Promise<ServerEntry["auth"]> {
    if (def.kind !== "http") return "none";
    const state = await this.options.hub
      .oauthStatus?.(this.oauthRef(def, cwd))
      .catch(() => undefined);
    if (state === "signed-in") return "oauth-signed-in";
    if (state === "error" || state === "expired") return "oauth-required";
    return this.authRequired.has(this.httpCacheKey(def, cwd)) ? "oauth-required" : "none";
  }

  private httpCacheKey(def: InventoryDefinition, cwd?: string, credential?: ProjectCredential) {
    return JSON.stringify([
      cwd,
      def.name,
      def.url,
      credential?.revision,
      this.options.hub.configurationGeneration?.(),
    ]);
  }

  private async cached(
    def: InventoryDefinition,
    cwd: string | undefined,
    credential?: ProjectCredential,
  ) {
    return def.kind === "http"
      ? this.httpPeeks.get(this.httpCacheKey(def, cwd, credential))
      : await this.options.hub.peek(def.name, cwd);
  }

  /** Cached listing, or one real start (with a deadline) when nothing is cached yet. */
  private async snapshot(
    ctx: ExternalMcpContext,
    def: InventoryDefinition,
    cwd: string | undefined,
  ): Promise<HubPeek> {
    const credential =
      def.kind === "http" ? await this.options.hub.projectCredentialsFor?.(cwd, def) : undefined;
    const key = this.httpCacheKey(def, cwd, credential);
    const pending = this.indexing.get(key);
    if (pending) return await pending;
    const loading = this.loadSnapshot(ctx, def, cwd, credential, key).finally(() =>
      this.indexing.delete(key),
    );
    this.indexing.set(key, loading);
    return await loading;
  }

  private async loadSnapshot(
    ctx: ExternalMcpContext,
    def: InventoryDefinition,
    cwd: string | undefined,
    credential: ProjectCredential | undefined,
    key: string,
  ): Promise<HubPeek> {
    const known = await this.cached(def, cwd, credential);
    if (known) return known;
    const rpc =
      def.kind === "http"
        ? await this.httpRpc(def, cwd, DISCOVERY_DEADLINE_MS, credential)
        : this.stdioRpc(ctx, def, cwd);
    try {
      const init = await rpc("initialize", INIT_PARAMS);
      // The stdio initialize path fills the shared cache when it starts a child.
      if (def.kind === "stdio") {
        const populated = await this.cached(def, cwd);
        if (populated) return populated;
      }
      const listed =
        isRecord(init.capabilities) && !init.capabilities.tools
          ? []
          : await collectMcpTools((params) => rpc("tools/list", params));
      const peek: HubPeek = {
        serverInfo: isRecord(init.serverInfo) ? init.serverInfo : undefined,
        ...(typeof init.instructions === "string" ? { instructions: init.instructions } : {}),
        tools: asTools(listed),
      };
      const redacted = (await this.options.hub.redactDiscovery?.(cwd, peek)) ?? peek;
      if (def.kind === "http") {
        this.httpPeeks.set(key, redacted);
        if (this.httpPeeks.size > MAX_HTTP_CACHE_ENTRIES)
          this.httpPeeks.delete(this.httpPeeks.keys().next().value!);
      }
      return this.httpPeeks.get(key) ?? redacted;
    } finally {
      await rpc.close?.();
    }
  }

  private stdioRpc(
    ctx: ExternalMcpContext,
    def: InventoryDefinition,
    cwd: string | undefined,
    probeDeadline?: number,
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
      );
      if (!response || response.error)
        throw new Error(truncateGraphemes(String(response?.error?.message ?? "MCP failed."), 300));
      return response.result ?? {};
    };
  }

  /** Pool by effective credential material, profile alias and owning scope. */
  private async httpRpc(
    def: InventoryDefinition,
    cwd: string | undefined,
    deadlineMs: number,
    credential: ProjectCredential,
    fresh = false,
    profile?: { auth: Record<string, string>; signal: AbortSignal },
  ): Promise<Rpc> {
    const auth =
      profile?.auth ??
      credential?.values ??
      (await this.options.httpAuth?.(this.oauthRef(def, cwd)));
    if (!auth && (await this.options.hub.oauthProjectScoped?.(def, cwd)))
      throw new McpConnectionError("sign-in", `${def.name} requires project sign-in.`);
    const base = new Headers({
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    });
    try {
      for (const [key, value] of Object.entries(def.headers ?? {})) {
        const inherited = expandPlaceholders(value, process.env).replace(
          /\{env:([A-Za-z_][A-Za-z0-9_]*)\}/g,
          (_match, name) => process.env[name] ?? "",
        );
        if (inherited.trim()) base.set(key, inherited);
      }
      for (const [key, value] of Object.entries(auth ?? {})) base.set(key, value);
    } catch {
      throw new McpConnectionError("credentials", `${def.name} has invalid HTTP headers.`);
    }
    if (def.profile && (auth || def.headers) && !permitsPrivateHeaders(def.url!))
      throw new Error("Private MCP headers require HTTPS or a loopback IP.");
    const signal = profile?.signal ?? AbortSignal.timeout(Math.min(deadlineMs, CLIENT_DEADLINE_MS));
    const connect = () => this.httpConnection(def, cwd, base, credential, auth);
    if (fresh) {
      const connection = connect();
      return Object.assign(
        (method: string, params: Record<string, unknown>) =>
          connection.send(method, params, signal),
        { close: connection.close },
      );
    }
    const fingerprint = createHash("sha256")
      .update(JSON.stringify([...base]))
      .digest("hex");
    const scope =
      def.profile?.scope === "user" &&
      credential?.scope !== "project" &&
      !(await this.options.hub.oauthProjectScoped?.(def, cwd))
        ? undefined
        : cwd;
    return this.httpSessions.acquire(
      JSON.stringify([this.httpCacheKey(def, scope, credential), def.profile?.id, fingerprint]),
      connect,
      signal,
    );
  }

  private httpConnection(
    def: InventoryDefinition,
    cwd: string | undefined,
    base: Headers,
    credential: ProjectCredential,
    auth?: Record<string, string>,
  ): McpHttpConnection {
    const doFetch = this.options.fetch ?? fetch;
    let session: string | undefined;
    let protocol: string | undefined;
    let id = 0;
    let initialization: Promise<Record<string, any>> | undefined;
    let currentAuth = auth?.Authorization;
    const secrets = Object.keys({ ...def.headers, ...auth }).flatMap((name) => {
      const value = base.get(name);
      if (!value) return [];
      const bearer = /^Bearer\s+(.+)$/i.exec(value)?.[1];
      return [{ name: "mcp", value }, ...(bearer ? [{ name: "mcp", value: bearer }] : [])];
    });
    const endpoint = URL.parse(def.url!);
    if (endpoint)
      for (const value of endpoint.searchParams.values()) secrets.push({ name: "mcp", value });
    const post = async (
      body: Record<string, unknown>,
      signal: AbortSignal,
      allowRefreshRetry = true,
    ): Promise<Response> => {
      const headers = new Headers(base);
      if (session) headers.set("Mcp-Session-Id", session);
      if (protocol) headers.set("MCP-Protocol-Version", protocol);
      const response = await doFetch(def.url!, {
        method: "POST",
        redirect: "error",
        signal,
        headers,
        body: JSON.stringify(body),
      });
      if (response.status === 401 || response.status === 403) {
        await response.body?.cancel().catch(() => undefined);
        if (credential)
          throw new McpConnectionError(
            "credentials",
            `${def.name} rejected its saved credentials.`,
          );
        if (response.status === 403)
          throw new McpConnectionError(
            "forbidden",
            `${def.name} refused access. Check the connected account's permissions.`,
          );
        if (currentAuth) {
          const ref = this.oauthRef(def, cwd);
          await this.options.hub.rejectHttpAuth?.(ref, currentAuth).catch(() => undefined);
          // Refresh once transparently on 401 before asking the owner to sign in again.
          if (allowRefreshRetry && this.options.httpAuth) {
            const refreshed = await this.options.httpAuth(ref).catch(() => undefined);
            if (refreshed?.Authorization && refreshed.Authorization !== currentAuth) {
              currentAuth = refreshed.Authorization;
              base.set("Authorization", currentAuth);
              const bearer = /^Bearer\s+(.+)$/i.exec(currentAuth)?.[1];
              secrets.push({ name: "mcp", value: currentAuth });
              if (bearer) secrets.push({ name: "mcp", value: bearer });
              return await post(body, signal, false);
            }
          }
        }
        if (!credential) {
          this.authRequired.add(this.httpCacheKey(def, cwd));
          if (this.authRequired.size > MAX_HTTP_CACHE_ENTRIES)
            this.authRequired.delete(this.authRequired.keys().next().value!);
        }
        throw new McpConnectionError("sign-in", `${def.name} requires sign-in.`);
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        throw new Error(`${def.name} MCP returned HTTP ${response.status}.`);
      }
      session = response.headers.get("mcp-session-id") ?? session;
      return response;
    };
    const send = async (method: string, params: Record<string, unknown>, signal: AbortSignal) => {
      const requestId = ++id;
      const response = await post({ jsonrpc: "2.0", id: requestId, method, params }, signal);
      const message = await readReply(response, requestId);
      if (message.error) {
        throw new Error(`${def.name} MCP request failed.`);
      }
      return redactSecretValues((message.result ?? {}) as Record<string, any>, secrets);
    };
    const handshake = async (signal: AbortSignal) => {
      const init = await send("initialize", INIT_PARAMS, signal);
      protocol = typeof init.protocolVersion === "string" ? init.protocolVersion : undefined;
      const notified = await post({ jsonrpc: "2.0", method: "notifications/initialized" }, signal);
      await notified.body?.cancel().catch(() => undefined);
      return init;
    };
    const request: McpHttpConnection["send"] = async (method, params, signal) => {
      try {
        signal.throwIfAborted();
        let init: Record<string, any>;
        if (initialization) {
          let abort: () => void;
          const cancelled = new Promise<never>((_resolve, reject) => {
            abort = () => reject(signal.reason);
            signal.addEventListener("abort", abort, { once: true });
          });
          try {
            init = await Promise.race([initialization, cancelled]);
          } finally {
            signal.removeEventListener("abort", abort!);
          }
        } else {
          init = await (initialization = handshake(signal));
        }
        signal.throwIfAborted();
        if (method === "initialize") return init;
        return await send(method, params, signal);
      } catch (error) {
        if (signal.aborted) throw new McpConnectionError("timeout", `${def.name} MCP timed out.`);
        if (error instanceof McpConnectionError) throw error;
        throw new Error(`${def.name} MCP request failed.`);
      }
    };
    const close = async () => {
      if (!session) return;
      const headers = new Headers(base);
      headers.set("Mcp-Session-Id", session);
      if (protocol) headers.set("MCP-Protocol-Version", protocol);
      try {
        const response = await doFetch(def.url!, {
          method: "DELETE",
          redirect: "error",
          signal: AbortSignal.timeout(750),
          headers,
        });
        await response.body?.cancel();
      } catch {
        // Session teardown is optional and cannot change a settled tool result.
      }
    };
    return { send: request, close };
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
      signIn: {
        start: (ref) => hub.oauth.start(ref),
        pendingUntil: (ref) => hub.oauth.pendingUntil(ref),
        cancel: (ref, state) => hub.oauth.cancelSignIn(ref, state),
        // shortcut: opens on the Host computer, upgrade to the owner's desktop when a project on another computer needs it
        open: (url) => openSystemBrowser(new URL(url)),
      },
    });
    gatewayTools.set(hub, tools);
  }
  return tools;
}

const failure = (message: string): CallResult => ({
  text: truncateGraphemes(message, 300),
  isError: true,
  truncated: false,
  omittedParts: 0,
});

/** Reads the requested reply without waiting for an event stream to close. */
async function readReply(response: Response, id: number): Promise<Record<string, any>> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("MCP response had no reply.");
  const decoder = new TextDecoder();
  const streaming = (response.headers.get("content-type") ?? "").includes("text/event-stream");
  let pending = "";
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      bytes += value?.length ?? 0;
      if (bytes > MAX_HTTP_BYTES) throw new Error("MCP response is too large.");
      pending += decoder.decode(value, { stream: !done });
      if (streaming) {
        let separator = /\r?\n\r?\n/.exec(pending);
        while (separator) {
          const event = pending.slice(0, separator.index);
          pending = pending.slice(separator.index + separator[0].length);
          const data = event
            .split(/\r?\n/)
            .filter((line) => line.startsWith("data:"))
            .map((line) => line.slice(5).trimStart())
            .join("\n");
          if (data) {
            const message: unknown = parseEvent(data);
            if (isRecord(message) && message.id === id) return message;
          }
          separator = /\r?\n\r?\n/.exec(pending);
        }
      }
      if (done) break;
    }
    if (!streaming) {
      const message: unknown = JSON.parse(pending);
      if (isRecord(message) && message.id === id) return message;
    }
    throw new Error("MCP response had no reply.");
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

function parseEvent(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
