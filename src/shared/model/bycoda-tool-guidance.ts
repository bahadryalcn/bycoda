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
const OWNER = `Ordinary coding (edits, git, tests/builds) needs no bycoda tools. Start dev servers/watchers (Metro, Vite, Next) via conversation:devServers.start, not background shell (killed on timeout). For Android Emulators/iOS Simulators, use conversation:devices.open (and devices.capture/action), never raw emulator/simctl/adb UI commands (build/install/reverse/logs stay fine). For website and mobile layout work, use conversation:browser.preview and stay on that shared page with browser.frame/input/resize so the owner can watch. Reserve conversation:headless.page for private background checks. Other tools (logs, sessions, folders, projects, tasks, notes, inbox, images, visuals, MCP, pullRequests, secrets, servers, OS GUI, automations, crews, epics, terminals, social): ${BYCODA_HUB_SEARCH}, then ${BYCODA_HUB_CALL}.`;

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
  return groups.conversation
    ? OWNER +
        "\nWhen the owner asks to schedule, repeat or trigger work, use conversation:automations.create (shape plan for multi-step runs). For a one-off managed workflow use conversation:epics.create, for a board task conversation:tasks.create. Use the project tools directly when clear, even without a slash command. Ask only for missing essentials. Questions, plan-only turns and CI edits do not request creation. Check existing work before retrying. Report only confirmed results."
    : DISCOVER;
}

/** Session principals receive guidance from the owning runtime. Other clients need it here. */
export function mcpClientGuidance(groups: BycodaToolGroups, hasSessionHint: boolean) {
  return hasSessionHint ? {} : { instructions: bycodaToolGuidance(groups) };
}
