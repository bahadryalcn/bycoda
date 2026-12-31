import type { VoiceWindowTool } from "../../../shared/model/host-contracts/voice-window";
import { newRequestId } from "../../../shared/lib/id/requestId";
import { pathKey } from "../../../shared/lib/paths";
import { truncateGraphemes } from "../../../shared/lib/text/truncate";
import { voiceNoticeToolAllowed } from "./voiceNoticeTools";
import { voiceTools } from "./voiceToolSchemas";

type Schema = Record<string, unknown>;
type ToolSpec = { name: string; description: string; parameters: Schema };

/** The Host does these itself, so the operator never needs the window for them. */
export const HOST_TOOLS: Readonly<Record<string, string>> = {
  app_tools_list: "tools.list",
  app_tool_call: "tools.call",
  "workspace.sessions.create": "workspace.sessions.create",
  "workspace.sessions.submit": "workspace.sessions.submit",
  "workspace.sessions.stop": "workspace.sessions.stop",
};

/** Reads of the window that no other list names. Everything not listed counts as a change. */
const READS = new Set([
  "workspace.projects.list",
  "workspace.projects.resolve",
  "workspace.projects.actions.list",
  "workspace.views.status",
  "workspace.search.query",
  "workspace.today.read",
  "workspace.mcp.status",
  "workspace.live_work.catalog",
]);

function windowSchema(parameters: Schema): Schema {
  const { requestId: _id, ...properties } = Object(parameters.properties);
  const required = Array.isArray(parameters.required) ? (parameters.required as string[]) : [];
  return {
    ...parameters,
    properties,
    // The window gives each call its own id.
    required: required.filter((key) => key in properties),
  };
}

/** What this window offers the operator now: everything the voice could do here that is not a Host tool. */
export function voiceWindowTools(workspace: readonly ToolSpec[]): VoiceWindowTool[] {
  return [...voiceTools, ...workspace]
    .filter(({ name }) => !(name in HOST_TOOLS))
    .map(({ name, description, parameters }) => {
      return {
        name,
        description: truncateGraphemes(description, 3_900),
        inputSchema: JSON.stringify(windowSchema(parameters)),
        readOnly:
          READS.has(name) ||
          voiceNoticeToolAllowed(name, {}) ||
          voiceNoticeToolAllowed("app_tool_call", { action: name }),
      };
    });
}

/** The call as the window's own dispatcher takes it. */
export function voiceWindowCall(
  name: string,
  input: Record<string, unknown>,
): { name: string; args: Record<string, unknown> } {
  if (!name.startsWith("workspace.")) return { name, args: input };
  return {
    name: "app_tool_call",
    args: { family: "workspace", action: name, input, requestId: newRequestId() },
  };
}

/** They answer for the project in view when the input names none. */
const BOUND = new Set(["composer_context", "composer_attachment", "session_context"]);
/**
 * The projects a call tells about, so that its result is never shown where one of them is hidden.
 */
export function voiceWindowProjectPaths(
  call: { name: string; input: unknown; output: unknown },
  known: {
    projects: readonly { path: string; name?: string }[];
    sessions: readonly { id: string; cwd: string }[];
    /** The assistant's own project ids. */
    ids: ReadonlyMap<string, { path: string }>;
    /** The project in view. */
    bound?: string;
  },
): string[] {
  const found = new Set<string>();
  const projects = known.projects.map((project) => ({ ...project, key: pathKey(project.path) }));
  const cwds = new Map(known.sessions.map(({ id, cwd }) => [id, cwd]));
  const visit = (value: unknown) => {
    if (Array.isArray(value)) return value.forEach(visit);
    if (value && typeof value === "object") return Object.values(value).forEach(visit);
    if (typeof value !== "string" || !value) return;
    const path = cwds.get(value) ?? known.ids.get(value)?.path;
    if (path) found.add(path);
    if (value.length > 4_096) return;
    const key = pathKey(value);
    for (const project of projects)
      if (key === project.key || key.startsWith(`${project.key}/`) || value === project.name)
        found.add(project.path);
  };
  visit(call.input);
  visit(call.output);
  if (known.bound && BOUND.has(call.name) && !found.size) found.add(known.bound);
  return [...found];
}
