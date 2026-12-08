export const TOOL_IDS = [
  "servers",
  "social",
  "tasks",
  "automations",
  "crews",
  "inbox",
  "notes",
  "conversation-tools",
  "terminal",
  "assistant",
] as const;
export type ToolId = (typeof TOOL_IDS)[number];
export type WorkspaceToolId = ToolId;
export type AuxiliaryToolId = "conversation-tools" | "terminal" | "assistant";
export type ToolWindow = { active: ToolId; cwd: string; grouped: boolean };

/**
 * The tool navigation shows for a route. `automations` and `crews` stay routes
 * (window links, `ui.tools.open`, notifications, history) for tabs inside Workflows.
 */
export function workTool(tool: ToolId): ToolId {
  return tool === "automations" || tool === "crews" ? "tasks" : tool;
}

export function readToolWindow(
  search = typeof window === "undefined" ? "" : window.location.search,
): ToolWindow | null {
  const params = new URLSearchParams(search);
  const active = params.get("tool");
  // Crews stays in the main window.
  if (active === "crews" || !TOOL_IDS.some((id) => id === active)) return null;
  return {
    active: active as ToolId,
    cwd: params.get("cwd") || "~",
    grouped: params.get("tools") === "all",
  };
}
