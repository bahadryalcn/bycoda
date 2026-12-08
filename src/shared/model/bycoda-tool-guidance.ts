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
// A model searches only for what it knows may exist, so the owner text names the domains once.
const OWNER = `Ordinary coding needs no bycoda tools. For app work (sessions, folders, projects, tasks, notes, inbox, web, devices, dev servers, logs, images, visuals, MCP), search with ${BYCODA_HUB_SEARCH}, then run with ${BYCODA_HUB_CALL}.`;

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
    return `${DISCOVER}\nUse conversation:agents.list and conversation:agents.send to reach parent or siblings when needed.`;
  return groups.conversation ? OWNER : DISCOVER;
}

/** Session principals receive guidance from the owning runtime. Other clients need it here. */
export function mcpClientGuidance(groups: BycodaToolGroups, hasSessionHint: boolean) {
  return hasSessionHint ? {} : { instructions: bycodaToolGuidance(groups) };
}
