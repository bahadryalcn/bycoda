/** Display labels for the Bycoda conversation server's actions, keyed `group.action`. */
export const BYCODA_ACTION_LABELS: Record<string, string> = {
  "models.list": "List models",
  "sessions.list": "List sessions",
  "sessions.read": "Read a session",
  "sessions.send": "Continue a session",
  "sessions.wait": "Wait for a session",
  "sessions.draft": "Save a draft",
  "sessions.start": "Start a session",
  "folders.list": "List folders",
  "folders.move": "Move a session",
  "notes.list": "List notes",
  "notes.read": "Read a note",
  "notes.write": "Write a note",
  "sessionMail.search": "Search mail",
  "sessionMail.read": "Read mail",
  "agents.options": "List delegate models",
  "agents.delegate": "Start a subagent",
  "agents.consult": "Ask the advisor",
  "agents.reply": "Continue a session",
  "agents.wait": "Wait for a subagent",
  "agents.cancel": "Cancel a subagent",
  "agents.list": "Subagents",
  "agents.send": "Send message",
  "pullRequests.watch": "Watch a pull request",
  "pullRequests.unwatch": "Stop watching a pull request",
  "pullRequests.watches": "List watched pull requests",
  "pullRequests.linked": "List linked pull requests",
  "pullRequests.link": "Link a pull request",
  "pullRequests.unlink": "Unlink a pull request",
  "pullRequests.list": "List pull requests",
  "pullRequests.read": "Read a pull request",
  "pullRequests.checks.logs": "Read check logs",
  "pullRequests.checks.rerun": "Rerun checks",
  "pullRequests.create": "Create a pull request",
  "pullRequests.update": "Update a pull request",
  "pullRequests.respond": "Reply on a pull request",
  "pullRequests.review": "Review a pull request",
  "pullRequests.merge": "Merge a pull request",
  "pullRequests.guide.read": "Read a review guide",
  "pullRequests.guide.write": "Write a review guide",
};

/** Known MCP titles from the Bycoda conversation server. Keep other tool names intact. */
export function bycodaConversationLabel(title: string | undefined): string | undefined {
  const match = title?.match(/^bycoda-conversation:(?:conversation_)?agents[_.](\w+)$/);
  return match ? BYCODA_ACTION_LABELS[`agents.${match[1]}`] : undefined;
}

/** Model-visible Hub calls carry the action separately from the MCP wrapper name. */
export const isBycodaHubCall = (name: string | undefined) =>
  /^(?:(?:mcp__)?bycoda[-_](?:conversation|social|runtime[-_]logs)[_:]+)?conversation_tools_call$/i.test(
    name ?? "",
  );

export function bycodaHubTarget(name: string | undefined, argumentsValue: unknown) {
  if (!isBycodaHubCall(name)) return undefined;
  if (!argumentsValue || typeof argumentsValue !== "object" || Array.isArray(argumentsValue))
    return undefined;
  const { id, input } = argumentsValue as Record<string, unknown>;
  if (typeof id !== "string" || !input || typeof input !== "object" || Array.isArray(input))
    return undefined;
  const target = id.match(/^(conversation|social|runtime-logs):([A-Za-z][A-Za-z0-9_.-]{0,199})$/);
  if (target) {
    const [, group, action] = target;
    const tool = `bycoda-${group}:${group.replace(/-/g, "_")}_${action.replace(/\./g, "_")}`;
    return { action, tool, input: input as Record<string, unknown> };
  }
  const external = id.match(/^external:([^:]+):([^:]+)$/);
  if (!external) return undefined;
  try {
    const server = decodeURIComponent(external[1]);
    const action = decodeURIComponent(external[2]);
    if (
      encodeURIComponent(server) !== external[1] ||
      encodeURIComponent(action) !== external[2] ||
      server.length > 100 ||
      action.length > 200
    )
      return undefined;
    return {
      action: `${server}: ${action}`,
      tool: `${server}:${action}`,
      input: input as Record<string, unknown>,
    };
  } catch {
    return undefined;
  }
}
