import { createHash } from "node:crypto";
import { actionSummary, toolDirectory } from "./tool-directory";
import { MANAGEMENT_CONVERSATION_TOOLS } from "./conversation-management-tools";
import { ROOM_NOTEBOOK_TOOLS } from "../assistant/room/assistant-room-notebook";
import { ROOM_WORKSPACE_TOOLS } from "../assistant/room/assistant-room-workspace";
import { ROOM_SESSION_TOOLS } from "../assistant/room/assistant-room-session";
import { ROOM_FOLDER_SCHEMAS } from "../assistant/folders/assistant-folder-schemas";
import {
  ROOM_TERMINAL_SCHEMAS,
  ROOM_SOCIAL_SCHEMAS,
  ROOM_REMOTE_SCHEMAS,
} from "../assistant/room/assistant-room-tool-schemas";
import { SOCIAL_TOOLS } from "../../src/features/social/model/social";
import { socialAuthorizationScope } from "../social/social-tools";
import { AGENT_TOOL_SCHEMAS } from "../delegation/tools";
import { MAIL_CONVERSATION_TOOLS, isMailConversationTool } from "./conversation-mail-tools";
import { LIVE_STREAM_CONVERSATION_TOOLS } from "../live-stream/tools";
import { PULL_REQUEST_TOOLS } from "../pull-requests/pull-request-tools";
import { PULL_REQUEST_OWNER_APPROVAL_TOOLS } from "../pull-requests/pull-request-tool-writes";
import { SESSION_START_TOOLS } from "./conversation-session-start";
import {
  EXTERNAL_MCP_TOOLS,
  MCP_CONNECTION_TOOLS,
  MCP_SIGN_IN_TOOLS,
} from "./conversation-external-mcp-tools";
import { managedDescription } from "./managed-integrations";
import { REMOTE_INBOX_PROVIDERS } from "../../src/features/inbox/model/remoteInbox";
import { managedPrefix } from "../../src/shared/model/managedIntegrations";
import { HEADLESS_TOOLS } from "../headless/headless-tools";
import { DEVICE_RECORDING_TOOLS } from "../devices/device-recording-tools";
import { CONVERSATION_STUDIO_TOOLS } from "./conversation-studio-tools";
import {
  BYCODA_HUB_SEARCH as HUB_SEARCH,
  BYCODA_HUB_DESCRIBE as HUB_DESCRIBE,
  BYCODA_HUB_CALL as HUB_CALL,
} from "../../src/shared/model/bycoda-tool-guidance";
import {
  extractSchemaPropertyNames,
  formatSchemaAsTypeScript,
  formatToolSignature,
} from "./tool-schema-signature";
import { truncateGraphemes } from "../../src/shared/lib/text/truncate";
import { rankConnectionName, scoreSearchDocument, tokenizeSearchText } from "./tool-search";

export { HUB_SEARCH, HUB_DESCRIBE, HUB_CALL };

/** Metadata describes existing operations; it never grants permission or dispatches them. */
export type ManagedToolGroup = "conversation" | "social" | "runtime-logs" | "external";
export type ToolCapabilityState = "unknown" | "available" | "unavailable" | "unsupported";
export type ToolEffect = "read" | "local-state" | "presentation" | "execution" | "external-write";
export type ToolCatalogEntry = {
  name: string;
  action: string;
  inputSchema: Record<string, unknown>;
  description?: string;
  /** Existing transport scope, distinct from whether the operation has effects. */
  authorizationScope?: "read" | "write";
  annotations?: {
    readOnlyHint?: boolean;
    destructiveHint?: boolean;
    idempotentHint?: boolean;
    openWorldHint?: boolean;
  };
  /** Only the host constructing the catalog may supply observed capability evidence. */
  capability?: { state: Exclude<ToolCapabilityState, "unsupported">; evidence: string };
};
export type ManagedTool = {
  id: string;
  group: ManagedToolGroup;
  family: string;
  action: string;
  name: string;
  summary: string;
  inputSchema: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  /** Fields seen in earlier replies of an external tool without an output schema. A hint only. */
  observedOutput?: Record<string, unknown>;
  description: string;
  annotations: ToolCatalogEntry["annotations"];
  authorizationScope: "read" | "write";
  fingerprint: string;
  supported: boolean;
  /** Kept separate from effects: legacy scope remains the transport's authority boundary. */
  authorization: {
    legacyScope: "read" | "write";
    requirement:
      | "existing-host-gates"
      | "native-owner-approval"
      | "owner-approved-plan"
      | "owner-or-active-rule";
  };
  effects: ToolEffect[];
  retry: {
    mode: "safe-read" | "same-request" | "read-before-retry" | "unsupported";
    persistence: "none" | "in-process" | "operation-contract";
    identityFields: string[];
    instruction: string;
  };
  preconditions: string[];
  invalidates: string[];
  readback: string[];
  cancellation: string[];
  presentation: "none" | "inline" | "native-panel" | "system-browser" | "image";
  capability: { state: ToolCapabilityState; evidence: string | null };
  external?: { server: string; tool: string };
};

const cursorSchema = { type: "string", maxLength: 200 };
const hubTool = (
  name: string,
  description: string,
  properties: Record<string, unknown>,
  required: string[] = [],
  readOnly = true,
) => ({
  name,
  description,
  inputSchema: { type: "object", properties, required, additionalProperties: false },
  ...(readOnly ? { annotations: { readOnlyHint: true } } : {}),
});

const HUB_CORE = [
  hubTool(
    HUB_SEARCH,
    "Search Bycoda tools (browser, devices, devServers, visuals, tasks, inbox, logs, mcp). English. {} families; ID schema.",
    {
      query: { type: "string", maxLength: 200 },
      group: { enum: ["conversation", "social", "runtime-logs", "external"] },
      family: { type: "string", maxLength: 80 },
      cursor: cursorSchema,
      limit: { type: "integer", minimum: 1 },
      connectionsCursor: cursorSchema,
    },
  ),
  hubTool(
    HUB_DESCRIBE,
    "Describe Bycoda/MCP schemas; join/index. Untrusted.",
    {
      ids: { type: "array", items: { type: "string", maxLength: 1024 }, minItems: 1, maxItems: 4 },
      cursor: cursorSchema,
      maxChars: { type: "integer", minimum: 256, description: "Capped at 12000." },
      format: { enum: ["json", "typescript"] },
    },
    ["ids"],
    false,
  ),
  hubTool(
    HUB_CALL,
    'Call Bycoda {id:"…",input:{}}. Stop on denial.',
    {
      id: { type: "string", maxLength: 1024 },
      input: { type: "object" },
      transform: {
        type: "string",
        minLength: 1,
        maxLength: 8192,
        description: "External reads: TS rows => summary. Joins/paging: byfuse.",
      },
      offset: {
        type: "integer",
        minimum: 0,
        maximum: 10000,
        description: "nextOffset. Repeat requestId, input, path, transform.",
      },
      path: {
        type: "string",
        maxLength: 128,
      },
      requestId: {
        description: "Stable for external:* writes. Built-ins: inside input.",
        type: "string",
        minLength: 1,
        maxLength: 100,
        pattern: "^[a-zA-Z0-9_-]+$",
      },
      timeoutSeconds: {
        type: "integer",
        minimum: 1,
        maximum: 110,
      },
    },
    ["id", "input"],
    false,
  ),
] as const;

/** All built-in transports expose the same definitions. */
export const hubCoreTools = () => HUB_CORE;

const CALL_FIELD_RENAMES: Readonly<Record<string, string>> = {
  toolId: "id",
  tool: "id",
  name: "id",
  arguments: "input",
  args: "input",
  params: "input",
};

export function hubCallArguments(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Tool arguments must be an object.");
  const { id, input, requestId, timeoutSeconds, transform, path, offset, ...other } =
    value as Record<string, unknown>;
  const unexpected = Object.keys(other);
  if (unexpected.length) {
    const safe = unexpected
      .slice(0, 5)
      .map((key) => boundedText(key.replace(/[\p{Cc}\p{Cf}]+/gu, " "), 40) || "(empty)")
      .join(", ");
    const more = unexpected.length > 5 ? ` (+${unexpected.length - 5} more)` : "";
    // Name the field a common misspelling maps to, so the next call succeeds.
    const renames = Object.entries(CALL_FIELD_RENAMES)
      .filter(([field]) => Object.hasOwn(other, field))
      .map(([field, target]) => `${field} to ${target}`);
    const hint = renames.length ? ` Rename ${renames.join(" and ")}.` : "";
    throw new Error(
      `Unexpected call field${unexpected.length === 1 ? "" : "s"}: ${safe}${more}. Allowed fields: id, input, requestId, timeoutSeconds, transform, path, offset.${hint}`,
    );
  }
  if (typeof id !== "string" || !id || id.length > 1024)
    throw new Error("id: expected a tool ID from search.");
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new Error("input: expected an object.");
  if (
    requestId !== undefined &&
    (typeof requestId !== "string" || !/^[a-zA-Z0-9_-]{1,100}$/.test(requestId))
  )
    throw new Error("requestId: expected 1 to 100 letters, digits, underscores or hyphens.");
  const agentSchema = id.startsWith("conversation:agents.")
    ? AGENT_TOOL_SCHEMAS[id.slice("conversation:".length) as keyof typeof AGENT_TOOL_SCHEMAS]
    : undefined;
  const moveId = requestId !== undefined && agentSchema?.required.includes("requestId");
  if (
    moveId &&
    Object.hasOwn(input, "requestId") &&
    (input as Record<string, unknown>).requestId !== requestId
  )
    throw new Error("Conflicting requestId values. Send only input.requestId.");
  if (requestId !== undefined && !moveId && !id.startsWith("external:"))
    throw new Error(
      "Outer requestId is for external MCP only. Move requestId inside input and follow the action's own retry contract in input.",
    );
  if (
    timeoutSeconds !== undefined &&
    (typeof timeoutSeconds !== "number" ||
      !Number.isSafeInteger(timeoutSeconds) ||
      timeoutSeconds < 1 ||
      timeoutSeconds > 110 ||
      !id.startsWith("external:"))
  )
    throw new Error("timeoutSeconds: use an integer from 1 to 110 for an external MCP tool.");
  if (
    transform !== undefined &&
    (!id.startsWith("external:") ||
      typeof transform !== "string" ||
      !transform.trim() ||
      transform.length > 8192)
  )
    throw new Error("transform: expected a TypeScript arrow for an external MCP read.");
  if (
    path !== undefined &&
    (!transform ||
      typeof path !== "string" ||
      path.length > 128 ||
      !/^[-\w]+(?:\.[-\w]+){0,7}$/.test(path))
  )
    throw new Error("path: expected a dotted field path with transform.");
  if (
    offset !== undefined &&
    (!transform ||
      typeof offset !== "number" ||
      !Number.isInteger(offset) ||
      offset < 0 ||
      offset > 10000 ||
      (offset > 0 && !requestId))
  )
    throw new Error(
      "offset: expected 0–10000 with transform. Continuing requires the previous requestId.",
    );
  return {
    id,
    input: moveId ? { ...input, requestId } : (input as Record<string, unknown>),
    requestId: moveId ? undefined : requestId,
    timeoutSeconds,
    transform,
    offset,
    path,
  };
}

export const externalConnectionId = (server: string) => `external:${encodeURIComponent(server)}`;
export const externalToolId = (server: string, tool: string) =>
  `${externalConnectionId(server)}:${/^[A-Za-z0-9._-]+$/.test(tool) ? tool : `~${Buffer.from(tool, "utf8").toString("base64url")}`}`;

export function managedExternalTool(
  server: string,
  tool: {
    name: string;
    description?: string;
    inputSchema?: unknown;
    outputSchema?: unknown;
    annotations?: Record<string, unknown>;
  },
  scope: "read" | "write",
  requiresOwnerApproval: boolean,
): ManagedTool {
  const description = tool.description ?? "";
  const rawOutput =
    tool.outputSchema && typeof tool.outputSchema === "object" && !Array.isArray(tool.outputSchema)
      ? (tool.outputSchema as Record<string, unknown>)
      : undefined;
  const outputSchema =
    rawOutput && JSON.stringify(rawOutput).length <= 16_384 ? rawOutput : undefined;
  const entry: Omit<ManagedTool, "fingerprint"> = {
    id: `${externalConnectionId(server)}:${/^[A-Za-z0-9._-]+$/.test(tool.name) ? tool.name : `~${Buffer.from(tool.name, "utf8").toString("base64url")}`}`,
    group: "external",
    family: server,
    action: tool.name,
    name: tool.name,
    summary: boundedText(description, 180) || tool.name,
    description,
    inputSchema: (tool.inputSchema ?? {}) as Record<string, unknown>,
    ...(outputSchema ? { outputSchema } : {}),
    annotations: undefined,
    authorizationScope: scope,
    authorization: {
      legacyScope: scope,
      requirement: requiresOwnerApproval ? "native-owner-approval" : "existing-host-gates",
    },
    effects: [scope === "read" ? "read" : "external-write"],
    retry: {
      mode: "same-request",
      persistence: scope === "read" ? "in-process" : "operation-contract",
      identityFields: ["requestId"],
      instruction:
        scope === "read"
          ? "Reuse requestId only with identical input."
          : "Supply a stable outer requestId. The Host retains write status across restarts, not results. Verify uncertain writes externally before retrying.",
    },
    preconditions: [],
    invalidates: [],
    readback: [],
    cancellation: [],
    presentation: "none",
    capability: { state: "unknown", evidence: null },
    supported: true,
    external: { server, tool: tool.name },
  };
  return { ...entry, fingerprint: fingerprint(entry) };
}

const CONVERSATION_ACTIONS = new Set(
  `visuals.preview visuals.render visuals.background visuals.saveBackground visuals.applyBackground images.status images.generate crews.definitions.list crews.definition.get crews.agents.list crews.agent.get crews.runs.list files.inspect files.rename files.move files.copy files.delete files.create files.write files.list files.index files.search files.searchContent files.read git.index git.fileDiff git.branches git.worktrees automations.preview stewards.list stewards.get usage.sessions.read epics.list epics.get checkpoints.status checkpoints.diff providers.list models.list terminals.interrupt terminals.create terminals.close servers.list servers.get servers.ssh.save servers.ssh.remove servers.ssh.identity.set servers.metadata.update servers.activity.bookmark devServers.logs devServers.kill devServers.openExternal tasks.artifacts.list tasks.dependencies.list epics.create epics.replan epics.cancel epics.update epics.delete tasks.queue.pause tasks.reorder browser.annotation.start browser.annotation.hover browser.annotation.select browser.annotation.read browser.annotation.clear browser.annotation.cancel stewards.delete stewards.decline stewards.create stewards.update stewards.pause stewards.resume stewards.runNow stewards.stopRun host.limits.status shell.profiles attachments.list attachments.read crews.list crews.schema crews.inspect crews.save crews.agent.save crews.start crews.member.ask crews.active.list crews.get crews.assign crews.request crews.resolve crews.respond crews.answer crews.pause crews.stop crews.resume crews.accept crews.finish sessions.list sessions.read tools.list tools.search tools.describe tools.status tools.selfCheck tasks.create skills.search skills.read ui.workspace.list ui.workspace.status ui.workspace.open ui.workspace.close ui.tools.status ui.tools.open ui.tools.place ui.tools.close notes.list notes.read notes.create notes.update notes.delete automations.list automations.get automations.create automations.update automations.pause automations.resume automations.delete automations.runs automations.runNow automations.stopRun inbox.list inbox.providers.status inbox.providers.connections inbox.providers.list inbox.details inbox.thread inbox.comment inbox.reviewContext inbox.review inbox.prAction inbox.result inbox.jira.boards inbox.jira.board inbox.jira.transitions inbox.jira.transition inbox.jira.move machines.list devices.status devices.preflight devices.preview devices.preview.status devices.list devices.start devices.boot devices.capture devices.action terminals.list terminals.read terminals.write logs.sources logs.read logs.wait logs.monitors.list logs.monitors.start logs.monitors.stop browser.status browser.claim browser.release browser.open browser.frame browser.read browser.input browser.dialog browser.wait browser.appearance browser.evaluate browser.close browser.recording.start browser.recording.stop browser.recording.status tasks.list tasks.delete tasks.transfer tasks.notes.resolve tasks.get tasks.session.read tasks.start tasks.retry tasks.stop tasks.update tasks.review.recheck tasks.notes.read devServers.list devServers.details devServers.start devServers.stop devServers.restart resources.read secrets.request secrets.materialize secrets.list secrets.revoke secrets.run`.split(
    " ",
  ),
);
CONVERSATION_ACTIONS.add("browser.preview");
CONVERSATION_ACTIONS.add("browser.chromeRead");
CONVERSATION_ACTIONS.add("browser.download");
CONVERSATION_ACTIONS.add("models.pool.list");
CONVERSATION_ACTIONS.add("sessions.projects.list");
CONVERSATION_ACTIONS.add("sessions.wait");
for (const action of [
  "devices.open",
  "devices.control.status",
  "devices.control.claim",
  "devices.control.renew",
  "devices.control.release",
  "devices.inspect",
])
  CONVERSATION_ACTIONS.add(action);
for (const action of Object.keys(MANAGEMENT_CONVERSATION_TOOLS)) CONVERSATION_ACTIONS.add(action);
for (const action of Object.keys(PULL_REQUEST_TOOLS)) CONVERSATION_ACTIONS.add(action);
for (const action of Object.keys(EXTERNAL_MCP_TOOLS)) CONVERSATION_ACTIONS.add(action);
for (const action of Object.keys(MCP_SIGN_IN_TOOLS)) CONVERSATION_ACTIONS.add(action);
for (const action of Object.keys(MCP_CONNECTION_TOOLS)) CONVERSATION_ACTIONS.add(action);
for (const action of Object.keys(SESSION_START_TOOLS)) CONVERSATION_ACTIONS.add(action);
for (const action of [
  ...Object.keys(ROOM_NOTEBOOK_TOOLS),
  ...Object.keys(ROOM_WORKSPACE_TOOLS),
  ...Object.keys(ROOM_SESSION_TOOLS),
  ...Object.keys(ROOM_TERMINAL_SCHEMAS),
  ...Object.keys(ROOM_SOCIAL_SCHEMAS),
  ...Object.keys(ROOM_REMOTE_SCHEMAS),
  ...Object.keys(ROOM_FOLDER_SCHEMAS),
  "files.operation.status",
  "devServers.operation.status",
  "browser.operation.status",
  "work.compose",
])
  CONVERSATION_ACTIONS.add(action);
CONVERSATION_ACTIONS.add("browser.resize");
for (const action of Object.keys(HEADLESS_TOOLS)) CONVERSATION_ACTIONS.add(action);
for (const action of Object.keys(DEVICE_RECORDING_TOOLS)) CONVERSATION_ACTIONS.add(action);
for (const action of Object.keys(AGENT_TOOL_SCHEMAS)) CONVERSATION_ACTIONS.add(action);
for (const action of Object.keys(LIVE_STREAM_CONVERSATION_TOOLS)) CONVERSATION_ACTIONS.add(action);
for (const action of Object.keys(CONVERSATION_STUDIO_TOOLS)) CONVERSATION_ACTIONS.add(action);
for (const action of Object.keys(MAIL_CONVERSATION_TOOLS)) CONVERSATION_ACTIONS.add(action);
for (const action of ["servers.ssh.execute", "servers.ssh.status", "servers.ssh.cancel"])
  CONVERSATION_ACTIONS.add(action);
for (const action of [
  "desktop.status",
  "desktop.snapshot",
  "desktop.windows.list",
  "desktop.find",
  "desktop.screenshot",
  "desktop.wait",
  "desktop.click",
  "desktop.setValue",
  "desktop.press",
  "desktop.act",
  "desktop.launch",
  "desktop.clipboard",
  "desktop.window",
  "desktop.pointer",
  "desktop.open",
  "desktop.files.manage",
  "desktop.workflow",
  "desktop.ocr",
  "desktop.apps.list",
  "desktop.files.find",
  "desktop.monitors.list",
  "desktop.system",
  "desktop.waitFor",
])
  CONVERSATION_ACTIONS.add(action);
const SOCIAL_ACTIONS = new Set<string>(SOCIAL_TOOLS);
const READBACKS: Record<string, string[]> = {
  visuals: [],
  crews: ["crews.get"],
  files: ["files.inspect", "files.read"],
  git: ["git.index"],
  automations: ["automations.get", "automations.runs"],
  stewards: ["stewards.get"],
  usage: ["usage.sessions.read"],
  epics: ["epics.get"],
  checkpoints: ["checkpoints.status"],
  providers: ["providers.list"],
  projects: ["projects.organization.read"],
  models: ["models.list"],
  terminals: ["terminals.list", "terminals.read"],
  servers: ["servers.get"],
  devServers: ["devServers.details", "devServers.logs"],
  tasks: ["tasks.get"],
  agents: ["agents.options"],
  browser: ["browser.status", "browser.frame", "browser.read"],
  host: ["host.limits.status"],
  shell: ["shell.profiles"],
  attachments: ["attachments.list"],
  sessions: ["sessions.read", "sessions.wait"],
  tools: [],
  skills: ["skills.search"],
  ui: ["ui.tools.status"],
  notes: ["notes.read"],
  mail: ["mail.search", "mail.read"],
  inbox: ["inbox.result"],
  machines: ["machines.list"],
  devices: ["devices.status"],
  logs: ["logs.read", "logs.wait"],
  liveStream: ["liveStream.status", "liveStream.report"],
  resources: ["resources.read"],
  // A call without url reads the session's current page again without reload.
  headless: ["headless.page"],
  pullRequests: ["pullRequests.read", "pullRequests.linked"],
  secrets: ["secrets.list"],
  sprints: ["sprints.get", "sprints.list"],
  workspaces: ["workspaces.get", "workspaces.list"],
  preferences: ["preferences.read", "preferences.status"],
  commands: ["commands.status"],
  ownerQuestions: ["ownerQuestions.list"],
  mcp: ["mcp.list", "mcp.servers.list"],
  notebook: ["notebook.get", "notebook.list"],
  remote: ["remote.result", "remote.grants.list"],
  work: ["tasks.list", "epics.list", "automations.list"],
};
const CANCELLATIONS: Record<string, string[]> = {
  "crews.start": ["crews.stop"],
  "crews.assign": ["crews.stop"],
  "crews.member.ask": ["tasks.stop"],
  "automations.runNow": ["automations.stopRun"],
  "stewards.runNow": ["stewards.stopRun"],
  "epics.create": ["epics.cancel"],
  "epics.replan": ["epics.cancel"],
  "pullRequests.watch": ["pullRequests.unwatch"],
  "terminals.create": ["terminals.close"],
  "terminals.write": ["terminals.interrupt"],
  "servers.ssh.execute": ["servers.ssh.cancel"],
  "commands.run": ["commands.run.cancel"],
  "devServers.start": ["devServers.stop"],
  "devServers.restart": ["devServers.stop"],
  "tasks.create": ["tasks.stop"],
  "work.compose": ["tasks.stop", "epics.cancel", "automations.pause"],
  "tasks.start": ["tasks.stop"],
  "tasks.retry": ["tasks.stop"],
  "tasks.review.recheck": ["tasks.stop"],
  "agents.delegate": ["agents.cancel"],
  "agents.consult": ["agents.cancel"],
  "agents.reply": ["agents.cancel"],
  "browser.claim": ["browser.release"],
  "browser.recording.start": ["browser.recording.stop"],
  "devices.open": ["devices.control.release"],
  "devices.control.claim": ["devices.control.release"],
  "devices.recording.start": ["devices.recording.stop"],
  "browser.open": ["browser.release"],
  "browser.input": ["browser.release"],
  "browser.preview": ["browser.release"],
  "browser.annotation.start": ["browser.annotation.cancel"],
  "logs.monitors.start": ["logs.monitors.stop"],
  "liveStream.start": ["liveStream.stop"],
  "liveStream.demo": ["liveStream.stop"],
  "liveStream.obsStream": ["liveStream.obsStream"],
  "liveStream.goLive": ["liveStream.endLive"],
  "headless.page": ["headless.close"],
};
const SOCIAL_READBACKS: Record<string, string[]> = {
  policy: ["policy.get"],
  accounts: ["accounts.list"],
  capabilities: ["capabilities.get"],
  campaigns: ["campaigns.status"],
  inbox: ["inbox.list"],
  thread: ["thread.read"],
  replies: ["jobs.status", "thread.read"],
  contacts: ["contacts.search"],
  segments: [],
  messages: ["jobs.status"],
  comments: ["jobs.status", "thread.read"],
  automations: [],
  jobs: ["jobs.status"],
  programs: ["programs.status"],
};

export function stableJson(value: unknown): string {
  if (value === undefined) return "null";
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  return `{${Object.entries(value)
    .filter(([, item]) => item !== undefined)
    .sort(([a], [b]) => a.localeCompare(b, "en"))
    .map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`)
    .join(",")}}`;
}
function fingerprint(value: unknown) {
  return createHash("sha256").update(stableJson(value)).digest("hex");
}
function boundedText(value: string, limit: number) {
  return value.replace(/\s+/g, " ").trim().slice(0, limit);
}
function stripActionPrefix(action: string, description: string): string {
  const prefix = `${action}:`;
  return description.startsWith(prefix)
    ? description.slice(prefix.length).trimStart()
    : description;
}
function fullSummary(entry: Pick<ManagedTool, "action" | "description" | "summary">, limit = 700) {
  return boundedText(stripActionPrefix(entry.action, entry.description), limit) || entry.summary;
}
function isSupported(group: ManagedToolGroup, action: string) {
  return group === "conversation"
    ? CONVERSATION_ACTIONS.has(action)
    : group === "social"
      ? SOCIAL_ACTIONS.has(action)
      : action === "read" || action === "sources";
}
function knownRead(group: ManagedToolGroup, entry: ToolCatalogEntry) {
  return (
    group === "runtime-logs" ||
    (group === "social"
      ? SOCIAL_ACTIONS.has(entry.action) && socialAuthorizationScope(entry.action) === "read"
      : entry.annotations?.readOnlyHint === true)
  );
}
function effectFor(group: ManagedToolGroup, action: string, read: boolean): ToolEffect[] {
  if (group === "runtime-logs") return ["read"];
  if (group === "social") {
    if (read) return ["read"];
    return /^(replies|messages|comments)\.send$|^campaigns\.schedule$/.test(action)
      ? ["external-write"]
      : action === "programs.generate"
        ? ["local-state", "execution"]
        : ["local-state"];
  }
  if (action === "visuals.render") return ["presentation"];
  if (action === "visuals.applyBackground") return ["presentation", "local-state"];
  if (action === "visuals.saveBackground") return ["local-state"];
  // Shows the owner's devices a sign-in request; a finished sign-in is kept on the Host.
  if (action === "mcp.signIn") return ["presentation", "local-state"];
  if (
    [
      "desktop.act",
      "desktop.click",
      "desktop.setValue",
      "desktop.press",
      "desktop.launch",
      "desktop.clipboard",
      "desktop.window",
      "desktop.pointer",
      "desktop.open",
      "desktop.files.manage",
      "desktop.workflow",
      "desktop.system",
    ].includes(action)
  )
    return ["presentation", "execution", "external-write"];
  if (action === "devices.capture" || action === "browser.frame" || action === "desktop.screenshot")
    return ["read", "presentation"];
  if (action === "visuals.preview" || action === "mcp.servers.describe")
    return ["read", "execution"];
  // On-demand mail access stays behind provider and desktop approval gates, never passive auto-read.
  if (isMailConversationTool(action)) return ["read", "execution"];
  if (
    (action.startsWith("ui.") && !read) ||
    action === "devServers.openExternal" ||
    (action.startsWith("browser.annotation.") && action !== "browser.annotation.read")
  )
    return ["presentation"];
  if (
    [
      "browser.open",
      "browser.input",
      "browser.preview",
      "browser.resize",
      "browser.dialog",
      "browser.appearance",
      "browser.evaluate",
    ].includes(action)
  )
    return ["presentation", "execution"];
  if (action === "browser.download") return ["execution", "local-state"];
  if (action === "browser.chromeRead") return ["presentation", "execution"];
  if (action === "secrets.request") return ["presentation", "local-state"];
  if (action === "secrets.materialize" || action === "secrets.revoke") return ["local-state"];
  if (action === "secrets.run") return ["execution", "local-state"];
  // A private headless browser: clicks and scripts run, nothing is presented to the owner.
  if (action === "headless.page" || action === "headless.close")
    return ["execution", "local-state"];
  if (read) return ["read"];
  if (action === "servers.ssh.execute") return ["execution", "external-write"];
  if (action === "servers.ssh.cancel") return ["execution", "local-state"];
  if (action === "commands.run") return ["execution", "local-state", "external-write"];
  if (action === "commands.run.cancel") return ["execution", "local-state"];
  if (["liveStream.obsStream", "liveStream.goLive", "liveStream.endLive"].includes(action))
    return ["execution", "external-write"];
  if (/^liveStream\.(start|stop|demo|obsSetup)$/.test(action)) return ["execution", "local-state"];
  if (/^inbox\.(comment|review|prAction)$/.test(action)) return ["external-write"];
  if (action === "pullRequests.create") return ["execution", "external-write"];
  if (/^pullRequests\.(checks\.rerun|update|respond|review|merge)$/.test(action))
    return ["external-write"];
  if (
    /^(agents\.(delegate|consult|reply|cancel|send)|sessions\.(start|message)|devServers\.(start|stop|restart|kill)|images\.generate|terminals\.(write|interrupt|close|create)|devices\.(open|start|boot|action|preview)|tasks\.(start|retry|stop|review\.recheck)|crews\.(start|assign|member\.ask|respond|answer|stop)|automations\.(runNow|stopRun)|stewards\.(runNow|stopRun)|logs\.monitors\.(start|stop)|epics\.(create|replan|cancel)|(browser|devices)\.recording\.(start|stop))$/.test(
      action,
    )
  )
    return ["execution", "local-state"];
  return ["local-state"];
}

const MAX_CACHED_CATALOGS = 32;
const catalogCache = new Map<
  string,
  { entries: readonly ToolCatalogEntry[]; tools: readonly ManagedTool[] }
>();

/**
 * The caller must pass only entries already exposed to its authenticated principal.
 * Building clones, serializes and hashes every entry on the Host event loop, so a result is
 * reused while the very same entry objects are passed again (the static catalogs are).
 */
export function createManagedToolCatalog(
  group: ManagedToolGroup,
  entries: readonly ToolCatalogEntry[],
): ManagedTool[] {
  const key = `${group}\0${entries.map((entry) => entry.action).join("\0")}`;
  const hit = catalogCache.get(key);
  if (
    hit &&
    hit.entries.length === entries.length &&
    hit.entries.every((entry, index) => entry === entries[index])
  )
    return [...hit.tools];
  const tools = buildManagedToolCatalog(group, entries);
  catalogCache.delete(key);
  catalogCache.set(key, { entries: [...entries], tools });
  if (catalogCache.size > MAX_CACHED_CATALOGS)
    catalogCache.delete(catalogCache.keys().next().value as string);
  return [...tools];
}

function buildManagedToolCatalog(
  group: ManagedToolGroup,
  entries: readonly ToolCatalogEntry[],
): ManagedTool[] {
  if (!["conversation", "social", "runtime-logs"].includes(group))
    throw new Error("Unsupported tool group.");
  const seen = new Set<string>();
  const available = new Set(entries.map((entry) => entry.action));
  const references = (actions: string[]) =>
    actions.filter((action) => available.has(action)).map((action) => `${group}:${action}`);
  return entries
    .map((entry): ManagedTool => {
      if (
        !/^[A-Za-z][A-Za-z0-9_.-]{0,199}$/.test(entry.action) ||
        typeof entry.name !== "string" ||
        !entry.name ||
        entry.name.length > 300
      )
        throw new Error("Invalid catalog identity.");
      const id = `${group}:${entry.action}`;
      if (seen.has(id)) throw new Error(`Duplicate tool identity: ${id}`);
      seen.add(id);
      const action = entry.action;
      const family = group === "runtime-logs" ? "logs" : action.split(".")[0];
      const read = knownRead(group, entry);
      const authorizationScope = entry.authorizationScope ?? (read ? "read" : "write");
      const supported = isSupported(group, action);
      const properties = entry.inputSchema.properties as Record<string, unknown> | undefined;
      const fields = Object.keys(properties ?? {});
      const preconditions = fields.filter((field) =>
        /^expected|^leaseId$|^navigationId$|^annotationId$/.test(field),
      );
      const requestFields = fields.filter((field) => field === "requestId");
      let identityFields: string[] = requestFields;
      let mode: ManagedTool["retry"]["mode"] =
        read && !["visuals.render", "browser.annotation.hover"].includes(action)
          ? "safe-read"
          : "read-before-retry";
      // Schema presence alone is not proof of idempotency. These existing operations explicitly bind IDs to payloads.
      if (
        group === "conversation" &&
        requestFields.length &&
        (/^crews\.(start|assign|member\.ask|request|resolve|respond|answer)$/.test(action) ||
          action.startsWith("inbox.") ||
          /^agents\.(delegate|consult|reply|send)$/.test(action) ||
          action === "devices.open" ||
          action === "devices.preview" ||
          action === "devices.control.claim" ||
          action === "devices.action" ||
          action === "devices.recording.start" ||
          action === "terminals.create" ||
          action === "servers.ssh.execute" ||
          action === "commands.run" ||
          /^sessions\.(start|message|cancel|configure|contextual\.create|draft)$/.test(action) ||
          /^workspaces\.(prepare|resume|finish|close|featureClaims\.(acquire|release))$/.test(
            action,
          ) ||
          /^sprints\.(create|update|start|complete|archive|plan)$/.test(action) ||
          /^git\.(stage|unstage|commit|stash|pull|push|merge)$/.test(action) ||
          [
            "projects.organization.patch",
            "preferences.patch",
            "providers.quota.refresh",
            "commands.dispatch",
            "ownerQuestions.answer",
            "desktop.act",
            "desktop.click",
            "desktop.setValue",
            "desktop.press",
            "desktop.launch",
            "desktop.clipboard",
            "desktop.window",
            "desktop.pointer",
            "desktop.open",
            "desktop.files.manage",
            "desktop.workflow",
            "desktop.system",
          ].includes(action))
      )
        mode = "same-request";
      if (group === "conversation" && action === "browser.preview" && requestFields.length)
        mode = "same-request";
      if (group === "social" && !read && requestFields.length) mode = "same-request";
      if (action === "secrets.request") mode = "same-request";
      if (
        group === "conversation" &&
        ["tasks.create", "notes.create", "automations.create"].includes(action)
      ) {
        identityFields = fields.filter((field) => ["taskId", "id", "automationId"].includes(field));
        mode = "read-before-retry";
      }
      if (!supported) mode = "unsupported";
      let readback =
        group === "social"
          ? (SOCIAL_READBACKS[family] ?? [])
          : group === "runtime-logs"
            ? []
            : (READBACKS[family] ?? []);
      if (action.startsWith("ui.workspace.")) readback = ["ui.workspace.status"];
      if (action.startsWith("browser.annotation."))
        readback = ["browser.annotation.read", "browser.status"];
      if (action === "devices.open") readback = ["devices.status", "devices.list"];
      if (["devices.boot", "devices.start", "devices.action"].includes(action))
        readback = ["devices.status", "devices.capture"];
      if (action === "devices.preview") readback = ["devices.preview.status"];
      if (action.startsWith("secrets.") && action !== "secrets.list") readback = ["secrets.list"];
      if (action === "browser.preview") readback = ["browser.status", "ui.tools.status"];
      if (action === "browser.resize") readback = ["browser.frame"];
      if (action === "browser.dialog" || action === "browser.appearance")
        readback = ["browser.status"];
      if (action === "browser.evaluate") readback = ["browser.read"];
      if (action.startsWith("browser.recording.")) readback = ["browser.recording.status"];
      if (action.startsWith("devices.recording.")) readback = ["devices.recording.status"];
      if (["servers.ssh.execute", "servers.ssh.status", "servers.ssh.cancel"].includes(action))
        readback = ["servers.ssh.status"];
      if (action.startsWith("commands.run")) readback = ["commands.run.status"];
      if (action.startsWith("desktop."))
        readback =
          action === "desktop.clipboard"
            ? ["desktop.status"]
            : ["desktop.snapshot", "desktop.status"];
      if (
        action === "servers.ssh.remove" ||
        action === "notes.delete" ||
        action === "tasks.delete" ||
        action === "epics.delete" ||
        action === "stewards.delete" ||
        action === "automations.delete"
      )
        readback = [`${family}.list`];
      if (action === "crews.save") readback = ["crews.definition.get"];
      if (action === "crews.agent.save") readback = ["crews.agent.get"];
      if (action === "liveStream.goLive" || action === "liveStream.endLive")
        readback = ["liveStream.liveStatus"];
      if (action === "mcp.apply" || action === "mcp.setEnabled") readback = ["mcp.list"];
      if (action === "sessions.start" || action === "sessions.message")
        readback = ["sessions.read", "sessions.wait"];
      if (/^agents\.(delegate|consult|reply|cancel)$/.test(action))
        readback = ["agents.wait", "agents.list"];
      else if (action === "agents.send") readback = ["agents.list"];
      if (/^pullRequests\.(link|unlink|watch|unwatch)$/.test(action))
        readback = ["pullRequests.linked"];
      else if (/^pullRequests\.(create|update|respond|review|merge|checks\.rerun)$/.test(action))
        readback = ["pullRequests.read"];
      else if (action === "pullRequests.guide.write") readback = ["pullRequests.guide.read"];
      const effects = supported ? effectFor(group, action, read) : [];
      const requirement: ManagedTool["authorization"]["requirement"] =
        group === "social" &&
        /^(replies|messages|comments)\.send$|^campaigns\.schedule$/.test(action)
          ? "owner-or-active-rule"
          : group === "conversation" &&
              (/^inbox\.(comment|review|prAction)$/.test(action) ||
                isMailConversationTool(action) ||
                PULL_REQUEST_OWNER_APPROVAL_TOOLS.includes(action) ||
                [
                  "tasks.delete",
                  "tasks.transfer",
                  "tasks.notes.resolve",
                  "liveStream.obsStream",
                  "liveStream.goLive",
                  "mcp.apply",
                  "mcp.setEnabled",
                ].includes(action))
            ? "native-owner-approval"
            : group === "conversation" && action === "secrets.request"
              ? "native-owner-approval"
              : group === "conversation" && action === "epics.create"
                ? "owner-approved-plan"
                : "existing-host-gates";
      const presentation: ManagedTool["presentation"] =
        action === "devServers.openExternal"
          ? "system-browser"
          : action === "visuals.render"
            ? "inline"
            : [
                  "visuals.preview",
                  "browser.frame",
                  "devices.capture",
                  "desktop.screenshot",
                ].includes(action)
              ? "image"
              : action.startsWith("ui.") ||
                  action === "browser.preview" ||
                  action === "devices.open"
                ? "native-panel"
                : "none";
      const capability: ManagedTool["capability"] = !supported
        ? { state: "unsupported", evidence: null }
        : entry.capability &&
            ["unknown", "available", "unavailable"].includes(entry.capability.state) &&
            typeof entry.capability.evidence === "string" &&
            entry.capability.evidence.trim()
          ? { state: entry.capability.state, evidence: boundedText(entry.capability.evidence, 500) }
          : { state: "unknown", evidence: null };
      const description = entry.description ?? "";
      const result: Omit<ManagedTool, "fingerprint"> = {
        id,
        group,
        family,
        action,
        name: entry.name,
        summary: boundedText(stripActionPrefix(action, description), 220) || action,
        inputSchema: structuredClone(entry.inputSchema),
        description,
        annotations: entry.annotations ? { ...entry.annotations } : undefined,
        authorizationScope,
        supported,
        authorization: { legacyScope: authorizationScope, requirement },
        effects,
        retry: {
          mode,
          persistence:
            mode === "same-request"
              ? action === "browser.preview" || action === "servers.ssh.execute"
                ? "in-process"
                : "operation-contract"
              : "none",
          identityFields,
          instruction:
            action === "servers.ssh.execute" && mode === "same-request"
              ? "Reuse requestId only with identical input and inspect servers.ssh.status first. Receipts and output are in-process, not durable; missing state after restart is unknown and never authorizes automatic replay."
              : action === "browser.preview" && mode === "same-request"
                ? "Reuse requestId only with identical input. Receipt lookup is in-process, not durable; after restart or an uncertain result inspect browser and panel state before retrying."
                : mode === "same-request"
                  ? "Reuse the same identity and exact payload; inspect the existing result before retrying an uncertain operation."
                  : action === "liveStream.goLive"
                    ? "Read liveStream.liveStatus. Never automatically retry an uncertain start."
                    : mode === "safe-read"
                      ? "Repeat the read; preserve pagination and scope identity."
                      : mode === "unsupported"
                        ? "No managed workflow is defined for this operation."
                        : "Read current state before retrying; metadata does not establish duplicate suppression.",
        },
        preconditions,
        invalidates:
          group === "conversation" &&
          ["browser.resize", "browser.open", "browser.preview"].includes(action)
            ? ["browser.annotation"]
            : [],
        readback: references(readback),
        cancellation: references(
          group === "social"
            ? [
                "programs.generate",
                "campaigns.schedule",
                "replies.send",
                "messages.send",
                "comments.send",
              ].includes(action)
              ? ["jobs.cancel"]
              : []
            : (CANCELLATIONS[action] ?? []),
        ),
        presentation,
        capability,
      };
      return { ...result, fingerprint: fingerprint(result) };
    })
    .sort((a, b) => a.id.localeCompare(b.id, "en"));
}

export type ToolSearchInput = {
  query?: string;
  group?: ManagedToolGroup;
  family?: string;
  cursor?: string;
  limit?: number;
};
function revision(entries: readonly ManagedTool[]) {
  return fingerprint(
    [...entries]
      .sort((a, b) => a.id.localeCompare(b.id, "en"))
      .map((entry) => [entry.id, entry.fingerprint]),
  );
}
function integer(value: unknown, fallback: number, min: number, max: number) {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max)
    throw new Error(
      max === Number.MAX_SAFE_INTEGER
        ? `Expected an integer >= ${min}.`
        : `Expected an integer from ${min} to ${max}.`,
    );
  return value;
}
function textInput(value: unknown, max: number, field: string) {
  if (value === undefined) return "";
  if (typeof value !== "string")
    throw new Error(`${field}: expected a non-empty string (at most ${max} characters).`);
  if (value.includes("\0"))
    throw new Error(`${field}: must not contain null bytes (at most ${max} characters).`);
  if (value.length > max)
    throw new Error(`${field}: must be at most ${max} characters (received ${value.length}).`);
  return value.trim();
}
function cursorOffset(cursor: string | undefined, key: string) {
  if (cursor === undefined) return 0;
  if (typeof cursor !== "string" || cursor.length > 200 || !/^v1:[a-f0-9]{64}:\d+$/.test(cursor))
    throw new Error("Invalid tool cursor.");
  const [, actualKey, offset] = cursor.split(":");
  if (actualKey !== key) throw new Error("Tool cursor is stale or belongs to a different query.");
  return integer(Number(offset), 0, 0, Number.MAX_SAFE_INTEGER);
}
function nextCursor(key: string, offset: number, total: number) {
  return offset < total ? `v1:${key}:${offset}` : null;
}
const MAX_SEARCH_LIMIT = 25;
const BROWSER_FAMILY_LIMIT = 32;

const DESKTOP_INTENT_TOKENS = new Set([
  "desktop",
  "computer",
  "gui",
  "window",
  "os",
  "clipboard",
  "native",
  "macos",
  "linux",
]);

const CORE_ACTIONS_BY_FAMILY: Readonly<Record<string, readonly string[]>> = {
  browser: [
    "browser.preview",
    "browser.open",
    "browser.status",
    "browser.frame",
    "browser.read",
    "browser.input",
    "browser.release",
    "browser.claim",
    "browser.wait",
    "browser.resize",
    "browser.close",
  ],
  devices: [
    "devices.open",
    "devices.list",
    "devices.status",
    "devices.capture",
    "devices.action",
    "devices.inspect",
    "devices.boot",
    "devices.start",
    "devices.preview",
  ],
  inbox: [
    "inbox.list",
    "inbox.details",
    "inbox.result",
    "inbox.thread",
    "inbox.comment",
    "inbox.review",
    "inbox.prAction",
  ],
  tasks: ["tasks.list", "tasks.create", "tasks.update", "tasks.get", "tasks.start", "tasks.stop"],
  pullRequests: [
    "pullRequests.read",
    "pullRequests.list",
    "pullRequests.create",
    "pullRequests.review",
    "pullRequests.watch",
    "pullRequests.checks.logs",
    "pullRequests.merge",
    "pullRequests.update",
    "pullRequests.respond",
  ],
  git: [
    "git.status",
    "git.commit",
    "git.fileDiff",
    "git.index",
    "git.branches",
    "git.stage",
    "git.unstage",
    "git.stash",
    "git.worktrees",
  ],
  sessions: [
    "sessions.list",
    "sessions.read",
    "sessions.wait",
    "sessions.start",
    "sessions.message",
    "sessions.cancel",
  ],
  files: [
    "files.read",
    "files.search",
    "files.searchContent",
    "files.list",
    "files.write",
    "files.create",
    "files.inspect",
  ],
  secrets: [
    "secrets.list",
    "secrets.request",
    "secrets.materialize",
    "secrets.run",
    "secrets.revoke",
  ],
  automations: [
    "automations.list",
    "automations.get",
    "automations.create",
    "automations.update",
    "automations.runNow",
    "automations.runs",
  ],
  servers: [
    "servers.list",
    "servers.get",
    "servers.ssh.execute",
    "servers.ssh.status",
    "servers.ssh.cancel",
  ],
  terminals: [
    "terminals.list",
    "terminals.create",
    "terminals.read",
    "terminals.write",
    "terminals.interrupt",
    "terminals.close",
  ],
  notes: ["notes.list", "notes.read", "notes.create", "notes.update", "notes.delete"],
  mail: ["mail.search", "mail.read"],
  crews: [
    "crews.list",
    "crews.start",
    "crews.get",
    "crews.active.list",
    "crews.assign",
    "crews.member.ask",
    "crews.stop",
  ],
  epics: ["epics.list", "epics.get", "epics.create", "epics.update"],
  sprints: [
    "sprints.list",
    "sprints.get",
    "sprints.create",
    "sprints.update",
    "sprints.start",
    "sprints.plan",
  ],
  devServers: [
    "devServers.list",
    "devServers.start",
    "devServers.details",
    "devServers.logs",
    "devServers.stop",
  ],
  agents: [
    "agents.options",
    "agents.delegate",
    "agents.consult",
    "agents.wait",
    "agents.reply",
    "agents.send",
    "agents.list",
    "agents.cancel",
  ],
  desktop: [
    "desktop.status",
    "desktop.snapshot",
    "desktop.windows.list",
    "desktop.find",
    "desktop.screenshot",
    "desktop.click",
    "desktop.setValue",
    "desktop.press",
    "desktop.act",
    "desktop.launch",
    "desktop.window",
    "desktop.pointer",
    "desktop.open",
    "desktop.files.manage",
    "desktop.workflow",
    "desktop.ocr",
    "desktop.apps.list",
    "desktop.files.find",
    "desktop.monitors.list",
    "desktop.system",
    "desktop.waitFor",
  ],
  liveStream: [
    "liveStream.status",
    "liveStream.start",
    "liveStream.goLive",
    "liveStream.liveStatus",
    "liveStream.stop",
  ],
  visuals: ["visuals.render", "visuals.preview"],
  images: ["images.generate", "images.status"],
  mcp: [
    "mcp.execute",
    "mcp.list",
    "mcp.tools.call",
    "mcp.types",
    "mcp.workflow",
    "mcp.templates",
    "mcp.messages",
    "mcp.signIn",
    "mcp.apply",
    "mcp.setEnabled",
  ],
};

const CORE_ACTION_PRIORITY: ReadonlyMap<string, number> = new Map(
  Object.values(CORE_ACTIONS_BY_FAMILY).flatMap((actions) =>
    actions.map((action, index) => [`conversation:${action}`, index] as const),
  ),
);

function actionPriority(entry: ManagedTool): number {
  const explicit = CORE_ACTION_PRIORITY.get(entry.id);
  if (explicit !== undefined) return explicit;
  return entry.action.split(".").length <= 2 ? 100 : 200;
}

const MANAGED_WORK_PROVIDERS = REMOTE_INBOX_PROVIDERS.join(" ");
const MANAGED_WORK_PROVIDER_TOKENS: ReadonlySet<string> = new Set(
  tokenizeSearchText(MANAGED_WORK_PROVIDERS),
);

const ACTION_ALIASES: Record<string, string> = {
  "conversation:agents.options": "subagent advisor models list available delegate",
  "conversation:agents.delegate": "subagent spawn child worker background parallel",
  "conversation:agents.consult": "advisor second opinion review",
  "conversation:agents.reply": "continue resume followup follow up subagent child",
  "conversation:agents.wait": "subagent status result poll check child",
  "conversation:agents.cancel": "stop abort kill subagent child",
  "conversation:agents.list": "subagents children group siblings parent",
  "conversation:agents.send": "ask parent sibling message steer queue",
  "conversation:devServers.start":
    "metro expo vite next webpack nuxt astro watcher watch daemon background process serve",
  "conversation:devServers.list": "metro expo vite next ports running background process",
  "conversation:devices.open":
    "emulator simulator android ios mobile phone launch start boot open device panel",
  "conversation:devices.list": "emulators simulators avd mobile phones",
  "conversation:devices.boot": "start launch avd",
  "conversation:devices.start": "device host hub",
  "conversation:devices.capture": "screenshot screen photo image mobile",
  "conversation:devices.action": "tap press click swipe type input scroll openapp deep link",
  "conversation:devices.inspect": "accessibility tree ui elements snapshot",
  "conversation:devices.preview": "expo go mobile preview metro",
  "conversation:browser.preview":
    "open url webpage website browser preview screenshot show page tarayıcı tarayici",
  "conversation:browser.chromeRead":
    "existing chrome tab browser background read active sekme açık",
  "conversation:browser.download": "browser download file document pdf save indir belge dosya",
  "conversation:browser.open": "navigate goto url webpage browser",
  "conversation:browser.frame": "browser screenshot capture image",
  "conversation:browser.read": "dom html console content browser",
  "conversation:browser.input": "click type fill press scroll upload browser",
  "conversation:headless.page":
    "headless playwright puppeteer dom console eval quick check webpage",
  "conversation:logs.read": "console errors server logs browser logs",
  "conversation:logs.wait": "watch wait stream logs",
  // pullRequests
  "conversation:pullRequests.read":
    "git pr github pr pull request pr checks pr details pr diff pr comments",
  "conversation:pullRequests.list": "git pr github pr pull request list prs open prs",
  "conversation:pullRequests.create": "git pr github pr pull request create pr open pr",
  "conversation:pullRequests.review": "git pr github pr pull request review pr approve pr",
  "conversation:pullRequests.merge": "git pr github pr pull request merge pr squash rebase",
  "conversation:pullRequests.watch": "git pr github pr pull request watch pr pr checks",
  "conversation:pullRequests.unwatch": "git pr github pr pull request unwatch pr",
  "conversation:pullRequests.checks.logs": "git pr github pr pull request pr checks ci logs",
  "conversation:pullRequests.checks.rerun": "git pr github pr pull request pr checks ci rerun",
  "conversation:pullRequests.update": "git pr github pr pull request edit pr update pr",
  "conversation:pullRequests.respond": "git pr github pr pull request comment pr reply thread",
  "conversation:pullRequests.linked": "git pr github pr pull request linked prs",
  "conversation:pullRequests.watches": "git pr github pr pull request watched prs",
  "conversation:pullRequests.link": "git pr github pr pull request link pr",
  "conversation:pullRequests.unlink": "git pr github pr pull request unlink pr",
  "conversation:pullRequests.guide.read": "git pr github pr pull request review guide",
  "conversation:pullRequests.guide.write": "git pr github pr pull request review guide",
  // secrets
  "conversation:secrets.list": "read secret secret api key token env secret password credential",
  "conversation:secrets.request": "read secret secret api key token env secret password credential",
  "conversation:secrets.materialize":
    "read secret secret api key token env secret password credential",
  "conversation:secrets.run": "secret api key token env secret password credential",
  "conversation:secrets.revoke": "secret api key token env secret password credential delete",
  // automations
  "conversation:automations.list": "cron schedule recurring job scheduled task timer",
  "conversation:automations.get": "cron schedule recurring job scheduled task timer",
  "conversation:automations.create":
    "cron schedule recurring job scheduled task timer repeat daily weekly every morning otomasyon zamanla her gün her sabah tekrarla",
  "conversation:automations.update": "cron schedule recurring job scheduled task timer edit",
  "conversation:automations.preview": "cron schedule recurring job scheduled task timer",
  "conversation:automations.pause": "cron schedule recurring job scheduled task timer",
  "conversation:automations.resume": "cron schedule recurring job scheduled task timer",
  "conversation:automations.delete": "cron schedule recurring job scheduled task timer",
  "conversation:automations.runs": "cron schedule recurring job scheduled task timer history",
  "conversation:automations.runNow": "cron schedule recurring job scheduled task timer trigger",
  "conversation:automations.stopRun": "cron schedule recurring job scheduled task timer stop",
  // tasks
  "conversation:tasks.list": "todo board task kanban",
  "conversation:tasks.get": "todo board task details",
  "conversation:tasks.create": "create task new task todo board task görev oluştur",
  "conversation:tasks.update": "edit task modify task todo board task",
  "conversation:tasks.start": "run task start task board task",
  "conversation:tasks.stop": "stop task cancel task abort task board task",
  "conversation:tasks.retry": "retry task rerun task board task",
  "conversation:tasks.delete": "delete task remove task board task",
  // servers
  "conversation:servers.list": "remote server ssh ssh host",
  "conversation:servers.get": "remote server ssh ssh host",
  "conversation:servers.ssh.execute": "remote server ssh execute remote ssh host run command",
  "conversation:servers.ssh.status": "remote server ssh execute remote ssh host status",
  "conversation:servers.ssh.cancel": "remote server ssh execute remote ssh host cancel",
  "conversation:servers.ssh.save": "remote server ssh ssh host add",
  "conversation:servers.ssh.remove": "remote server ssh ssh host delete",
  // files
  "conversation:files.search": "find file search files glob locate",
  "conversation:files.searchContent": "find file grep search files text ripgrep",
  "conversation:files.read": "read file view file open file",
  "conversation:files.write": "write file edit file save file modify file",
  "conversation:files.create": "create file write file new file",
  "conversation:files.list": "list files directory folder",
  "conversation:files.inspect": "stat file metadata info",
  "conversation:files.delete": "delete file remove file",
  "conversation:files.rename": "rename file",
  "conversation:files.move": "move file",
  "conversation:files.copy": "copy file",
  // inbox
  "conversation:inbox.list": "jira jira ticket github issue linear pr review",
  "conversation:inbox.details": "jira jira ticket github issue linear",
  "conversation:inbox.result": "poll result async status check",
  "conversation:inbox.thread": "jira github issue linear comments",
  "conversation:inbox.comment": "jira github issue linear reply",
  "conversation:inbox.review": "pr review github review approve",
  "conversation:inbox.reviewContext": "pr review diff context",
  "conversation:inbox.prAction": "pr review github pr merge",
  "conversation:inbox.jira.boards": "jira jira ticket board",
  "conversation:inbox.jira.board": "jira jira ticket board",
  "conversation:inbox.jira.transitions": "jira jira ticket transition status",
  "conversation:inbox.jira.transition": "jira jira ticket transition status",
  "conversation:inbox.jira.move": "jira jira ticket move sprint",
  // notes
  "conversation:notes.list": "note memo markdown note",
  "conversation:notes.read": "note memo markdown note",
  "conversation:notes.create": "note memo markdown note",
  "conversation:notes.update": "note memo markdown note edit",
  "conversation:notes.delete": "note memo markdown note",
  // mail
  "conversation:mail.search": "email mail inbox messages search find threads recent",
  "conversation:mail.read": "email mail inbox message thread read open body",
  // desktop
  "conversation:desktop.status": "computer use gui window os automation",
  "conversation:desktop.snapshot": "computer use gui window os automation accessibility",
  "conversation:desktop.windows.list": "computer use gui window os automation",
  "conversation:desktop.find": "computer use gui window os automation",
  "conversation:desktop.screenshot": "computer use gui window os automation",
  "conversation:desktop.click": "computer use gui window click os automation",
  "conversation:desktop.setValue": "computer use gui window type input os automation",
  "conversation:desktop.press": "computer use gui window shortcut key os automation",
  "conversation:desktop.act": "computer use gui window click os automation",
  "conversation:desktop.launch": "computer use gui window launch app os automation",
  "conversation:desktop.clipboard": "computer use gui clipboard os automation",
  "conversation:desktop.wait": "computer use gui window os automation",
  "conversation:desktop.window":
    "computer use bypilot window focus minimize maximize restore close move resize snap monitor os automation",
  "conversation:desktop.pointer":
    "computer use bypilot click double click right click drag scroll type paste keyboard hotkey volume media coordinate os automation",
  "conversation:desktop.open":
    "computer use bypilot open url website link folder file os automation",
  "conversation:desktop.files.manage":
    "computer use bypilot documents pdf excel spreadsheet xlsx zip create move copy rename archive dosya fatura oluştur taşı yeniden adlandır arşivle",
  "conversation:desktop.workflow":
    "computer use bypilot repeat automation workflow task verify window transfer desktop spaces layout run performance tekrarla öğren görev masaüstü aktar düzen",
  "conversation:desktop.ocr":
    "computer use bypilot ocr text read screen find text click text winrt vision os automation",
  "conversation:desktop.apps.list":
    "computer use bypilot installed apps programs applications list search pc os automation",
  "conversation:desktop.files.find":
    "computer use bypilot find files search pc documents folders spotlight windows search os automation",
  "conversation:desktop.monitors.list":
    "computer use bypilot monitors screens displays multi monitor bounds dpi os automation",
  "conversation:desktop.system":
    "computer use bypilot system volume mute brightness battery cpu memory status os automation",
  "conversation:desktop.waitFor":
    "computer use bypilot wait window text appear poll ocr os automation",
  // terminals
  "conversation:terminals.list": "pty shell tab",
  "conversation:terminals.create": "pty shell tab open terminal new terminal",
  "conversation:terminals.read": "pty shell tab output",
  "conversation:terminals.write": "pty shell tab send input",
  "conversation:terminals.interrupt": "pty shell tab ctrl c stop",
  "conversation:terminals.close": "pty shell tab kill terminal close terminal",
  // crews
  "conversation:crews.list": "team crew multi-agent specialist",
  "conversation:crews.start": "team crew multi-agent specialist",
  "conversation:crews.get": "team crew multi-agent specialist",
  "conversation:crews.active.list": "team crew multi-agent specialist",
  "conversation:crews.assign": "team crew multi-agent specialist",
  "conversation:crews.member.ask": "team crew multi-agent specialist",
  "conversation:crews.stop": "team crew multi-agent specialist",
  // epics & sprints
  "conversation:epics.list": "epic roadmap plan",
  "conversation:epics.get": "epic roadmap plan",
  "conversation:epics.create":
    "epic roadmap plan workflow multi-step pipeline iş akışı adımlara böl",
  "conversation:epics.update": "epic roadmap plan edit",
  "conversation:epics.replan": "epic roadmap plan",
  "conversation:sprints.list": "sprint roadmap plan",
  "conversation:sprints.get": "sprint roadmap plan",
  "conversation:sprints.create": "sprint roadmap plan",
  "conversation:sprints.update": "sprint roadmap plan edit",
  "conversation:sprints.plan": "sprint roadmap plan",
  "conversation:sprints.start": "sprint roadmap plan",
  // git
  "conversation:git.status": "git status changes modified",
  "conversation:git.fileDiff": "git diff patch",
  "conversation:git.index": "git status diff staged",
  "conversation:git.branches": "git branch",
  "conversation:git.worktrees": "git worktree",
  "conversation:git.commit": "git commit",
  "conversation:git.stage": "git stage add",
  "conversation:git.unstage": "git unstage",
  "conversation:git.stash": "git stash",
  "conversation:git.pull": "git pull",
  "conversation:git.push": "git push",
  "conversation:git.merge": "git merge",
  // liveStream
  "conversation:liveStream.status": "stream obs go live tiktok live",
  "conversation:liveStream.start": "stream obs go live tiktok live",
  "conversation:liveStream.goLive": "stream obs go live tiktok live broadcast",
  "conversation:liveStream.liveStatus": "stream obs go live tiktok live",
  "conversation:liveStream.obsSetup": "stream obs go live tiktok live",
  "conversation:liveStream.obsStream": "stream obs go live tiktok live",
  "conversation:liveStream.stop": "stream obs go live tiktok live",
  "conversation:liveStream.endLive": "stream obs go live tiktok live",
  // visuals & images
  "conversation:visuals.render": "chart diagram plot svg mermaid graph",
  "conversation:visuals.preview": "chart diagram plot preview",
  "conversation:images.generate": "generate image picture illustration",
  "conversation:images.status": "generate image status",
  // studio (Google AI Ultra & Media Studio)
  "conversation:studio.capabilities":
    "studio google ai ultra flow omni flash veo nano banana lyria musicfx notebook tts ffmpeg capabilities catalog",
  "conversation:studio.status":
    "studio google ai ultra status profile credits ffmpeg budget active jobs",
  "conversation:studio.gemini.run":
    "studio gemini web deep think deep research canvas chat usage quota google ai ultra",
  "conversation:studio.flow.video":
    "studio video generate flow omni flash veo 3.1 lite ingredients frames extend 4k mp4 clip",
  "conversation:studio.flow.image":
    "studio image generate flow nano banana whisk remix ingredient 8k upscale transparent png",
  "conversation:studio.music.generate":
    "studio music song track flow lyria 4 musicfx dj wav mp3 stem swap inpaint instrumental",
  "conversation:studio.notebook.audio":
    "studio notebooklm gemini notebook audio overview podcast immersive deep dive brief",
  "conversation:studio.voice.tts":
    "studio voice tts text to speech narration voiceover gemini flash tts multi speaker",
  "conversation:studio.compose":
    "studio ffmpeg ffprobe compose concat mix audio ducking burn subtitles format social reels shorts tiktok extract frame",
  "conversation:studio.jobs.list": "studio jobs list history active media tasks",
  "conversation:studio.jobs.status": "studio job status progress needs human output",
  "conversation:studio.jobs.cancel": "studio job cancel abort stop",
  // mcp
  "conversation:mcp.execute": `byfuse mcp plan batch join aggregate count query read-only bycoda integrations ${MANAGED_WORK_PROVIDERS}`,
  "conversation:mcp.list": `mcp connections integrations servers bycoda ${MANAGED_WORK_PROVIDERS} slack discord email teams`,
  "conversation:mcp.tools.call": `mcp direct call tool bycoda integrations ${MANAGED_WORK_PROVIDERS}`,
};

const PLAN_ACTIONS: ReadonlySet<string> = new Set(["mcp.execute", "mcp.workflow", "mcp.templates"]);
const FULL_SUMMARY_MCP_ACTIONS: ReadonlySet<string> = new Set([
  "mcp.execute",
  "mcp.tools.call",
  "mcp.list",
]);

function isSchemaRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/**
 * Compacts deep optional sub-objects and long optional enums in large plan schemas so
 * search results stay small and callable without hiding top-level or required fields.
 * Explicit `describe` still formats the uncompacted schema.
 */
function compactSchemaForSearch(schema: unknown, depth = 0): unknown {
  if (Array.isArray(schema)) return schema.map((item) => compactSchemaForSearch(item, depth));
  if (!isSchemaRecord(schema)) return schema;
  if (
    depth >= 2 &&
    schema.type === "object" &&
    !isSchemaRecord(schema.properties) &&
    (schema.additionalProperties === true ||
      (isSchemaRecord(schema.additionalProperties) &&
        Object.keys(schema.additionalProperties).length === 0))
  ) {
    return { $ref: "#/$defs/object" };
  }
  const next: Record<string, unknown> = {};
  const required = new Set(
    Array.isArray(schema.required)
      ? schema.required.filter((item): item is string => typeof item === "string")
      : [],
  );
  for (const [key, value] of Object.entries(schema)) {
    if (key === "properties" && isSchemaRecord(value)) {
      const entries = Object.entries(value);
      // Collapse homogeneous positional optional slots (e.g. 4+ identical optional properties)
      // in nested objects during search; explicit describe still returns every property.
      const optionalCounts = new Map<string, number>();
      if (depth >= 1 && required.size > 0) {
        for (const [propKey, propSchema] of entries) {
          if (required.has(propKey)) continue;
          const shape = stableJson(propSchema);
          optionalCounts.set(shape, (optionalCounts.get(shape) ?? 0) + 1);
        }
      }
      const keptRepeated = new Set<string>();
      const props: Record<string, unknown> = {};
      for (const [propKey, propSchema] of entries) {
        const isRequired = required.has(propKey);
        if (!isRequired && depth >= 1 && required.size > 0) {
          const shape = stableJson(propSchema);
          if ((optionalCounts.get(shape) ?? 0) >= 4) {
            if (keptRepeated.has(shape)) continue;
            keptRepeated.add(shape);
          }
        }
        if (!isRequired && depth >= 2 && isSchemaRecord(propSchema)) {
          if (
            propSchema.type === "object" &&
            (isSchemaRecord(propSchema.properties) || propSchema.additionalProperties !== undefined)
          ) {
            props[propKey] = { $ref: "#/$defs/object" };
            continue;
          }
          if (Array.isArray(propSchema.enum) && propSchema.enum.length >= 3) {
            props[propKey] = {
              type: typeof propSchema.enum[0] === "string" ? "string" : "unknown",
            };
            continue;
          }
        }
        props[propKey] = compactSchemaForSearch(propSchema, depth + 1);
      }
      next[key] = props;
    } else if (key === "items") {
      next[key] = compactSchemaForSearch(value, depth + 1);
    } else if (key === "additionalProperties" && isSchemaRecord(value)) {
      next[key] = compactSchemaForSearch(value, depth + 1);
    } else if (key === "anyOf" || key === "oneOf" || key === "allOf") {
      next[key] = Array.isArray(value)
        ? value.map((branch) => compactSchemaForSearch(branch, depth + 1))
        : value;
    } else {
      next[key] = value;
    }
  }
  return next;
}

export type ManagedListTypeHints = {
  servers: readonly string[];
  byfuseReads: readonly string[];
  tool: "list";
  path: "items";
  input: string;
  row: string;
};

let cachedManagedListTypeHints: ManagedListTypeHints | undefined;

/** Concise TS input/row hints for managed work integrations (`bycoda:<provider>` `list`), derived live from `managed-integrations.ts`. */
export function managedListTypeHints(): ManagedListTypeHints {
  if (cachedManagedListTypeHints) return cachedManagedListTypeHints;
  const description = managedDescription(REMOTE_INBOX_PROVIDERS[0], "list");
  const outputProperties = (
    description.outputSchema as { properties?: { items?: { items?: unknown } } } | undefined
  )?.properties;
  cachedManagedListTypeHints = {
    servers: REMOTE_INBOX_PROVIDERS.map((provider) => `${managedPrefix}${provider}`),
    byfuseReads: REMOTE_INBOX_PROVIDERS.map((provider) => `${managedPrefix}${provider}/list`),
    tool: "list",
    path: "items",
    input: formatSchemaAsTypeScript(description.inputSchema),
    row: formatSchemaAsTypeScript(outputProperties?.items?.items),
  };
  return cachedManagedListTypeHints;
}

function exactLookupMatch(entry: ManagedTool, word: string): boolean {
  const lower = word.toLowerCase();
  if (!lower) return false;
  if (lower === "byfuse" && entry.id === "conversation:mcp.execute") return true;
  if (entry.id.toLowerCase() === lower) return true;
  if (entry.external?.tool.toLowerCase() === lower) return true;
  return (
    entry.group === "conversation" &&
    entry.action.includes(".") &&
    entry.action.toLowerCase() === lower
  );
}

function selection(entries: readonly ManagedTool[], input: ToolSearchInput) {
  const query = textInput(input.query, 200, "query");
  const family = textInput(input.family, 80, "family");
  const group = textInput(input.group, 30, "group");
  if (group && !["conversation", "social", "runtime-logs", "external"].includes(group))
    throw new Error("Unsupported tool group. Omit group to search all groups.");
  const scoped = entries.filter(
    (entry) => (!group || entry.group === group) && (!family || entry.family === family),
  );
  const preferenceOf = (entry: ManagedTool) =>
    entry.family === "desktop" ? 3 : entry.family === "browser" ? 2 : entry.external ? 1 : 0;
  if (!query) {
    const tools = [...scoped].sort(
      (a, b) =>
        preferenceOf(a) - preferenceOf(b) ||
        (family ? actionPriority(a) - actionPriority(b) : 0) ||
        a.id.localeCompare(b.id, "en"),
    );
    return { tools, query, family, group };
  }
  const queryWords = query.split(/[\s,]+/).filter(Boolean);
  const queryTokens = tokenizeSearchText(query);
  const webSearch =
    /^(?:(?:web|internet)[\s_-]*(?:search|arama)|search (?:the )?(?:web|internet))$/i.test(query);
  const queryHasDesktopIntent = queryTokens.some((token) => DESKTOP_INTENT_TOKENS.has(token));
  const tools = scoped
    .map((entry) => {
      const keys = [entry.id, entry.name, entry.action];
      if (entry.external) keys.push(entry.external.tool);
      const { exact: fullExact, score: rawScore } = scoreSearchDocument(
        webSearch ? "web search" : query,
        {
          exactKeys: keys,
          identity: [...keys, entry.family].join(" "),
          aliases: ACTION_ALIASES[entry.id],
          parameters: extractSchemaPropertyNames(entry.inputSchema),
          prose: `${entry.summary} ${entry.description}`,
        },
      );
      const exact =
        fullExact ||
        (queryWords.length <= 4 && queryWords.some((word) => exactLookupMatch(entry, word)));
      const score =
        rawScore > 0 && entry.family === "desktop" && !queryHasDesktopIntent
          ? Math.max(1, rawScore - 2)
          : rawScore;
      return {
        entry,
        score,
        exact,
        preference: preferenceOf(entry),
        priority: actionPriority(entry),
      };
    })
    .filter(({ entry, score, exact }) => {
      if (exact) return true;
      if (
        webSearch &&
        !/\b(?:(?:web|internet)[\s.-]*search|search(?:es|ing)? (?:the )?(?:web|internet))\b/i.test(
          [entry.name, entry.action, entry.description, ACTION_ALIASES[entry.id]]
            .join(" ")
            .replace(/([a-z])([A-Z])/g, "$1 $2")
            .replaceAll("_", " "),
        )
      )
        return false;
      return score > 0;
    })
    .sort(
      (a, b) =>
        Number(b.exact) - Number(a.exact) ||
        b.score - a.score ||
        a.preference - b.preference ||
        a.priority - b.priority ||
        a.entry.id.localeCompare(b.entry.id, "en"),
    )
    .map(({ entry }) => entry);
  return { tools, query, family, group };
}
function compact(entry: ManagedTool) {
  return {
    id: entry.id,
    name: entry.name,
    group: entry.group,
    family: entry.family,
    action: entry.action,
    summary: actionSummary(entry),
    effects: entry.effects,
    authorizationScope: entry.authorization.legacyScope,
    capability: entry.capability.state,
    supported: entry.supported,
  };
}
export function searchManagedTools(entries: readonly ManagedTool[], input: ToolSearchInput = {}) {
  const rev = revision(entries);
  const { tools, query, family, group } = selection(entries, input);
  const key = fingerprint([rev, "search", query, family, group]);
  const offset = cursorOffset(input.cursor, key);
  if (offset > tools.length) throw new Error("Tool cursor is out of range.");
  const limit = Math.min(
    integer(input.limit, 12, 1, Number.MAX_SAFE_INTEGER),
    family === "browser" && !query ? BROWSER_FAMILY_LIMIT : MAX_SEARCH_LIMIT,
  );
  const overview = !query && !family && !group && input.limit === undefined && !input.cursor;
  if (overview || !tools.length) {
    return {
      revision: rev,
      total: tools.length,
      families: toolDirectory(group ? entries.filter((entry) => entry.group === group) : entries),
      tools: [],
      nextCursor: null,
    };
  }
  return {
    revision: rev,
    total: tools.length,
    tools: tools.slice(offset, offset + limit).map(compact),
    nextCursor: nextCursor(key, offset + limit, tools.length),
  };
}

/** Schemas a keyword search or catalog browse inlines; larger contracts get a signature. */
const BROAD_INLINE_SCHEMA_MAX = 1_500;
const BROAD_INLINE_BUDGET = 4_000;
const EXTERNAL_INLINE_BUDGET = 1_600;

/** True when a query word is this tool's exact ID, name or action (a lookup, not a keyword search). */
function namedByQuery(entry: ManagedTool, query: string | undefined) {
  if (!query) return false;
  const keys = [entry.id, entry.name, entry.action].map((key) => key.toLowerCase());
  return query
    .toLowerCase()
    .split(/[\s,]+/)
    .some((word) => word && keys.includes(word));
}

export type ToolDiscoveryOptions = {
  /** Explicit describe of a connection still returns its indexed contracts. */
  connectionIndex?: boolean;
  /** Include concise managed work-integration list input/row hints on managed read tools (`mcp.execute` / `mcp.tools.call`). */
  includeManagedListTypes?: boolean;
  /** Include direct ByFuse <server>/<tool> read references on read-only external tools. Defaults to includeManagedListTypes. */
  byfuseAllowed?: boolean;
};

function byfuseReadOf(entry: ManagedTool, allowByfuse: boolean) {
  return allowByfuse && entry.external && entry.authorization.legacyScope === "read"
    ? { byfuseRead: `${entry.external.server}/${entry.external.tool}` }
    : {};
}

/**
 * Exact lookups can carry complete schemas. Plan tools (`mcp.execute`,
 * `mcp.workflow`, `mcp.templates`) default to compact TS signatures across all search modes
 * so discovery stays bounded while explicit `describe` retains the full JSON contract.
 */
export function searchHubTools(
  entries: readonly ManagedTool[],
  input: ToolSearchInput = {},
  options: ToolDiscoveryOptions = {},
) {
  const includeManagedListTypes =
    options.includeManagedListTypes ??
    entries.some((entry) => entry.id === "conversation:mcp.execute");
  const includeByfuseReads = options.byfuseAllowed ?? includeManagedListTypes;
  // Keep incidental matches out of the first response to a direct or multi-exact lookup.
  // Some clients always request 25 results, even for a single named plan.
  // Keep broader matches accessible via the cursor and validate explicit limits below.
  const query = typeof input.query === "string" ? input.query.trim() : "";
  const queryWords = query ? query.split(/[\s,]+/).filter(Boolean) : [];
  const exactMatchesForWord = (word: string) =>
    entries.filter(
      (entry) =>
        (!input.group || entry.group === input.group) &&
        (exactLookupMatch(entry, word) || namedByQuery(entry, word)),
    );
  const allowFocusedWithLimit =
    input.limit === undefined ||
    (queryWords.length >= 1 &&
      queryWords.length <= 4 &&
      queryWords.every(
        (word) => word.includes(":") || word.includes(".") || /^byfuse$/i.test(word),
      ));
  const exactGroups =
    !input.cursor &&
    !input.family &&
    allowFocusedWithLimit &&
    queryWords.length >= 1 &&
    queryWords.length <= 4
      ? queryWords.map(exactMatchesForWord)
      : undefined;
  const direct = exactGroups?.length === 1 && exactGroups[0].length === 1;
  const multiExactIds =
    exactGroups && exactGroups.length > 1 && exactGroups.every((group) => group.length > 0)
      ? new Set(exactGroups.flatMap((group) => group.map((entry) => entry.id)))
      : undefined;
  const focusedLimit = direct
    ? 1
    : multiExactIds && multiExactIds.size <= 4
      ? multiExactIds.size
      : undefined;
  const defaultLimit = input.family
    ? input.family === "browser"
      ? BROWSER_FAMILY_LIMIT
      : MAX_SEARCH_LIMIT
    : input.group === "external" && query
      ? 4
      : 8;
  const requestedLimit = integer(input.limit, defaultLimit, 1, Number.MAX_SAFE_INTEGER);
  const browse =
    !query && !input.family && !input.group && input.limit === undefined && !input.cursor;
  const page = searchManagedTools(
    entries,
    browse
      ? input
      : {
          ...input,
          limit: Math.min(focusedLimit ?? requestedLimit, requestedLimit),
        },
  );
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const managedHintsTargetId = includeManagedListTypes
    ? (page.tools.find((tool) => tool.id === "conversation:mcp.execute")?.id ??
      page.tools.find((tool) => tool.id === "conversation:mcp.tools.call")?.id ??
      page.tools.find((tool) => tool.id === "conversation:mcp.list")?.id)
    : undefined;
  const attachPageManagedHints =
    includeManagedListTypes &&
    !managedHintsTargetId &&
    !focusedLimit &&
    !input.cursor &&
    (!input.group || input.group === "conversation") &&
    query.length > 0 &&
    tokenizeSearchText(query).some((token) => MANAGED_WORK_PROVIDER_TOKENS.has(token));
  let remaining = 9_000;
  let broadRemaining = input.group === "external" ? EXTERNAL_INLINE_BUDGET : BROAD_INLINE_BUDGET;
  let firstFull = true;
  // Keep group filters intact. Exact action names can still recover a misplaced
  // query through describe, using only this caller's authorized catalog.
  const requested = !page.total && input.query ? input.query.split(/[\s,]+/) : [];
  const ids = requested.length
    ? entries
        .filter(
          (entry) =>
            requested.includes(entry.id) ||
            (entry.group === "conversation" && requested.includes(entry.action)),
        )
        .slice(0, 4)
        .map((entry) => entry.id)
    : [];
  return {
    ...page,
    ...(attachPageManagedHints ? { managedListTypes: managedListTypeHints() } : {}),
    ...(ids.length
      ? { describeWith: HUB_DESCRIBE, describeInput: { ids, format: "typescript" as const } }
      : {}),
    tools: page.tools.map((tool) => {
      const entry = byId.get(tool.id)!;
      const byfuseRead = byfuseReadOf(entry, includeByfuseReads);
      const isNamed = namedByQuery(entry, input.query);
      // Keep the top keyword hit callable. Other candidates can be opened by ID.
      const alternative = query && !focusedLimit && !isNamed && tool !== page.tools[0];
      if (
        (input.family && !query && !options.connectionIndex) ||
        (alternative && entry.family !== "mcp" && !entry.external)
      ) {
        return {
          id: tool.id,
          action: tool.action,
          summary: tool.summary,
          effects: tool.effects,
          ...byfuseRead,
        };
      }
      const size = JSON.stringify(entry.inputSchema).length;
      const showManagedDetails =
        entry.group === "conversation" &&
        entry.family === "mcp" &&
        (FULL_SUMMARY_MCP_ACTIONS.has(entry.action) || direct);
      const summary =
        showManagedDetails || (isNamed && !entry.external) ? fullSummary(entry) : tool.summary;
      const baseTool = summary === tool.summary ? tool : { ...tool, summary };
      const managedHints =
        managedHintsTargetId === tool.id ? { managedListTypes: managedListTypeHints() } : {};
      // Plans embed the source schema, sometimes several times. Default all search modes
      // to a compact TS signature so discovery stays small without repeating describe.
      if (
        size > BROAD_INLINE_BUDGET &&
        entry.group === "conversation" &&
        PLAN_ACTIONS.has(entry.action)
      ) {
        const focused =
          direct || entry.action === "mcp.execute" || isNamed || tool.id === page.tools[0]?.id;
        return {
          ...baseTool,
          signature: formatToolSignature(entry.action, compactSchemaForSearch(entry.inputSchema), {
            maxChars: focused ? 3_000 : 400,
            maxDepth: focused ? 10 : 5,
          }),
          describe: tool.id,
          ...managedHints,
          ...byfuseRead,
        };
      }
      if (!input.family && !isNamed) {
        if (size <= BROAD_INLINE_SCHEMA_MAX && size <= broadRemaining) {
          broadRemaining -= size;
          return { ...baseTool, inputSchema: entry.inputSchema, ...managedHints, ...byfuseRead };
        }
        // The top result gets room for its whole input type, so it is callable without describe.
        return {
          ...baseTool,
          signature: formatToolSignature(entry.action, entry.inputSchema, {
            maxChars: tool.id === page.tools[0]?.id ? 1_500 : 400,
          }),
          describe: tool.id,
          ...managedHints,
          ...byfuseRead,
        };
      }
      const budget = firstFull ? Math.max(remaining, 10_000) : remaining;
      firstFull = false;
      if (size > budget) {
        return {
          ...baseTool,
          signature: formatToolSignature(entry.action, entry.inputSchema, { maxChars: 400 }),
          describe: tool.id,
          ...managedHints,
          ...byfuseRead,
        };
      }
      remaining = Math.max(0, remaining - size);
      return { ...baseTool, inputSchema: entry.inputSchema, ...managedHints, ...byfuseRead };
    }),
  };
}

export function isPassiveManagedTool(tool: ManagedTool): boolean {
  return (
    tool.authorization.legacyScope === "read" &&
    tool.effects.includes("read") &&
    tool.effects.every((effect) => effect === "read" || effect === "presentation")
  );
}

export function pageHubConnections<
  T extends { id: string; name: string; indexed: boolean; error?: string },
>(
  connections: readonly T[],
  cursor: string | undefined,
  query?: string,
  indexHint: { indexWith: string; indexInput: string } = {
    indexWith: HUB_DESCRIBE,
    indexInput: "Pass one connection ID in ids.",
  },
) {
  const search = textInput(query, 200, "query");
  const entries = connections
    .filter((entry) => !entry.indexed && !entry.error)
    .sort((a, b) => rankConnectionName(b.name, search) - rankConnectionName(a.name, search));
  const key = fingerprint(["connections", search, entries.map((entry) => entry.id)]);
  const offset = cursorOffset(cursor, key);
  if (offset > entries.length) throw new Error("Connection cursor is out of range.");
  const end = offset + 10;
  return {
    unindexedConnections: entries.slice(offset, end),
    nextConnectionsCursor: nextCursor(key, end, entries.length),
    ...(entries.length ? indexHint : {}),
    connectionErrors: connections
      .filter((entry) => entry.error)
      .map(({ id, name, error }) => ({ id, name, error })),
  };
}

function resolveIds(entries: readonly ManagedTool[], ids: unknown, maximum: number) {
  if (
    !Array.isArray(ids) ||
    !ids.length ||
    ids.length > maximum ||
    ids.some((id) => typeof id !== "string" || !id || id.length > 1024)
  )
    throw new Error(`Select 1 to ${maximum} tool IDs or exact names.`);
  return [...new Set(ids as string[])].map((id) => {
    const matches = entries.filter((entry) => entry.id === id || entry.name === id);
    if (matches.length > 1) throw new Error(`Ambiguous tool name: ${id}. Use its group:action ID.`);
    return (
      matches[0] ?? { id, supported: false, capability: { state: "unsupported", evidence: null } }
    );
  });
}
export type ToolDescribeFormat = "json" | "typescript";
export type ToolDescribeInput = {
  ids: string[];
  cursor?: string;
  maxChars?: number;
  format?: ToolDescribeFormat;
};

function sanitizeHeaderText(text: string): string {
  return text
    .replace(/[\p{Cc}\p{Cf}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * A server documents its own argument grammar only in this text. Cut short, the model guesses
 * arguments and each wrong guess costs a whole turn, so it is shown with its line breaks.
 */
const MAX_EXTERNAL_DESCRIPTION = 4_000;
function externalDescription(description: string) {
  const text = truncateGraphemes(description, MAX_EXTERNAL_DESCRIPTION);
  return text.split(/\r\n|[\n\r\u2028\u2029]/).flatMap((line) => {
    const clean = sanitizeHeaderText(line);
    return clean ? [`// ${clean}`] : [];
  });
}

function formatManagedToolAsTypeScript(
  tool:
    | ManagedTool
    | { id: string; supported: false; capability: { state: "unsupported"; evidence: null } },
  emitManagedListTypes = false,
  includeByfuseReads = false,
): string {
  const safeId = sanitizeHeaderText(tool.id);
  if (!tool.supported || !("inputSchema" in tool)) return `// id: ${safeId} | unsupported`;
  const retryText = tool.retry.identityFields.length
    ? `${tool.retry.mode} (${tool.retry.identityFields.join(", ")})`
    : tool.retry.mode;
  const byfuseRef =
    includeByfuseReads &&
    "external" in tool &&
    tool.external &&
    tool.authorization.legacyScope === "read"
      ? ` | byfuse: ${sanitizeHeaderText(`${tool.external.server}/${tool.external.tool}`)}`
      : "";
  const lines = [
    `// id: ${safeId} | scope: ${tool.authorization.legacyScope} | approval: ${tool.authorization.requirement} | retry: ${retryText}${byfuseRef}`,
  ];
  if ("external" in tool && tool.external) lines.push(...externalDescription(tool.description));
  else {
    const summary = sanitizeHeaderText(fullSummary(tool, 700));
    if (summary) lines.push(`// ${summary}`);
  }
  if (tool.effects.length) lines.push(`// effects: ${tool.effects.join(", ")}`);
  if (tool.preconditions.length) lines.push(`// preconditions: ${tool.preconditions.join(", ")}`);
  if (tool.readback.length) lines.push(`// readback: ${tool.readback.join(", ")}`);
  if (tool.cancellation.length) lines.push(`// cancel: ${tool.cancellation.join(", ")}`);
  const isPlan = tool.group === "conversation" && PLAN_ACTIONS.has(tool.action);
  const isLargePlan = isPlan && JSON.stringify(tool.inputSchema).length > BROAD_INLINE_BUDGET;
  const signature = formatToolSignature(tool.action, tool.inputSchema, {
    includeDescriptions: !isLargePlan,
    maxChars: 10_000,
    ...(isPlan ? { maxDepth: 10 } : {}),
  });
  const returnType =
    "outputSchema" in tool && tool.outputSchema && Object.keys(tool.outputSchema).length > 0
      ? formatSchemaAsTypeScript(tool.outputSchema, {
          includeDescriptions: false,
          maxChars: 4_000,
          maxDepth: 5,
        })
      : "unknown";
  lines.push(`declare function ${signature}: Promise<${returnType}>;`);
  if (returnType === "unknown" && "observedOutput" in tool && tool.observedOutput)
    lines.push(
      `// fields seen in earlier replies: ${formatSchemaAsTypeScript(tool.observedOutput, { maxChars: 2_000 })}`,
    );
  if (emitManagedListTypes) {
    const hints = managedListTypeHints();
    lines.push(
      `// managed byfuse: ${hints.byfuseReads.join("|")} (path: "${hints.path}"):`,
      `// type ManagedListInput = ${hints.input};`,
      `// type ManagedListRow = ${hints.row};`,
    );
  }
  return lines.join("\n");
}

/** Text chunks preserve complete schemas; concatenate content until nextCursor is null, then parse (for JSON). */
export function describeManagedTools(
  entries: readonly ManagedTool[],
  input: ToolDescribeInput,
  options: ToolDiscoveryOptions = {},
) {
  const format = input.format ?? "json";
  if (format !== "json" && format !== "typescript")
    throw new Error('Invalid format. Expected "json" or "typescript".');
  const includeManagedListTypes =
    options.includeManagedListTypes ??
    entries.some((entry) => entry.id === "conversation:mcp.execute");
  const includeByfuseReads = options.byfuseAllowed ?? includeManagedListTypes;
  const rev = revision(entries);
  const tools = resolveIds(entries, input.ids, 4);
  const managedHintsTargetId = includeManagedListTypes
    ? (tools.find((tool) => tool.id === "conversation:mcp.execute")?.id ??
      tools.find((tool) => tool.id === "conversation:mcp.tools.call")?.id ??
      tools.find((tool) => tool.id === "conversation:mcp.list")?.id)
    : undefined;
  const document =
    format === "typescript"
      ? tools
          .map((tool) =>
            formatManagedToolAsTypeScript(
              tool,
              managedHintsTargetId === tool.id,
              includeByfuseReads,
            ),
          )
          .join("\n\n")
      : stableJson({ tools });
  // A session's model selection can change between pages of the same description.
  const identities = tools.map((entry) =>
    entry.id === "conversation:agents.delegate" && "inputSchema" in entry
      ? [entry.id, entry.inputSchema.required]
      : entry.id,
  );
  const key = fingerprint(
    format === "typescript"
      ? [rev, "describe", format, includeManagedListTypes, includeByfuseReads, identities]
      : [rev, "describe", format, identities],
  );
  const offset = cursorOffset(input.cursor, key);
  if (offset > document.length) throw new Error("Tool cursor is out of range.");
  // Default to the cap: a partial JSON page is unusable until every chunk is appended.
  const maxChars = Math.min(integer(input.maxChars, 12000, 256, Number.MAX_SAFE_INTEGER), 12000);
  // Never split a UTF-16 surrogate pair between chunks.
  let end = Math.min(offset + maxChars, document.length);
  if (end < document.length && /[\uD800-\uDBFF]/.test(document[end - 1])) end--;
  return {
    revision: rev,
    encoding: format,
    content: document.slice(offset, end),
    offset,
    totalChars: document.length,
    nextCursor: nextCursor(key, end, document.length),
  };
}
export type ToolStatusInput = ToolSearchInput & { ids?: string[] };
export function managedToolStatus(entries: readonly ManagedTool[], input: ToolStatusInput = {}) {
  const rev = revision(entries);
  const filtered = selection(entries, input);
  const tools =
    input.ids === undefined ? filtered.tools : resolveIds(filtered.tools, input.ids, 20);
  const key = fingerprint([
    rev,
    "status",
    filtered.query,
    filtered.family,
    filtered.group,
    tools.map((entry) => entry.id),
  ]);
  const offset = cursorOffset(input.cursor, key);
  if (offset > tools.length) throw new Error("Tool cursor is out of range.");
  const limit = Math.min(integer(input.limit, 12, 1, Number.MAX_SAFE_INTEGER), MAX_SEARCH_LIMIT);
  return {
    revision: rev,
    total: tools.length,
    tools: tools.slice(offset, offset + limit).map((entry) => ({
      id: entry.id,
      supported: entry.supported,
      capability: entry.capability,
      authority:
        "Existing host authorization is checked on execution; discovery grants no authority.",
    })),
    nextCursor: nextCursor(key, offset + limit, tools.length),
  };
}
