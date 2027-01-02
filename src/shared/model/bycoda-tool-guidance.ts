export type BycodaToolGroups = {
  conversation?: boolean;
  externalHub?: boolean;
  social?: boolean;
  runtimeLogs?: boolean;
};

export const BYCODA_HUB_SEARCH = "conversation_tools_search";
export const BYCODA_HUB_DESCRIBE = "conversation_tools_describe";
export const BYCODA_HUB_CALL = "conversation_tools_call";
/**
 * Claude Code hides MCP tools behind its own ToolSearch unless a tool asks to stay loaded. These
 * few stand for the whole catalog, so hiding them only costs a round. Other clients ignore it.
 */
export const ALWAYS_LOADED = { "anthropic/alwaysLoad": true } as const;
/** The one tool for MCP servers. `BYWIRE_LABEL` is the name people see for it and its settings. */
export const BYWIRE = "bywire";
export const BYWIRE_LABEL = "ByWire";
export const BYWIRE_RESOURCE_TOOL_PREFIX = "@resource:";

// Compact read references are also used by the transcript before Host dispatch.
export const BYWIRE_READ = /^([^/#\s]+)\/([^#\s]+)(?:#([\w-]+(?:\.[\w-]+){0,7}))?$/;

export function bywireReference(value: string) {
  const match = BYWIRE_READ.exec(value);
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

/** Qualified MCP tool names for `bywire`, both inside Bycoda and on standalone `/mcp/bywire`. */
export function isBywireToolName(name: string | undefined): boolean {
  return (
    name === "mcp__bycoda-conversation__bywire" ||
    name === "bycoda-conversation:bywire" ||
    name === "mcp__bywire__bywire" ||
    name === "bywire:bywire"
  );
}

/** Parses an MCP connection target (`"stripe"` or `"external:stripe"`) when not a `server/tool` ref. */
export function bywireServerTarget(value: string): string | undefined {
  if (bywireReference(value)) return undefined;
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

/** The error for an MCP server's ID in a general bycoda tool. It names the call that works. */
export function bywireInstead(id: string, operation: "describe" | "call"): string {
  const ref = bywireReference(id);
  const target = ref ? `${ref.server}/${ref.tool}` : bywireServerTarget(id);
  const input = !target
    ? {}
    : operation === "call" && ref
      ? { call: target, arguments: {} }
      : { describe: target };
  return `MCP servers are reached only with ${BYWIRE}. Send ${BYWIRE}(${JSON.stringify(input)}).`;
}

/** Parses an MCP resource target (`"docs"`, `"docs/file:///a.md"`, or `"docs@postgres://db/t#rows"`). */
export function bywireResourceTarget(
  value: string,
  options: { splitPath?: boolean; requireAt?: boolean } = {},
): { server: string; uri?: string; path?: string } | undefined {
  if (!value || /[\s\p{Cc}\p{Cf}]/u.test(value)) return undefined;
  if (!options.requireAt) {
    const serverOnly = bywireServerTarget(value);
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
  const server = bywireServerTarget(value.slice(0, splitIdx));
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
export function bywirePromptTarget(value: string): { server: string; prompt?: string } | undefined {
  const serverOnly = bywireServerTarget(value);
  if (serverOnly) return { server: serverOnly };
  const ref = bywireReference(value);
  if (ref && !ref.path && !ref.tool.includes("@")) {
    return { server: ref.server, prompt: ref.tool };
  }
  return undefined;
}

/** True when a `bywire({ describe })` call indexes a connection rather than reading indexed tool schemas. */
export function bywireIndexesConnection(value: unknown): boolean {
  if (!value || typeof value !== "object" || !("describe" in value)) return false;
  const { describe } = value as { describe?: unknown };
  if (typeof describe === "string") return bywireServerTarget(describe) !== undefined;
  if (Array.isArray(describe))
    return describe.some(
      (item) => typeof item === "string" && bywireServerTarget(item) !== undefined,
    );
  return false;
}

const BYWIRE_PLAN_KEYS = [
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

/** True when a `bywire` input carries local query/fusion operators (or a `#path` row selector on `call`). */
export function bywireHasPlanOperators(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  if (BYWIRE_PLAN_KEYS.some((key) => record[key] !== undefined)) return true;
  return typeof record.call === "string" && bywireReference(record.call)?.path !== undefined;
}

export const BYWIRE_STANDALONE_INSTRUCTIONS =
  "Use bywire for MCP discovery, schemas, tool calls, resources, prompts, and cross-server queries. Query in English. Call bywire({}) or bywire({search:'...'}) to list MCP servers and tools; bywire({describe:'server'}) to index a cold server (including resources and prompts) or bywire({describe:'server/tool'}) for TypeScript types; bywire({call:'server/tool',arguments:{...}}) for single calls (add select/groupBy/max/min/limit/code to filter or aggregate locally); bywire({resource:'server'|'server/uri'}) to list or read MCP resources; bywire({prompt:'server'|'server/name',arguments:{...}}) to list or get MCP prompts; bywire({reads:{a:'server/tool#items',b:'docs@uri#rows'},code:'m=>...'}) to join across servers and JSON resources in one call.";

// Every role gets the search contract: tool names and keywords are English, so a query in the
// user's language finds nothing, and the three query shapes replace a fixed index whose scope varies.
const QUERY = `Query in English for any user language (translate intent, keep IDs). Empty query: categories in scope; family (secrets): actions; exact ID: schema. Search before calling anything unavailable or asking the user to act.`;
// Owner and child may request secrets; the read-only advisor may not. Only the owner pays for the
// bywire cue: the tool's own description reaches every role that is offered it.
const SECRETS = `Missing credential: conversation:secrets.request private card if offered, never chat.`;
const SERVERS = `Other MCP servers: ${BYWIRE} (find, call, join).`;
const DISCOVER = `Find bycoda tools with ${BYCODA_HUB_SEARCH}. ${QUERY}`;
// Most coding turns use these tools. Naming their inputs here saves the search and describe
// rounds; the Host still validates every field and says what is wrong. It must name both rounds:
// "without search" alone left Opus describing them before the first call and the cleanup.
const DIRECT = `${BYCODA_HUB_CALL} {id,input} at once, no search or describe first; these inputs are complete: conversation:devServers.start {command,expectedPort?} for dev servers/watchers, not background shell (killed on timeout); conversation:headless.page {url,size?:"390x844",theme?:"dark",click?:[css],realClick?:[css],fill?:["css=text"],select?,press?:["Control+k"],waitFor?:css,waitMs?,text?:css,eval?:js,console?,network?,screenshot?,steps?:[same]} check/flow, one call for all views/states; input runs as written, eval last; conversation:headless.close {all:true,servers:true} ends both; conversation:browser.preview {requestId,url}.`;
// A model searches only for what it knows may exist, so the owner text names the domains once and
// carves out managed dev servers, devices, and browsers against raw shell reflexes. The domain
// list is a cue, not an index: the empty query returns the categories this session really has.
const OWNER = `Edits, git, tests/builds need no bycoda tools. ${DIRECT} No listed skill fits: conversation:skills.search {query}, then skills.read {name}. Simulator UI: conversation:devices.open (no raw shell). Also browser.chromeRead, browser.download, native web search if offered. Preserve focus/input. If clearly asked: conversation:automations.create (schedules/triggers), conversation:epics.create (workflow), conversation:tasks.create (board). Verify before retry/report. ${SERVERS} ${SECRETS} Mail/inbox/logs/etc: ${BYCODA_HUB_SEARCH}, then call. ${QUERY}`;
export const VISUAL_GUIDANCE = `Chart verified trends/comparisons with units. Diagram architecture/flows/plans/choices if clearer. UI: <body data-project-ui>. Call conversation:visuals.preview, fix issues, then conversation:visuals.render. Brief takeaway. Text if requested/unavailable.`;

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
    return `Use ${BYCODA_HUB_SEARCH}. ${QUERY} ${SECRETS} ${DIRECT} Simulator UI: conversation:devices.open (no raw shell). Preserve user focus.\nUse conversation:agents.list and conversation:agents.send for parent or siblings.`;
  if (groups.conversation) return `${OWNER} ${VISUAL_GUIDANCE}`;
  if (!groups.externalHub) return DISCOVER;
  return groups.social || groups.runtimeLogs
    ? `${DISCOVER} ${SERVERS}`
    : BYWIRE_STANDALONE_INSTRUCTIONS;
}

/** Session principals receive guidance from the owning runtime. Other clients need it here. */
export function mcpClientGuidance(groups: BycodaToolGroups, hasSessionHint: boolean) {
  return hasSessionHint ? {} : { instructions: bycodaToolGuidance(groups) };
}
