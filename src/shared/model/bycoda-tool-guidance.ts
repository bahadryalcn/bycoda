export type BycodaToolGroups = {
  conversation?: boolean;
  externalHub?: boolean;
  social?: boolean;
  runtimeLogs?: boolean;
};

export const BYCODA_HUB_SEARCH = "conversation_tools_search";
export const BYCODA_HUB_DESCRIBE = "conversation_tools_describe";
export const BYCODA_HUB_CALL = "conversation_tools_call";
export const BYFUSE = "byfuse";
export const BYFUSE_RESOURCE_TOOL_PREFIX = "@resource:";

// Compact read references are also used by the transcript before Host dispatch.
export const BYFUSE_READ = /^([^/#\s]+)\/([^#\s]+)(?:#([\w-]+(?:\.[\w-]+){0,7}))?$/;

export function byfuseReference(value: string) {
  const match = BYFUSE_READ.exec(value);
  if (match) {
    const [, server, tool, path] = match;
    return path ? { server, tool, path } : { server, tool };
  }
  if (!value.startsWith("external:") || value.includes("/")) return undefined;
  const external = /^external:([^:#\s]+):([^/#\s]+)(?:#([\w-]+(?:\.[\w-]+){0,7}))?$/.exec(value);
  if (!external) return undefined;
  try {
    const server = decodeURIComponent(external[1]);
    const encodedTool = external[2];
    let tool = encodedTool;
    if (encodedTool.startsWith("~")) {
      const base64 = encodedTool.slice(1);
      if (!/^[A-Za-z0-9_-]+$/.test(base64) || base64.length % 4 === 1) return undefined;
      const bytes = Uint8Array.from(atob(base64.replace(/-/g, "+").replace(/_/g, "/")), (c) =>
        c.charCodeAt(0),
      );
      tool = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } else if (!/^[A-Za-z0-9._-]+$/.test(tool)) return undefined;
    if (!server || /[/#\s\p{Cc}\p{Cf}]/u.test(server) || !tool || /[#\s\p{Cc}\p{Cf}]/u.test(tool))
      return undefined;
    const path = external[3];
    return path ? { server, tool, path } : { server, tool };
  } catch {
    return undefined;
  }
}

export function hubIndexesConnection(value: unknown): boolean {
  if (!value || typeof value !== "object" || !("ids" in value) || !Array.isArray(value.ids))
    return false;
  return (
    value.ids.length === 1 &&
    typeof value.ids[0] === "string" &&
    /^external:[^:]+$/.test(value.ids[0])
  );
}

/** Qualified MCP tool names for `byfuse`, both inside Bycoda and on standalone `/mcp/byfuse`. */
export function isByfuseToolName(name: string | undefined): boolean {
  return (
    name === "mcp__bycoda-conversation__byfuse" ||
    name === "bycoda-conversation:byfuse" ||
    name === "mcp__byfuse__byfuse" ||
    name === "byfuse:byfuse"
  );
}

/** Parses an MCP connection target (`"stripe"` or `"external:stripe"`) when not a `server/tool` ref. */
export function byfuseServerTarget(value: string): string | undefined {
  if (byfuseReference(value)) return undefined;
  if (value.startsWith("external:")) {
    const match = /^external:([^:#/\s]+)$/.exec(value);
    if (!match) return undefined;
    try {
      const server = decodeURIComponent(match[1]);
      return server &&
        server.length <= 100 &&
        !/[/#\s\p{Cc}\p{Cf}]/u.test(server) &&
        !/^(?:conversation|social|runtime-logs):/.test(server)
        ? server
        : undefined;
    } catch {
      return undefined;
    }
  }
  return value.length >= 1 && value.length <= 100 && !/[/:#\s\p{Cc}\p{Cf}]/u.test(value)
    ? value
    : undefined;
}

/** Parses an MCP resource target (`"docs"`, `"docs/file:///a.md"`, or `"docs@postgres://db/t#rows"`). */
export function byfuseResourceTarget(
  value: string,
  options: { splitPath?: boolean; requireAt?: boolean } = {},
): { server: string; uri?: string; path?: string } | undefined {
  if (!value || /[\s\p{Cc}\p{Cf}]/u.test(value)) return undefined;
  if (!options.requireAt) {
    const serverOnly = byfuseServerTarget(value);
    if (serverOnly) return { server: serverOnly };
  }
  const atIdx = value.indexOf("@");
  const slashIdx = value.indexOf("/");
  const splitIdx = options.requireAt
    ? atIdx > 0 && (slashIdx === -1 || atIdx < slashIdx)
      ? atIdx
      : -1
    : atIdx > 0 && (slashIdx === -1 || atIdx < slashIdx)
      ? atIdx
      : slashIdx;
  if (splitIdx <= 0) return undefined;
  const server = byfuseServerTarget(value.slice(0, splitIdx));
  if (!server) return undefined;
  const rest = value.slice(splitIdx + 1);
  if (!rest || rest.length > 2048) return undefined;
  if (options.splitPath) {
    const pathMatch = /^(.+)#([\w-]+(?:\.[\w-]+){0,7})$/.exec(rest);
    if (pathMatch && pathMatch[1].length >= 1) {
      return { server, uri: pathMatch[1], path: pathMatch[2] };
    }
  }
  return { server, uri: rest };
}

/** Parses an MCP prompt target (`"prompts_srv"` to list, or `"prompts_srv/review_pr"` to expand). */
export function byfusePromptTarget(value: string): { server: string; prompt?: string } | undefined {
  const serverOnly = byfuseServerTarget(value);
  if (serverOnly) return { server: serverOnly };
  const ref = byfuseReference(value);
  if (ref && !ref.path && !ref.tool.includes("@")) {
    return { server: ref.server, prompt: ref.tool };
  }
  return undefined;
}

/** True when a `byfuse({ describe })` call indexes a connection rather than reading indexed tool schemas. */
export function byfuseIndexesConnection(value: unknown): boolean {
  if (!value || typeof value !== "object" || !("describe" in value)) return false;
  const { describe } = value as { describe?: unknown };
  if (typeof describe === "string") return byfuseServerTarget(describe) !== undefined;
  if (Array.isArray(describe))
    return describe.some(
      (item) => typeof item === "string" && byfuseServerTarget(item) !== undefined,
    );
  return false;
}

const BYFUSE_PLAN_KEYS = [
  "max",
  "min",
  "groupBy",
  "select",
  "sortBy",
  "descending",
  "limit",
  "code",
  "offset",
  "cachedOnly",
] as const;

/** True when a `byfuse` input carries local query/fusion operators (or a `#path` row selector on `call`). */
export function byfuseHasPlanOperators(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  if (BYFUSE_PLAN_KEYS.some((key) => record[key] !== undefined)) return true;
  return typeof record.call === "string" && byfuseReference(record.call)?.path !== undefined;
}

export const BYFUSE_STANDALONE_INSTRUCTIONS =
  "Use byfuse for MCP discovery, schemas, tool calls, resources, prompts, and cross-server queries. Query in English. Call byfuse({}) or byfuse({search:'...'}) to list MCP servers and tools; byfuse({describe:'server'}) to index a cold server (including resources and prompts) or byfuse({describe:'server/tool'}) for TypeScript types; byfuse({call:'server/tool',arguments:{...}}) for single calls (add select/groupBy/max/min/limit/code to filter or aggregate locally); byfuse({resource:'server'|'server/uri'}) to list or read MCP resources; byfuse({prompt:'server'|'server/name',arguments:{...}}) to list or get MCP prompts; byfuse({reads:{a:'server/tool#items',b:'docs@uri#rows'},code:'m=>...'}) to join across servers and JSON resources in one call.";

// Every role gets the search contract: tool names and keywords are English, so a query in the
// user's language finds nothing, and the three query shapes replace a fixed index whose scope varies.
const QUERY = `Query in English for any user language (translate intent, keep IDs). Empty query: categories in scope; family (secrets): actions; exact ID: schema. Search before calling anything unavailable or asking the user to act.`;
// Owner and child may request secrets; the read-only advisor may not. Only the owner pays for the
// byfuse cue: the tool's own description reaches every role that is offered it.
const SECRETS = `Missing credential: conversation:secrets.request private card if offered, never chat.`;
const FUSE = `MCP: small lookups direct; aggregates/joins in one ${BYFUSE} call if offered.`;
const DISCOVER = `Find bycoda tools with ${BYCODA_HUB_SEARCH}. ${QUERY}`;
// A model searches only for what it knows may exist, so the owner text names the domains once and
// carves out managed dev servers, devices, and browsers against raw shell reflexes. The domain
// list is a cue, not an index: the empty query returns the categories this session really has.
const OWNER = `Edits, git, tests/builds need no bycoda tools. Start dev servers/watchers via conversation:devServers.start, not background shell (killed on timeout). Simulator UI: conversation:devices.open (no raw shell). Options: conversation:browser.preview, conversation:headless.page (own check), browser.chromeRead, browser.download, native web search if offered. Preserve focus/input. On clear requests only: conversation:automations.create (schedules/triggers), conversation:epics.create (workflow), conversation:tasks.create (board). Verify before retry/report. ${FUSE} ${SECRETS} Mail/inbox/logs/etc: ${BYCODA_HUB_SEARCH}, then ${BYCODA_HUB_CALL}. ${QUERY}`;
export const VISUAL_GUIDANCE = `Chart verified trends/comparisons with units. Diagram architecture/flows/plans/choices if clearer. UI: <body data-project-ui>. Via ${BYCODA_HUB_CALL}: conversation:visuals.preview, fix issues, then conversation:visuals.render. Brief takeaway. Text if requested/unavailable.`;

/** Used by session hints and MCP initialization, including external clients. */
export function bycodaToolGuidance(
  groups: BycodaToolGroups,
  role: "owner" | "child" | "advisor" = "owner",
): string {
  if (!groups.conversation && !groups.externalHub && !groups.social && !groups.runtimeLogs)
    return "";
  if (role === "advisor")
    return `Use ${BYCODA_HUB_SEARCH}. ${QUERY} Read-only. Ask via conversation:agents.send (runId parent).`;
  if (role === "child")
    return `Use ${BYCODA_HUB_SEARCH}. ${QUERY} ${SECRETS} Dev servers via conversation:devServers.start (not background shell). Simulator UI: conversation:devices.open (no raw emulator/simctl/adb UI). Browser options: conversation:browser.preview, conversation:headless.page. Preserve user focus.\nUse conversation:agents.list and conversation:agents.send for parent or siblings.`;
  return groups.conversation ? `${OWNER} ${VISUAL_GUIDANCE}` : DISCOVER;
}

/** Session principals receive guidance from the owning runtime. Other clients need it here. */
export function mcpClientGuidance(groups: BycodaToolGroups, hasSessionHint: boolean) {
  return hasSessionHint ? {} : { instructions: bycodaToolGuidance(groups) };
}
