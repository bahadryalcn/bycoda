/** Tools that only read state. */
const READ_TOOLS = new Set([
  "app_context",
  "app_tools_list",
  "composer_context",
  "session_context",
  "assistant_status",
  "assistant_activity",
]);
/** Verified `app_tool_call` read actions about work state. Anything else may change state
 * (a "read" verb is not proof: dm.read can mark messages read). */
const READ_ACTIONS = new Set([
  "workspace.sessions.list",
  "workspace.sessions.submit.status",
  "workspace.operation.status",
  "tasks.list",
  "tasks.get",
  "goals.list",
  "goals.get",
  "crews.list",
  "crews.get",
  "crews.runs.list",
  "automations.list",
  "automations.get",
  "commands.run.status",
  "sync.status",
  "environment.describe",
  "tools.list",
  "tools.describe",
  "tools.selfCheck",
]);

/**
 * Whether a tool call may run in a recovery notice response. The notice lets the model read
 * what happened to earlier work; it never authorizes starting, changing or stopping anything.
 */
export function voiceNoticeToolAllowed(name: string, args: Record<string, unknown>): boolean {
  if (READ_TOOLS.has(name)) return true;
  return (
    name === "app_tool_call" && typeof args.action === "string" && READ_ACTIONS.has(args.action)
  );
}
