export type BycodaToolGroups = {
  conversation?: boolean;
  externalHub?: boolean;
  social?: boolean;
  runtimeLogs?: boolean;
};

export const BYCODA_HUB_SEARCH = "conversation_tools_search";
export const BYCODA_HUB_DESCRIBE = "conversation_tools_describe";
export const BYCODA_HUB_CALL = "conversation_tools_call";

export function hubIndexesConnection(value: unknown): boolean {
  if (!value || typeof value !== "object" || !("ids" in value) || !Array.isArray(value.ids))
    return false;
  return (
    value.ids.length === 1 &&
    typeof value.ids[0] === "string" &&
    /^external:[^:]+$/.test(value.ids[0])
  );
}

const DISCOVER = `Find bycoda tools with ${BYCODA_HUB_SEARCH}.`;
// A model searches only for what it knows may exist, so the owner text names the domains once and
// carves out managed dev servers, devices, and browsers against raw shell reflexes.
const OWNER = `Ordinary coding (edits, git, tests/builds) needs no bycoda tools. Start dev servers/watchers (Metro, Vite, Next) via conversation:devServers.start, not background shell (killed on timeout). Use conversation:devices.open for simulator/emulator UI (no raw shell), conversation:browser.preview for shared pages, conversation:headless.page for private checks. Create only on clear requests, even without a slash. Use conversation:automations.create (schedules/triggers, plan for steps), conversation:epics.create (workflow), conversation:tasks.create (board). Check before retrying. Report confirmed results. For inbox, logs, images, projects, MCP use ${BYCODA_HUB_SEARCH}, then ${BYCODA_HUB_CALL}.`;
const VISUALS = `Show compact charts for trends and numeric comparisons. Prefer diagrams for architecture, processes, plans and alternatives when clearer. Use conversation:visuals.preview then conversation:visuals.render via ${BYCODA_HUB_CALL}. Use the viewer’s CSS theme (var(--chart-1) for the main series), verified values and units. Give the takeaway briefly. Respect text-only requests and fall back to text if unavailable.`;

/** Used by session hints and MCP initialization, including external clients. */
export function bycodaToolGuidance(
  groups: BycodaToolGroups,
  role: "owner" | "child" | "advisor" = "owner",
): string {
  if (!groups.conversation && !groups.externalHub && !groups.social && !groups.runtimeLogs)
    return "";
  if (role === "advisor")
    return `Use ${BYCODA_HUB_SEARCH}. Read-only. Ask via conversation:agents.send (runId parent).`;
  if (role === "child")
    return `Use ${BYCODA_HUB_SEARCH}. Dev servers via conversation:devServers.start (not background shell). Use conversation:devices.open (not raw emulator/simctl/adb UI) for simulators/emulators, and conversation:browser.preview for sites (conversation:headless.page for private checks).\nUse conversation:agents.list and conversation:agents.send for parent or siblings.`;
  return groups.conversation ? `${OWNER} ${VISUALS}` : DISCOVER;
}

/** Session principals receive guidance from the owning runtime. Other clients need it here. */
export function mcpClientGuidance(groups: BycodaToolGroups, hasSessionHint: boolean) {
  return hasSessionHint ? {} : { instructions: bycodaToolGuidance(groups) };
}
