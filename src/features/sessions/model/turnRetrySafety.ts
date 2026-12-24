import {
  isEditTool,
  isExecuteTool,
  isReadTool,
  isSearchTool,
} from "../../../integrations/harness/core/preview";
import { asRecord } from "../../../shared/lib/records";
import { isBycodaHubCall } from "../../../shared/model/bycodaConversationLabels";
import { bycodaToolCall, delegationToolKind } from "./bycodaToolCall";
import { mcpExecuteCall } from "./mcpExecuteCall";
import { isWebSearchBlock } from "./searchSources";
import type { Block } from "./session";
import { sessionWriteCall } from "./sessionWriteCall";
import {
  isAdvisorBlock,
  isSubagentBlock,
  isToolBlock,
  mcpToolDisplay,
  toolCallLabel,
} from "./transcriptActivity";

/**
 * Conversation Hub actions guaranteed to only read on the Host.
 * Every other Hub or external MCP action fails closed and blocks turn retry.
 */
const READ_ONLY_CONVERSATION_ACTIONS: ReadonlySet<string> = new Set([
  "mcp.execute",
  "mcp.types",
  "mcp.list",
  "mcp.servers.list",
  "mcp.servers.describe",
  "tools.list",
  "tools.search",
  "tools.describe",
  "tools.status",
  "tools.selfCheck",
  "models.list",
  "folders.list",
  "sessions.list",
  "sessions.projects.list",
  "sessions.read",
  "sessions.wait",
  "notes.list",
  "notes.read",
  "files.read",
  "files.list",
  "files.search",
  "files.searchContent",
  "files.roots",
  "agents.options",
  "agents.list",
  "agents.wait",
  "pullRequests.list",
  "pullRequests.read",
  "pullRequests.linked",
  "pullRequests.watches",
  "pullRequests.assistantWatches",
  "pullRequests.checks.logs",
  "pullRequests.guide.read",
  "skills.search",
  "skills.read",
  "inbox.list",
  "inbox.details",
  "inbox.thread",
  "inbox.result",
  "inbox.reviewContext",
  "inbox.providers.status",
  "inbox.providers.connections",
  "inbox.providers.list",
  "inbox.jira.boards",
  "inbox.jira.board",
  "inbox.jira.transitions",
  "tasks.notes.read",
  "crews.list",
  "crews.active.list",
  "crews.get",
  "crews.schema",
  "crews.inspect",
  "automations.list",
  "automations.get",
  "automations.runs",
  "machines.list",
  "devices.status",
  "devices.preflight",
  "devices.preview.status",
  "devices.list",
  "devices.capture",
  "devices.control.status",
  "devices.inspect",
  "devices.recording.status",
  "terminals.list",
  "terminals.read",
  "logs.sources",
  "logs.read",
  "logs.wait",
  "logs.monitors.list",
  "secrets.list",
  "ui.workspace.list",
  "ui.workspace.status",
  "ui.tools.status",
  "devServers.logs",
  "remote.grants.list",
  "remote.result",
]);

const READ_ONLY_HUB_TOOL_SUFFIXES: ReadonlySet<string> = new Set(
  [...READ_ONLY_CONVERSATION_ACTIONS].map((action) => action.replace(/\./g, "_").toLowerCase()),
);

const HUB_CONVERSATION_TOOL =
  /^(?:(?:mcp__)?bycoda[-_]conversation(?:__|:))conversation_([a-z0-9_]+)(?::[\s\S]*)?$/i;

const TOOL_LOADER_NAME =
  /^(?:tool[_-]?search|load tools|search tools|conversation_tools_(?:search|describe))(?::|\b)/i;

const TOOL_ARGS_PREFIX = /^[\w.:@/-]+:\s*([{[][\s\S]*)$/;

function parseHubCallArgs(block: Block): Record<string, unknown> | undefined {
  for (const raw of [block.tool?.preview?.inspection?.text, block.tool?.title, block.text]) {
    if (!raw) continue;
    const trimmed = raw.trim();
    const jsonText = trimmed.startsWith("{") ? trimmed : TOOL_ARGS_PREFIX.exec(trimmed)?.[1];
    if (!jsonText) continue;
    try {
      const parsed = asRecord(JSON.parse(jsonText));
      if (parsed) return parsed;
    } catch {
      continue;
    }
  }
  return undefined;
}

function conversationHubActionSuffix(block: Block): string | undefined {
  for (const raw of [block.tool?.preview?.title, block.tool?.title, block.tool?.kind, block.text]) {
    const match = raw?.trim().match(HUB_CONVERSATION_TOOL);
    if (match?.[1]) return match[1].toLowerCase();
  }
  return undefined;
}

function isMcpOrExternalTool(block: Block, label: string): boolean {
  if (mcpToolDisplay(label)) return true;
  return [block.tool?.preview?.title, block.tool?.title, block.tool?.kind, block.text].some(
    (raw) => {
      const value = raw?.trim();
      if (!value) return false;
      const head = value.split(/:\s*[{[]/, 1)[0]?.trim() ?? value;
      return (
        isBycodaHubCall(head) ||
        /^mcp__/i.test(head) ||
        /^MCP Tool\b/i.test(head) ||
        /^external:/i.test(head) ||
        /^[\w.-]+:[\w./-]+$/.test(head)
      );
    },
  );
}

/**
 * True only when a tool/approval block is provably read-only or never executed (denied).
 * Any write, shell execution, subagent, or unclassified MCP tool returns false so turn
 * retry never replays side effects.
 */
export function isReadOnlyToolBlock(block: Block): boolean {
  if (!isToolBlock(block)) return true;
  // A denied approval never ran, so it left no side effects to replay.
  if (block.approval?.decided === "deny") return true;

  const tool = block.tool;
  const preview = tool?.preview;
  const kind = tool?.kind;
  const title = block.text || tool?.title;

  if (tool?.fileChanges?.length) return false;
  if (preview?.kind === "write" || isEditTool(kind, title, preview)) return false;
  if (sessionWriteCall(block)) return false;
  if (isSubagentBlock(block)) return false;
  const delegated = delegationToolKind(block);
  if (delegated === "delegate" || delegated === "reply") return false;

  // `mcp.execute` enforces read-only tools on the Host.
  const plan = mcpExecuteCall(block, true);
  if (plan) return !plan.workflow && !plan.template;

  const appCall = bycodaToolCall(block);
  if (appCall) {
    return appCall.action === "--help" || READ_ONLY_CONVERSATION_ACTIONS.has(appCall.action);
  }

  const hubSuffix = conversationHubActionSuffix(block);
  if (hubSuffix) {
    if (hubSuffix === "tools_call") {
      const args = parseHubCallArgs(block);
      const id = typeof args?.id === "string" ? args.id : "";
      if (id.startsWith("conversation:")) {
        return READ_ONLY_CONVERSATION_ACTIONS.has(id.slice("conversation:".length));
      }
      // `external:*` with `transform` is routed to read-only `mcp.execute` on the Host.
      if (
        id.startsWith("external:") &&
        typeof args?.transform === "string" &&
        args.transform.trim()
      ) {
        return true;
      }
      return false;
    }
    return READ_ONLY_HUB_TOOL_SUFFIXES.has(hubSuffix);
  }

  if (preview?.kind === "shell" || isExecuteTool(kind, title)) return false;
  if (isAdvisorBlock(block) || isWebSearchBlock(block)) return true;

  const label = toolCallLabel(block);
  if (
    [title, tool?.title, preview?.title, label].some(
      (value) => !!value && TOOL_LOADER_NAME.test(value.trim()),
    )
  ) {
    return true;
  }

  // Unclassified MCP or Hub calls (including `mcp.tools.call` and external tools) fail closed.
  if (isMcpOrExternalTool(block, label)) return false;

  return (
    preview?.kind === "read" ||
    preview?.kind === "search" ||
    isReadTool(kind, title, preview) ||
    isSearchTool(kind, title, preview)
  );
}

/**
 * True when any tool call in a failed turn's output may have produced side effects,
 * making automatic prompt retry unsafe.
 */
export function turnHasUnsafeReplayTools(blocks: readonly Block[]): boolean {
  return blocks.some((block) => isToolBlock(block) && !isReadOnlyToolBlock(block));
}
