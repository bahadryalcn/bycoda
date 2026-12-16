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
const OWNER = `Edits, git, tests/builds need no bycoda tools. Start dev servers/watchers via conversation:devServers.start, not background shell (killed on timeout). Simulator UI: conversation:devices.open (no raw shell). Options: conversation:browser.preview, conversation:headless.page, browser.chromeRead, browser.download, native web search if offered. Preserve focus/input. On clear requests only: conversation:automations.create (schedules/triggers), conversation:epics.create (workflow), conversation:tasks.create (board). Verify before retry/report. ${FUSE} ${SECRETS} Inbox/logs/etc: ${BYCODA_HUB_SEARCH}, then ${BYCODA_HUB_CALL}. ${QUERY}`;
export const VISUAL_GUIDANCE = `Chart verified trends/comparisons with units. Diagram architecture/flows/plans/choices if clearer. UI: <body data-project-ui> auto-styles. Via ${BYCODA_HUB_CALL}: conversation:visuals.preview then conversation:visuals.render. Brief takeaway. Text if requested/unavailable.`;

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
