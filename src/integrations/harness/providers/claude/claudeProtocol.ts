import { truncateGraphemes } from "../../../../shared/lib/text/truncate";
import { asRecord } from "../../../../shared/lib/records";
import { CLAUDE_WORKSPACE_GLOB } from "../../../../shared/model/sessionApprovalGrant";
import { EXIT_STDERR_LINES, pushExitStderrTail } from "../../core/exitDiagnostics";
import { retryAtFromDelay } from "../../core/retryAt";
import type {
  Attachment,
  RuntimeMode,
  TaskListItem,
  TurnMetrics,
} from "../../../../features/sessions/model/session";
import type { TurnUsage } from "../../../../features/sessions/model/sessionUsage";
import { sessionErrorPresentation } from "../../../../shared/model/sessionErrorPresentation";
import {
  attachmentPathText,
  promptText,
} from "../../../../features/sessions/model/attachmentPrompt";
import { parseResetTimestamp } from "../../../../features/providers/model/rateLimits";
import {
  isTaskListToolName,
  normalizeTaskListStatus,
  taskListFromToolInput,
} from "../../../../features/sessions/model/taskList";
import {
  questionPromptTitle,
  questionsFromUnknown,
  selectedAnswerLabels,
  type UserQuestionReply,
} from "../../../../features/sessions/model/userQuestion";
import { isAgentToolName, createPreviewFromTool, titleFromToolInput } from "../../core/preview";
import { claudeOwnerBlock } from "../../core/ownerText";
import type { ReportedCommand } from "../../core/reportedCommands";
import { streamTextDelta } from "../../core/streamText";
import { CLAUDE_READ_TOOLS, claudeDisallowedTools } from "./claudeToolLimits";
import type { ClaudeSpawnInput } from "./claudeSpawnInput";
import { normalizeSearchSources, type SearchSource } from "../../../../shared/model/searchSources";
import type { ApprovalDecision, HarnessEvent } from "../../core/types";

/** Claude Code versions that first ship Opus 5.5 / Opus 5 / Sonnet 5 / Fable 5 / Opus 4.8 / 4.7. */
// Use Claude Code's documented minimum when no account catalog is available.
export const MINIMUM_CLAUDE_FABLE_5_2_VERSION = "2.1.321";
export const MINIMUM_CLAUDE_FABLE_5_1_VERSION = "2.1.255";
export const MINIMUM_CLAUDE_OPUS_5_5_VERSION = "2.1.280";
export const MINIMUM_CLAUDE_OPUS_5_VERSION = "2.1.219";
export const MINIMUM_CLAUDE_SONNET_5_VERSION = "2.1.197";
export const MINIMUM_CLAUDE_FABLE_5_VERSION = "2.1.169";
export const MINIMUM_CLAUDE_OPUS_4_8_VERSION = "2.1.154";
export const MINIMUM_CLAUDE_OPUS_4_7_VERSION = "2.1.111";

export const CLAUDE_SETTING_SOURCES = "user,project,local";

export const SUPPORTED_CLAUDE_IMAGE_MIME_TYPES = new Set([
  "image/gif",
  "image/jpeg",
  "image/png",
  "image/webp",
]);

export type ClaudePermissionMode =
  | "default"
  | "plan"
  | "acceptEdits"
  | "auto"
  | "bypassPermissions";

export type ClaudeControlRequest = {
  requestId: string;
  subtype: string;
  toolName?: string;
  input?: Record<string, unknown>;
  toolUseId?: string;
  restrictedApproval?: true;
};

export type ClaudeMappedLine = {
  events: HarnessEvent[];
  sessionId?: string;
  control?: ClaudeControlRequest;
  cancelRequestId?: string;
  turnCompleted?: {
    status: "completed" | "failed" | "interrupted" | "cancelled";
    error?: string;
  };
};

export type ClaudeHookCommand = {
  type: "command";
  command: string;
};

export type ClaudeHookMatcherEntry = {
  matcher?: string;
  hooks: ClaudeHookCommand[];
};

export type ClaudeCliHooks = Record<string, ClaudeHookMatcherEntry[]>;

export type ClaudeCliSettings = {
  skillOverrides?: Record<string, "off">;
  enabledPlugins?: Record<string, boolean>;
  env?: Record<string, string>;
  alwaysThinkingEnabled?: boolean;
  fastMode?: boolean;
  ultracode?: boolean;
  disableAllHooks?: boolean;
  autoCompactEnabled?: boolean;
  /** Tokens, 100000–1000000; Claude Code caps it at the model's window. */
  autoCompactWindow?: number;
  hooks?: ClaudeCliHooks;
  claudeMdExcludes?: string[];
};

export function stringField(
  rec: Record<string, unknown> | null | undefined,
  key: string,
): string | undefined {
  if (!rec) return undefined;
  const value = rec[key];
  return typeof value === "string" && value.trim() ? value : undefined;
}

export function parseClaudeVersion(output: string): string | null {
  const match = output.match(/\d+\.\d+\.\d+/);
  return match?.[0] ?? null;
}

export function compareSemver(left: string, right: string): number {
  const a = left.split(".").map((part) => Number.parseInt(part, 10) || 0);
  const b = right.split(".").map((part) => Number.parseInt(part, 10) || 0);
  for (let i = 0; i < 3; i += 1) {
    const delta = (a[i] ?? 0) - (b[i] ?? 0);
    if (delta !== 0) return delta;
  }
  return 0;
}

/**
 * Supervised maps onto a flag like every other mode. Sending nothing left the
 * CLI free to fall back to `permissions.defaultMode` from the user's settings,
 * so a session the picker called Supervised could silently run as `auto`.
 * `default` is the value that asks; `manual` is its alias but needs CLI 2.1.200.
 */
export function runtimeModeToPermission(mode: RuntimeMode): ClaudePermissionMode {
  switch (mode) {
    case "auto-accept-edits":
      return "acceptEdits";
    case "auto":
      return "auto";
    case "full-access":
      return "bypassPermissions";
    default:
      return "default";
  }
}

/** Older model ids that reject `xhigh` and want `max` instead. */
const LEGACY_XHIGH_AS_MAX = new Set([
  "claude-opus-4-6",
  "claude-sonnet-4-6",
  "claude-opus-4-5",
  "claude-haiku-4-5",
  "claude-opus-4-1",
  "claude-opus-4-0",
  "claude-sonnet-4-0",
  "claude-sonnet-4-5",
]);

/**
 * Normalize a resolved Claude effort for `--effort`.
 * `ultracode` pairs with `xhigh`; `ultrathink` is a prompt prefix, not a CLI effort.
 */
export function normalizeClaudeCliEffort(
  effort: string | null | undefined,
  model: string | null | undefined,
): string | undefined {
  if (!effort || effort === "ultrathink") return undefined;
  if (effort === "ultracode") return "xhigh";
  if (effort === "xhigh" && model && LEGACY_XHIGH_AS_MAX.has(model)) {
    return "max";
  }
  if (effort === "max" && model === "claude-sonnet-4-6") return "high";
  return effort;
}

export function isClaudeUltracodeEffort(effort: string | null | undefined): boolean {
  return effort === "ultracode";
}

export function applyClaudePromptEffortPrefix(
  text: string,
  effort: string | null | undefined,
): string {
  if (effort !== "ultrathink") return text;
  // Claude Code only runs a slash command that is the very start of the message.
  if (/^\s*\/[^\s/\\]+(?=\s|$)/.test(text)) return text;
  if (!text) return "Ultrathink:";
  return `Ultrathink:\n${text}`;
}

export function resolveClaudeApiModelId(model: string, context?: string | null): string {
  if (context === "1m") return `${model}[1m]`;
  return model;
}

export function parseJsonLine(line: string): Record<string, unknown> | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith("{")) return null;
  try {
    return asRecord(JSON.parse(trimmed));
  } catch {
    return null;
  }
}

export function buildClaudeUserMessage(input: {
  text: string;
  /** See `SendTurnInput.skillText`. */
  skillText?: string;
  attachments?: Attachment[];
  effort?: string | null;
  /**
   * Claude Code's queue priority for a message written into a running query. `"next"` queues it
   * behind the running tool call; `"now"` would cancel the tool calls in flight.
   */
  priority?: "now" | "next" | "later";
}): Record<string, unknown> {
  const text = applyClaudePromptEffortPrefix(
    promptText(input.text, input.attachments ?? []),
    input.effort,
  );
  const content: Array<Record<string, unknown>> = [];
  if (text) content.push({ type: "text", text });
  for (const attachment of input.attachments ?? []) {
    content.push(
      imageContentBlock(attachment) ?? {
        type: "text",
        text: attachmentPathText(attachment),
      },
    );
  }
  if (input.skillText !== undefined) {
    const texts = content.flatMap((block) => (typeof block.text === "string" ? [block.text] : []));
    const own = claudeOwnerBlock(texts.join("\n"), input.skillText);
    if (own) content.push({ type: "text", text: applyClaudePromptEffortPrefix(own, input.effort) });
  }
  return {
    type: "user",
    session_id: "",
    parent_tool_use_id: null,
    message: {
      role: "user",
      content,
    },
    ...(input.priority ? { priority: input.priority } : {}),
  };
}

function imageContentBlock(attachment: Attachment): Record<string, unknown> | null {
  if (attachment.kind !== "image" || !attachment.data) return null;
  const mime = normalizeImageMime(attachment.mimeType);
  if (!SUPPORTED_CLAUDE_IMAGE_MIME_TYPES.has(mime)) return null;
  return {
    type: "image",
    source: {
      type: "base64",
      media_type: mime,
      data: attachment.data,
    },
  };
}

function normalizeImageMime(mime: string): string {
  if (mime === "image/jpg") return "image/jpeg";
  return mime;
}

/**
 * Merges the launch-time hooks of one event (`bykit hook claude`, Bycoda `pre-tool-hook claude`)
 * into inline `--settings` JSON without mutating caller settings or duplicating existing entries.
 * Claude Code merges `--settings` hooks additively with user/project/local settings files.
 */
function mergeClaudeToolHooks(
  event: "PreToolUse" | "PostToolUse",
  existing: ClaudeCliHooks | undefined,
  commands: readonly [string | undefined, string[]][],
): ClaudeCliHooks | undefined {
  if (!commands.length) return existing;
  const entries = [...(existing?.[event] ?? [])];
  let changed = false;
  for (const [raw, tools] of commands) {
    const command = raw?.trim();
    if (!command) continue;
    const missing = tools.filter(
      (tool) =>
        !entries.some(
          (entry) =>
            (!entry.matcher || entry.matcher === "*" || entry.matcher.split("|").includes(tool)) &&
            entry.hooks.some((hook) => hook.type === "command" && hook.command === command),
        ),
    );
    if (!missing.length) continue;
    entries.push({
      matcher: missing.join("|"),
      hooks: [{ type: "command", command }],
    });
    changed = true;
  }
  if (!changed) return existing;
  return {
    ...existing,
    [event]: entries,
  };
}

export function buildClaudeSpawnArgs(input: ClaudeSpawnInput): string[] {
  const args = ["--output-format", "stream-json", "--verbose", "--input-format", "stream-json"];
  if (input.chrome !== undefined && !input.isolated)
    args.push(input.chrome ? "--chrome" : "--no-chrome");
  const skills = input.isolated || input.leanContext ? undefined : input.skills;
  const hiddenSkills = [
    ...new Set([...(input.disabledSkills ?? []), ...(skills?.hiddenNames ?? [])]),
  ];
  const disallowed = claudeDisallowedTools({ ...input, disabledSkills: hiddenSkills });
  if (disallowed.length) args.push("--disallowedTools", ...disallowed);
  if (input.allowedTools?.length) args.push("--allowedTools", ...input.allowedTools);
  const answersOnly = !!input.isolated && !!input.noNativeTools;
  // One argument, because a Windows command shim drops an empty one. `--tools` leaves the browser.
  // The owner's settings may default to plan mode, and their skills and notes are for coding.
  if (answersOnly)
    args.push(
      "--tools=",
      "--no-chrome",
      "--permission-mode",
      "default",
      "--disable-slash-commands",
    );
  else if (input.isolated && input.nativeReadOnly) args.push("--tools", CLAUDE_READ_TOOLS);
  if (!input.isolated) {
    args.push("--permission-prompt-tool", "stdio");
  }
  if (input.includePartialMessages !== false) {
    args.push("--include-partial-messages");
  }
  // Claude has no per-session "skills off" setting; this flag drops the skill listing.
  if (input.leanContext) args.push("--disable-slash-commands");
  // Isolated spawns are Bycoda's own helper calls (titles, summaries); the
  // user's hooks have no business firing there. Interactive sessions inherit
  // whatever the caller decided so `~/.claude` hooks keep working.
  const env = { ...input.settings?.env };
  if (input.subagentModel && !["default", "off"].includes(input.subagentModel)) {
    env.CLAUDE_CODE_SUBAGENT_MODEL = input.subagentModel;
    env.CLAUDE_CODE_SUBAGENT_MODEL_FORCE = input.subagentPolicy === "force" ? "1" : "0";
  }
  if (input.advisor === "off") env.CLAUDE_CODE_DISABLE_ADVISOR_TOOL = "1";
  if (input.leanContext || answersOnly) env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = "1";
  const memory = input.isolated || input.leanContext ? undefined : input.memory;
  if (memory) env.CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD = "1";
  const bykitHook: [string | undefined, string[]] = [
    input.bykitHookCommand,
    ["Bash", "PowerShell", "Grep"],
  ];
  // `bykit setup` registers its command for both events; it shortens long output in the second.
  const hooks =
    input.isolated || input.settings?.disableAllHooks
      ? input.settings?.hooks
      : mergeClaudeToolHooks(
          "PostToolUse",
          mergeClaudeToolHooks("PreToolUse", input.settings?.hooks, [
            bykitHook,
            [input.bycodaPreToolHookCommand, ["Bash", "PowerShell"]],
          ]),
          [bykitHook],
        );
  const settings: ClaudeCliSettings = {
    ...input.settings,
    ...(hooks ? { hooks } : {}),
    ...(hiddenSkills.length
      ? { skillOverrides: Object.fromEntries(hiddenSkills.map((name) => [name, "off" as const])) }
      : {}),
    // `skillOverrides` does not cover plugin skills, and a denied one stays in Claude's list. The
    // Host replaces a plugin that has a disabled skill with a view that lacks it.
    ...(skills?.disabledPlugins.length
      ? { enabledPlugins: Object.fromEntries(skills.disabledPlugins.map((id) => [id, false])) }
      : {}),
    ...(Object.keys(env).length ? { env } : {}),
    ...(memory?.excludes.length
      ? { claudeMdExcludes: [...(input.settings?.claudeMdExcludes ?? []), ...memory.excludes] }
      : {}),
    ...(answersOnly ? { claudeMdExcludes: ["**/CLAUDE.md", "**/CLAUDE.local.md"] } : {}),
    ...(input.isolated ? { disableAllHooks: true } : {}),
  };
  if (input.privateDelegateHistory || (input.isolated && !input.persistSession))
    args.push("--no-session-persistence");
  if (input.isolated) {
    if (input.settingSources) args.push(`--setting-sources=${input.settingSources}`);
    args.push("--strict-mcp-config");
    args.push("--mcp-config", JSON.stringify({ mcpServers: {} }));
    args.push("--settings", JSON.stringify(settings));
  } else {
    args.push(`--setting-sources=${CLAUDE_SETTING_SOURCES}`);
    args.push("--settings", JSON.stringify(settings));
  }
  if (input.model) args.push("--model", input.model);
  if (input.advisor && input.advisor !== "default" && input.advisor !== "off")
    args.push("--advisor", input.advisor);
  if (input.effort) args.push("--effort", input.effort);
  if (input.permissionMode) {
    args.push("--permission-mode", input.permissionMode);
  }
  if (input.permissionMode === "bypassPermissions") {
    args.push("--allow-dangerously-skip-permissions");
  }
  // One flag per folder: `--add-dir` is variadic and would otherwise swallow
  // whatever follows it.
  for (const dir of input.additionalDirs ?? []) args.push("--add-dir", dir);
  if (skills) {
    args.push("--add-dir", skills.addDir);
    for (const dir of skills.pluginDirs) args.push("--plugin-dir", dir);
  }
  if (memory) args.push("--add-dir", memory.dir);
  if (input.resume) args.push("--resume", input.resume);
  if (input.sessionId) args.push("--session-id", input.sessionId);
  if (input.maxTurns) args.push("--max-turns", String(input.maxTurns));
  return args;
}

export function buildControlRequest(
  requestId: string,
  request: Record<string, unknown>,
): Record<string, unknown> {
  return {
    type: "control_request",
    request_id: requestId,
    request,
  };
}

export function buildControlResponse(
  requestId: string,
  response: Record<string, unknown>,
): Record<string, unknown> {
  return {
    type: "control_response",
    response: {
      subtype: "success",
      request_id: requestId,
      response,
    },
  };
}

export type ClaudeControlResponse = {
  requestId: string;
  ok: boolean;
  payload: Record<string, unknown> | null;
  error?: string;
};

export function parseControlResponse(rec: Record<string, unknown>): ClaudeControlResponse | null {
  if (stringField(rec, "type") !== "control_response") return null;
  const nested = asRecord(rec.response);
  const requestId = stringField(nested, "request_id") ?? stringField(rec, "request_id") ?? "";
  if (!requestId) return null;
  const subtype = stringField(nested, "subtype") ?? "";
  if (subtype === "error") {
    return {
      requestId,
      ok: false,
      payload: null,
      error: stringField(nested, "error") ?? "control request failed",
    };
  }
  if (subtype && subtype !== "success") return null;
  return {
    requestId,
    ok: true,
    payload: asRecord(nested?.response) ?? {},
  };
}

/** Rows from a `list_models` control response, or null if this line is something else. */
export function listModelsFromControlResponse(
  rec: Record<string, unknown>,
  requestId: string,
): unknown[] | null {
  const parsed = parseControlResponse(rec);
  if (!parsed || parsed.requestId !== requestId) return null;
  if (!parsed.ok) return [];
  return Array.isArray(parsed.payload?.models) ? parsed.payload.models : [];
}

/** Commands and skills the `init` message lists for this session (names only). */
export function claudeInitCommands(rec: Record<string, unknown>): ReportedCommand[] {
  const names = (value: unknown) =>
    Array.isArray(value) ? value.filter((name): name is string => typeof name === "string") : [];
  const skills = new Set(names(rec.skills));
  return [...new Set([...names(rec.slash_commands), ...skills])].map((name) => ({
    name,
    kind: skills.has(name) ? "skill" : "command",
  }));
}

export function isClaudeInitMessage(rec: Record<string, unknown>): boolean {
  const type = stringField(rec, "type");
  const subtype = stringField(rec, "subtype");
  return type === "system" && (subtype === "init" || subtype === "initialized");
}

export function toClaudePermissionResult(
  decision: ApprovalDecision,
  input: Record<string, unknown>,
): Record<string, unknown> {
  if (decision === "allow") {
    return { behavior: "allow", updatedInput: input };
  }
  return {
    behavior: "deny",
    message: "User declined tool execution.",
  };
}

/** Scope only a confirmed top-level filename search rooted in the original turn's cwd. */
export function claudeSessionApprovalScope(
  control: ClaudeControlRequest,
  confirmedTopLevelTool?: string,
) {
  const input = control.input;
  if (
    control.subtype !== "can_use_tool" ||
    control.restrictedApproval ||
    control.toolName !== "Glob" ||
    confirmedTopLevelTool !== "Glob" ||
    typeof input?.pattern !== "string" ||
    input.pattern.length > 1024 ||
    input.pattern.trim() !== input.pattern ||
    (input.path !== undefined && input.path !== ".") ||
    Object.keys(input).some((key) => key !== "pattern" && key !== "path") ||
    !input.pattern.split("/").every((part) => /^[A-Za-z0-9_*?][A-Za-z0-9_.*?-]*$/.test(part))
  )
    return undefined;
  return CLAUDE_WORKSPACE_GLOB;
}

export function parseControlRequest(rec: Record<string, unknown>): ClaudeControlRequest | null {
  const type = stringField(rec, "type");
  if (type !== "control_request" && type !== "sdk_control_request") {
    return null;
  }
  const nested = asRecord(rec.request);
  const requestId = stringField(rec, "request_id") ?? stringField(nested, "request_id") ?? "";
  const subtype = stringField(nested, "subtype") ?? stringField(rec, "subtype") ?? "";
  if (!requestId || !subtype) return null;
  const input =
    asRecord(nested?.input) ?? asRecord(nested?.tool_input) ?? asRecord(rec.input) ?? {};
  return {
    requestId,
    subtype,
    toolName: stringField(nested, "tool_name") ?? stringField(rec, "tool_name"),
    input,
    ...([rec, nested].some((source) =>
      [
        source?.agent_id,
        source?.agentId,
        source?.parent_tool_use_id,
        source?.blocked_path,
        source?.blockedPath,
      ].some((value) => value !== undefined && value !== null && value !== ""),
    )
      ? { restrictedApproval: true }
      : {}),
    toolUseId:
      stringField(nested, "tool_use_id") ??
      stringField(nested, "toolUseID") ??
      stringField(rec, "tool_use_id"),
  };
}

export function parseControlCancelId(rec: Record<string, unknown>): string | undefined {
  if (stringField(rec, "type") !== "control_cancel_request") return undefined;
  return stringField(rec, "request_id") ?? stringField(asRecord(rec.request), "request_id");
}

export function sessionIdFromMessage(rec: Record<string, unknown>): string | undefined {
  const type = stringField(rec, "type");
  const subtype = stringField(rec, "subtype");
  if (type === "system" && subtype?.startsWith("hook_")) return undefined;
  // Subagents can carry their own session id. Rebinding the parent to it
  // would drop resume for the conversation the user is actually in.
  const parent = rec.parent_tool_use_id;
  if (typeof parent === "string" && parent.length > 0) return undefined;
  return stringField(rec, "session_id");
}

/**
 * Claude Code pings `system/status` for every request lifecycle step
 * ("requesting", "responding", …). Codex and opencode only emit status text for
 * notable events — retries, warnings, compaction — so drop the lifecycle chatter
 * here and keep the transcript comparable across harnesses.
 */
const LIFECYCLE_STATUSES = new Set([
  "requesting",
  "request",
  "responding",
  "response",
  "streaming",
  "thinking",
  "working",
  "running",
  "pending",
  "queued",
  "waiting",
  "in_progress",
  "tool_use",
  "idle",
  "done",
  "completed",
  "status",
  "compact",
]);

export function statusTextFromSystem(rec: Record<string, unknown>): string | undefined {
  if (stringField(rec, "type") !== "system") return undefined;
  const subtype = stringField(rec, "subtype") ?? "";
  const compact = subtype.startsWith("compact");
  if (subtype !== "status" && !compact) return undefined;
  // Prose lives in `message`; `status` carries the bare lifecycle token.
  const text = (stringField(rec, "message") ?? "").trim();
  const notable = text && !LIFECYCLE_STATUSES.has(text.toLowerCase().replace(/[\s.…]+$/, ""));
  if (notable) return text;
  // Compaction is worth one row even when the CLI sends no prose with it.
  return compact ? "Compacted context" : undefined;
}

/** The CLI's `api_retry` system row: attempt counter and the wait before the next request. */
export function retryFromSystem(
  rec: Record<string, unknown>,
  now: number,
): { text: string; retryAt?: number } | undefined {
  if (stringField(rec, "type") !== "system" || stringField(rec, "subtype") !== "api_retry")
    return undefined;
  const attempt = typeof rec.attempt === "number" ? rec.attempt : undefined;
  const max = typeof rec.max_retries === "number" ? rec.max_retries : undefined;
  const retryAt = retryAtFromDelay(rec.retry_delay_ms, now);
  return {
    text: attempt && max ? `Retrying (${attempt}/${max})…` : "Retrying…",
    ...(retryAt ? { retryAt } : {}),
  };
}

/** Claude can report an API failure as an assistant row before a success result. */
export function errorFromAssistant(rec: Record<string, unknown>): string | undefined {
  if (rec.type !== "assistant" || isSubagentMessage(rec)) return undefined;
  if (rec.isApiErrorMessage !== true && (typeof rec.error !== "string" || !rec.error.trim()))
    return undefined;
  return (
    assistantTextBlocks(rec).join("").trim() || String(rec.error || "Claude API request failed.")
  );
}

export function turnStatusFromResult(rec: Record<string, unknown>): {
  status: "completed" | "failed" | "interrupted" | "cancelled";
  error?: string;
} {
  const subtype = stringField(rec, "subtype") ?? "";
  if (subtype === "success" && rec.is_error !== true) return { status: "completed" };
  const errors = Array.isArray(rec.errors)
    ? rec.errors.filter((item): item is string => typeof item === "string")
    : [];
  const joined = errors.join(" ").toLowerCase();
  const terminal = stringField(rec, "terminal_reason") ?? "";
  if (
    terminal === "aborted_tools" ||
    terminal === "aborted_streaming" ||
    joined.includes("interrupt")
  ) {
    return { status: "interrupted" };
  }
  if (joined.includes("cancel")) return { status: "cancelled" };
  const error = errors.find((item) => !item.startsWith("[ede_diagnostic]"));
  // An `is_error` result carries its reason in `result` (text), not in `errors`.
  const result = typeof rec.result === "string" ? rec.result.trim() : "";
  const status = typeof rec.api_error_status === "number" ? ` (HTTP ${rec.api_error_status})` : "";
  return {
    status: "failed",
    error: error ?? (result ? `${result}${status}` : `Claude turn failed.${status}`),
  };
}

/**
 * A `rate_limit_event` that refuses requests, with when its window resets.
 * `null` once requests are allowed again, while extra usage is paying for
 * them and the turn goes on, or when only the extra-usage pool is refused:
 * fast mode bills to it, and Claude Code drops to standard speed and goes on
 * under the plan.
 */
export function usageLimitFromRateLimitEvent(
  rec: Record<string, unknown>,
): { resetsAt?: number } | null {
  const info = asRecord(rec.rate_limit_info);
  if (stringField(info, "status") !== "rejected") return null;
  if (info?.isUsingOverage === true) return null;
  if (stringField(info, "rateLimitType") === "overage") return null;
  const resetsAt = parseResetTimestamp(info?.resetsAt);
  return resetsAt != null ? { resetsAt } : {};
}

const USAGE_LIMIT_TEXT = /hit your (?:(?:usage|weekly) )?limit|usage limit reached/i;

/** Claude's wording for a refused usage window, in a result or on stderr. */
export function isUsageLimitText(text: string): boolean {
  return USAGE_LIMIT_TEXT.test(text) || sessionErrorPresentation(text).modelCredits === true;
}

/** Claude also ends a limited turn with the limit as its error text. */
export function isUsageLimitResult(rec: Record<string, unknown>): boolean {
  if (rec.is_error !== true) return false;
  const errors = Array.isArray(rec.errors)
    ? rec.errors.filter((item): item is string => typeof item === "string")
    : [];
  return [stringField(rec, "result") ?? "", ...errors].some(isUsageLimitText);
}

/** Lines of Claude's stderr kept to explain an exit. */
export const CLAUDE_EXIT_STDERR_LINES = EXIT_STDERR_LINES;

/** Keeps the last few non-empty stderr lines, each redacted and bounded, for the exit message. */
export function pushClaudeStderrTail(tail: string[], line: string): void {
  pushExitStderrTail(tail, line);
}

/** Error text for an exit nobody asked for: the code and what Claude last printed. */
export function claudeExitMessage(code: number | null | undefined, stderrTail: readonly string[]) {
  const status = code == null ? "" : ` (exit code ${code})`;
  const detail = stderrTail.join("\n");
  return detail
    ? `Claude Code exited unexpectedly${status}:\n${detail}`
    : `Claude Code exited unexpectedly${status}.`;
}

export function streamDeltaFromEvent(
  rec: Record<string, unknown>,
): { kind: "assistant" | "reasoning"; text: string } | null {
  const event = asRecord(rec.event);
  if (!event || stringField(event, "type") !== "content_block_delta") {
    return null;
  }
  const delta = asRecord(event.delta);
  const deltaType = stringField(delta, "type") ?? "";
  if (deltaType === "text_delta") {
    const text = streamTextDelta(delta?.text);
    return text ? { kind: "assistant", text } : null;
  }
  if (deltaType === "thinking_delta") {
    const text = streamTextDelta(delta?.thinking);
    return text ? { kind: "reasoning", text } : null;
  }
  return null;
}

export function toolStartFromEvent(rec: Record<string, unknown>): {
  index: number;
  id: string;
  name: string;
  input: Record<string, unknown>;
  /** Runs inside the API call (advisor, web search); its result can only come in that message. */
  server: boolean;
} | null {
  const event = asRecord(rec.event);
  if (!event || stringField(event, "type") !== "content_block_start") {
    return null;
  }
  const block = asRecord(event.content_block);
  if (!block) return null;
  const blockType = stringField(block, "type") ?? "";
  if (blockType !== "tool_use" && blockType !== "server_tool_use" && blockType !== "mcp_tool_use") {
    return null;
  }
  const id = stringField(block, "id");
  const name = stringField(block, "name");
  if (!id || !name) return null;
  const index = typeof event.index === "number" ? event.index : -1;
  return {
    index,
    id,
    name,
    input: asRecord(block.input) ?? {},
    server: blockType === "server_tool_use",
  };
}

export function inputJsonDeltaFromEvent(
  rec: Record<string, unknown>,
): { index: number; partial: string } | null {
  const event = asRecord(rec.event);
  if (!event || stringField(event, "type") !== "content_block_delta") {
    return null;
  }
  const delta = asRecord(event.delta);
  if (stringField(delta, "type") !== "input_json_delta") return null;
  const partial = typeof delta?.partial_json === "string" ? delta.partial_json : "";
  if (!partial) return null;
  const index = typeof event.index === "number" ? event.index : -1;
  return { index, partial };
}

export function isSubagentMessage(rec: Record<string, unknown>): boolean {
  const parent = rec.parent_tool_use_id;
  return typeof parent === "string" && parent.length > 0;
}

/**
 * On resume, the CLI re-reports every background task the session started
 * that it considers unfinished — even ones already stopped and reported —
 * and answers each with an empty, zero-turn result. That result belongs to
 * no turn, so it must not end the one Bycoda is waiting on.
 */
export function isReplayedTaskNotificationResult(rec: Record<string, unknown>): boolean {
  return stringField(asRecord(rec.origin), "kind") === "task-notification" && rec.num_turns === 0;
}

export function isAgentTaskType(taskType: string | undefined): boolean {
  const key = (taskType ?? "").toLowerCase();
  return key === "local_agent" || key === "remote_agent";
}

export type ClaudeAgentTaskStarted = {
  taskId: string;
  toolUseId?: string;
  description: string;
  taskType: string;
  backgrounded: boolean;
  ambient: boolean;
  /** Spawned from inside another subagent (`spawn_depth` above 1). */
  nested: boolean;
};

export function parseTaskStarted(rec: Record<string, unknown>): ClaudeAgentTaskStarted | null {
  if (stringField(rec, "type") !== "system" || stringField(rec, "subtype") !== "task_started") {
    return null;
  }
  const taskId = stringField(rec, "task_id");
  if (!taskId) return null;
  return {
    taskId,
    toolUseId: stringField(rec, "tool_use_id"),
    description: stringField(rec, "description") ?? "Subagent",
    taskType: stringField(rec, "task_type") ?? "",
    backgrounded: rec.is_backgrounded === true,
    ambient: rec.ambient === true,
    nested: typeof rec.spawn_depth === "number" && rec.spawn_depth > 1,
  };
}

export type ClaudeAgentTaskProgress = {
  taskId: string;
  toolUseId?: string;
  description: string;
  subagentType?: string;
  lastToolName?: string;
  summary?: string;
};

export function parseTaskProgress(rec: Record<string, unknown>): ClaudeAgentTaskProgress | null {
  if (stringField(rec, "type") !== "system" || stringField(rec, "subtype") !== "task_progress") {
    return null;
  }
  const taskId = stringField(rec, "task_id");
  if (!taskId) return null;
  return {
    taskId,
    toolUseId: stringField(rec, "tool_use_id"),
    description: stringField(rec, "description") ?? "Subagent",
    subagentType: stringField(rec, "subagent_type"),
    lastToolName: stringField(rec, "last_tool_name"),
    summary: stringField(rec, "summary"),
  };
}

export type ClaudeAgentTaskUpdated = {
  taskId: string;
  status?: string;
  description?: string;
  error?: string;
  backgrounded?: boolean;
};

export function parseTaskUpdated(rec: Record<string, unknown>): ClaudeAgentTaskUpdated | null {
  if (stringField(rec, "type") !== "system" || stringField(rec, "subtype") !== "task_updated") {
    return null;
  }
  const taskId = stringField(rec, "task_id");
  const patch = asRecord(rec.patch) ?? {};
  if (!taskId) return null;
  const backgrounded =
    patch.is_backgrounded === true ? true : patch.is_backgrounded === false ? false : undefined;
  return {
    taskId,
    status: stringField(patch, "status"),
    description: stringField(patch, "description"),
    error: stringField(patch, "error"),
    ...(backgrounded !== undefined ? { backgrounded } : {}),
  };
}

export type ClaudeAgentTaskNotification = {
  taskId: string;
  toolUseId?: string;
  status: string;
  summary: string;
  ambient: boolean;
  outputPath?: string;
};

export function parseTaskNotification(
  rec: Record<string, unknown>,
): ClaudeAgentTaskNotification | null {
  if (
    stringField(rec, "type") !== "system" ||
    stringField(rec, "subtype") !== "task_notification"
  ) {
    return null;
  }
  const taskId = stringField(rec, "task_id");
  if (!taskId) return null;
  return {
    taskId,
    toolUseId: stringField(rec, "tool_use_id"),
    status: stringField(rec, "status") ?? "completed",
    summary: stringField(rec, "summary") ?? "",
    ...(stringField(rec, "output_file") ? { outputPath: stringField(rec, "output_file") } : {}),
    ambient: rec.ambient === true,
  };
}

export type ClaudeBackgroundTask = {
  taskId: string;
  taskType: string;
  description: string;
};

/** Every task Claude is running for the session: subagents, shells, monitors. */
export function parseBackgroundTasks(rec: Record<string, unknown>): ClaudeBackgroundTask[] | null {
  if (
    stringField(rec, "type") !== "system" ||
    stringField(rec, "subtype") !== "background_tasks_changed"
  ) {
    return null;
  }
  const tasks = Array.isArray(rec.tasks) ? rec.tasks : [];
  return tasks.flatMap((item) => {
    const row = asRecord(item);
    if (!row || row.ambient === true) return [];
    const taskId = stringField(row, "task_id");
    const taskType = stringField(row, "task_type") ?? "";
    if (!taskId) return [];
    return [
      {
        taskId,
        taskType,
        description: stringField(row, "description") ?? "Subagent",
      },
    ];
  });
}

export type ClaudeToolProgress = {
  toolUseId: string;
  parentToolUseId?: string;
  toolName?: string;
  subagentType?: string;
};

export function parseToolProgress(rec: Record<string, unknown>): ClaudeToolProgress | null {
  if (stringField(rec, "type") !== "tool_progress") return null;
  const toolUseId = stringField(rec, "tool_use_id");
  if (!toolUseId) return null;
  const parent = stringField(rec, "parent_tool_use_id");
  return {
    toolUseId,
    ...(parent ? { parentToolUseId: parent } : {}),
    toolName: stringField(rec, "tool_name"),
    subagentType: stringField(rec, "subagent_type"),
  };
}

export function isTerminalAgentTaskStatus(status: string | undefined): boolean {
  const key = (status ?? "").toLowerCase();
  return key === "completed" || key === "failed" || key === "killed" || key === "stopped";
}

export function assistantTextBlocks(rec: Record<string, unknown>): string[] {
  const message = asRecord(rec.message);
  const content = message?.content;
  if (!Array.isArray(content)) return [];
  return content.flatMap((block) => {
    const row = asRecord(block);
    if (stringField(row, "type") !== "text") return [];
    const text = typeof row?.text === "string" ? row.text : "";
    return text ? [text] : [];
  });
}

/** Reasoning a message carries, used to mirror a subagent's thinking. */
export function assistantThinkingBlocks(rec: Record<string, unknown>): string[] {
  const message = asRecord(rec.message);
  const content = message?.content;
  if (!Array.isArray(content)) return [];
  return content.flatMap((block) => {
    const row = asRecord(block);
    if (stringField(row, "type") !== "thinking") return [];
    const text = typeof row?.thinking === "string" ? row.thinking : "";
    return text ? [text] : [];
  });
}

/** Provider id of an assistant message, for keying steps mirrored from it. */
export function assistantMessageId(rec: Record<string, unknown>): string | undefined {
  return stringField(asRecord(rec.message), "id");
}

export function assistantToolUses(rec: Record<string, unknown>): Array<{
  id: string;
  name: string;
  input: Record<string, unknown>;
}> {
  const message = asRecord(rec.message);
  const content = message?.content;
  if (!Array.isArray(content)) return [];
  return content.flatMap((block) => {
    const row = asRecord(block);
    if (!row || stringField(row, "type") !== "tool_use") return [];
    const id = stringField(row, "id");
    const name = stringField(row, "name");
    if (!id || !name) return [];
    return [{ id, name, input: asRecord(row.input) ?? {} }];
  });
}

export function toolResultsFromUserMessage(rec: Record<string, unknown>): Array<{
  toolUseId: string;
  isError: boolean;
  text: string;
}> {
  const message = asRecord(rec.message);
  const content = message?.content;
  if (!Array.isArray(content)) return [];
  return content.flatMap((block) => {
    const row = asRecord(block);
    if (!row || stringField(row, "type") !== "tool_result") return [];
    const toolUseId = stringField(row, "tool_use_id");
    if (!toolUseId) return [];
    const text = toolResultText(row.content);
    return [
      {
        toolUseId,
        isError: row.is_error === true,
        text,
      },
    ];
  });
}

type ToolResultRow = {
  toolUseId: string;
  isError: boolean;
  text: string;
  /** Pages a server-side web search returned. */
  sources?: SearchSource[];
};

/**
 * Server tools (advisor, web search, ...) run inside the API call: their result
 * arrives as an assistant content block (`advisor_tool_result`, ...) rather
 * than a user-message `tool_result`, so nothing else would ever settle them.
 */
function serverToolResultFromBlock(block: unknown): ToolResultRow[] {
  const row = asRecord(block);
  const type = stringField(row, "type") ?? "";
  if (!row || type === "tool_result" || !type.endsWith("_tool_result")) return [];
  const toolUseId = stringField(row, "tool_use_id");
  if (!toolUseId) return [];
  const content = asRecord(row.content);
  const contentType = stringField(content, "type") ?? "";
  const advisorErrorCode =
    contentType === "advisor_tool_result_error" ? stringField(content, "error_code") : undefined;
  const sources = type === "web_search_tool_result" ? normalizeSearchSources(row.content) : [];
  return [
    {
      toolUseId,
      isError: row.is_error === true || contentType.endsWith("_error"),
      text: content
        ? stringField(content, "text") || advisorErrorCode || ""
        : toolResultText(row.content),
      ...(sources.length ? { sources } : {}),
    },
  ];
}

export function serverToolResultsFromAssistant(rec: Record<string, unknown>): ToolResultRow[] {
  const content = asRecord(rec.message)?.content;
  return Array.isArray(content) ? content.flatMap(serverToolResultFromBlock) : [];
}

export function serverToolResultFromEvent(rec: Record<string, unknown>): ToolResultRow[] {
  const event = asRecord(rec.event);
  if (!event || stringField(event, "type") !== "content_block_start") return [];
  return serverToolResultFromBlock(event.content_block);
}

function toolResultText(value: unknown): string {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return "";
  return value
    .flatMap((block) => {
      if (typeof block === "string") return [block];
      const row = asRecord(block);
      if (stringField(row, "type") === "text" && typeof row?.text === "string") {
        return [row.text];
      }
      return [];
    })
    .join("");
}

export function extractExitPlanModePlan(value: unknown): string | undefined {
  const rec = asRecord(value);
  return stringField(rec, "plan") ?? stringField(rec, "planContent") ?? stringField(rec, "content");
}

export function extractAskUserQuestionTitle(input: Record<string, unknown>): string {
  return questionPromptTitle(questionsFromUnknown(input)) || "Claude question";
}

export function askUserQuestionAllowInput(
  input: Record<string, unknown>,
  reply?: UserQuestionReply,
): Record<string, unknown> {
  const questions = questionsFromUnknown(input);
  const answers: Record<string, string> = {};
  if (reply?.kind === "answered") {
    for (const question of questions) {
      const labels = selectedAnswerLabels(question, reply);
      if (labels.length === 0) continue;
      answers[question.prompt] = question.multiSelect ? labels.join(", ") : (labels[0] ?? "");
    }
  }
  return { questions: input.questions, answers };
}

function endsWithClosingBrace(value: string): boolean {
  for (let i = value.length - 1; i >= 0; i -= 1) {
    const code = value.charCodeAt(i);
    if (code === 125) return true;
    if (code === 32 || code === 10 || code === 13 || code === 9) continue;
    return false;
  }
  return false;
}

export function tryParseJsonRecord(value: string): Record<string, unknown> | undefined {
  // A JSON object can only be complete when it ends with "}". Skipping the
  // parse otherwise keeps streamed tool-input deltas from re-parsing the whole
  // growing buffer on every chunk.
  if (!endsWithClosingBrace(value)) return undefined;
  try {
    return asRecord(JSON.parse(value)) ?? undefined;
  } catch {
    return undefined;
  }
}

/** One original tool's append-only input. Each code unit enters the frontier once.
 * Full JSON validation runs only after the root closes; string braces never trigger reparses. */
export function createJsonRecordAccumulator() {
  const chunks: string[] = [];
  const closing: string[] = [];
  let started = false;
  let inString = false;
  let escaping = false;
  let terminal = false;
  let parsed: Record<string, unknown> | undefined;
  const whitespace = (char: string) =>
    char === " " || char === "\t" || char === "\r" || char === "\n";
  return {
    append(chunk: string): Record<string, unknown> | undefined {
      if (!chunk.length) return parsed;
      if (terminal) {
        if (!parsed) return undefined;
        for (let index = 0; index < chunk.length; index++) {
          if (!whitespace(chunk[index])) {
            parsed = undefined;
            return undefined;
          }
        }
        return parsed;
      }
      chunks.push(chunk);
      for (let index = 0; index < chunk.length; index++) {
        const char = chunk[index];
        if (!started) {
          if (whitespace(char)) continue;
          if (char !== "{") {
            terminal = true;
            chunks.length = 0;
            closing.length = 0;
            return undefined;
          }
          started = true;
          closing.push("}");
          continue;
        }
        if (inString) {
          if (escaping) escaping = false;
          else if (char === "\\") escaping = true;
          else if (char === '"') inString = false;
          continue;
        }
        if (char === '"') inString = true;
        else if (char === "{" || char === "[") closing.push(char === "{" ? "}" : "]");
        else if (char === "}" || char === "]") {
          if (closing.pop() !== char) {
            terminal = true;
            chunks.length = 0;
            closing.length = 0;
            return undefined;
          }
          if (closing.length) continue;
          terminal = true;
          for (let tail = index + 1; tail < chunk.length; tail++) {
            if (!whitespace(chunk[tail])) {
              chunks.length = 0;
              return undefined;
            }
          }
          try {
            parsed = asRecord(JSON.parse(chunks.join(""))) ?? undefined;
          } catch {
            parsed = undefined;
          }
          chunks.length = 0;
          return parsed;
        }
      }
      return undefined;
    },
  };
}

export function taskListFromTodos(input: Record<string, unknown>): TaskListItem[] | null {
  return taskListFromToolInput("TodoWrite", input);
}

export function isTodoTool(toolName: string): boolean {
  return isTaskListToolName(toolName);
}

/**
 * Newer Claude Code builds replace TodoWrite with incremental task tools:
 * TaskCreate adds one item and TaskUpdate changes one item by id.
 */
export function isClaudeTaskTool(toolName: string): boolean {
  return ["TaskCreate", "TaskUpdate", "TaskList", "TaskGet"].includes(toolName.trim());
}

/**
 * Fold one successful TaskCreate/TaskUpdate call into the session's task map.
 * Returns true when the visible list changed. TaskCreate only learns its id
 * from the result text ("Task #3 created successfully: ...").
 */
export function applyClaudeTaskTool(
  tasks: Map<string, TaskListItem>,
  toolName: string,
  input: Record<string, unknown>,
  resultText: string,
): boolean {
  const name = toolName.trim();
  if (name === "TaskCreate") {
    const text = [input.subject, input.activeForm, input.description]
      .find((value): value is string => typeof value === "string" && !!value.trim())
      ?.trim();
    const id = resultText.match(/Task #([^\s:]+)/)?.[1];
    if (!text || !id) return false;
    tasks.set(id, { id, text, status: "pending" });
    return true;
  }
  if (name === "TaskUpdate") {
    const rawId = input.taskId;
    const id =
      typeof rawId === "number" && Number.isFinite(rawId)
        ? String(rawId)
        : typeof rawId === "string"
          ? rawId.trim().replace(/^#/, "")
          : "";
    const current = id ? tasks.get(id) : undefined;
    if (!current) return false;
    const status = stringField(input, "status")?.trim().toLowerCase();
    if (status === "deleted") {
      tasks.delete(id);
      return true;
    }
    const subject = stringField(input, "subject")?.trim();
    tasks.set(id, {
      ...current,
      ...(subject ? { text: subject } : {}),
      ...(status ? { status: normalizeTaskListStatus(status) } : {}),
    });
    return true;
  }
  return false;
}

export function toolKindFromName(toolName: string): string {
  const normalized = toolName.toLowerCase();
  if (isTodoTool(toolName) || isClaudeTaskTool(toolName)) return "tasks";
  // Deferred-tool loader: its query names tools, not files, so it is no file search.
  if (normalized === "toolsearch") return "toolsearch";
  if (
    normalized.includes("bash") ||
    normalized.includes("command") ||
    normalized.includes("shell") ||
    normalized.includes("terminal")
  ) {
    return "execute";
  }
  if (
    normalized.includes("edit") ||
    normalized.includes("write") ||
    normalized.includes("patch") ||
    normalized.includes("replace") ||
    normalized.includes("multiedit")
  ) {
    return "edit";
  }
  if (normalized === "read" || normalized.includes("read")) return "read";
  if (
    normalized.includes("grep") ||
    normalized.includes("glob") ||
    normalized.includes("search") ||
    normalized.includes("websearch")
  ) {
    return "search";
  }
  if (normalized === "skill" || normalized === "skills") return "skill";
  if (isAgentToolName(toolName)) return "agent";
  return toolName;
}

export function toolTitle(name: string, input: Record<string, unknown>): string {
  return titleFromToolInput(name, toolKindFromName(name), input);
}

export const previewFromTool = createPreviewFromTool(toolKindFromName);

export function summarizeToolRequest(toolName: string, input: Record<string, unknown>): string {
  const command = stringField(input, "command") ?? stringField(input, "cmd");
  if (command) return `${toolName}: ${truncateGraphemes(command, 400, "")}`;
  const description = stringField(input, "description");
  if (description) return description;
  try {
    const serialized = JSON.stringify(input);
    return `${toolName}: ${truncateGraphemes(serialized, 400, "...")}`;
  } catch {
    return toolName;
  }
}

/**
 * `--settings` keys for the auto-compact extras. "default" leaves Claude
 * Code's own configuration (user settings, `/config`, `/autocompact`) alone.
 * The env vars matter: `/autocompact` saves a per-model window that outranks
 * the top-level key, and `DISABLE_AUTO_COMPACT` alone would keep "on" off.
 */
export function claudeAutoCompactSettings(
  modelSettings?: Record<string, string>,
): Pick<ClaudeCliSettings, "env" | "autoCompactEnabled" | "autoCompactWindow"> {
  const out: Pick<ClaudeCliSettings, "env" | "autoCompactEnabled" | "autoCompactWindow"> = {};
  const env: Record<string, string> = {};
  const mode = modelSettings?.autoCompact;
  if (mode === "off") return { autoCompactEnabled: false };
  if (mode === "on") {
    out.autoCompactEnabled = true;
    env.DISABLE_AUTO_COMPACT = "0";
  }
  const window = Number(modelSettings?.autoCompactWindow);
  if (Number.isInteger(window) && window >= 100_000 && window <= 1_000_000) {
    out.autoCompactWindow = window;
    env.CLAUDE_CODE_AUTO_COMPACT_WINDOW = String(window);
  }
  if (Object.keys(env).length > 0) out.env = env;
  return out;
}

export function claudeSettingsKey(input: {
  model: string;
  advisor?: string;
  subagentModel?: string;
  subagentPolicy?: string;
  effort?: string;
  fast?: string;
  thinking?: string;
  context?: string;
  autoCompact?: string;
  autoCompactWindow?: string;
  runtimeMode: RuntimeMode;
  hooks?: boolean;
}): string {
  return [
    input.model,
    input.effort ?? "",
    input.fast ?? "",
    input.thinking ?? "",
    input.context ?? "",
    input.autoCompact ?? "default",
    input.autoCompactWindow ?? "default",
    input.advisor ?? "default",
    input.subagentModel ?? "default",
    input.subagentPolicy ?? "fallback",
    input.runtimeMode,
    input.hooks === false ? "nohooks" : "hooks",
  ].join("|");
}

function numberField(rec: Record<string, unknown> | null | undefined, key: string): number {
  const value = rec?.[key];
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

/**
 * Tokens occupying the window for one request.
 *
 * Cached reads still take up window space, so they count the same as fresh
 * input; output counts because it carries into the next request.
 */
function contextUsedFromUsage(usage: Record<string, unknown> | null): number {
  if (!usage) return 0;
  return (
    numberField(usage, "input_tokens") +
    numberField(usage, "cache_creation_input_tokens") +
    numberField(usage, "cache_read_input_tokens") +
    numberField(usage, "output_tokens")
  );
}

/** Aggregate token accounting for the completed Claude turn. */
export function turnMetricsFromResult(rec: Record<string, unknown>): TurnMetrics | undefined {
  const usage = asRecord(rec.usage);
  if (!usage) return undefined;
  const inputTokens = numberField(usage, "input_tokens");
  const outputTokens = numberField(usage, "output_tokens");
  const cacheReadTokens = numberField(usage, "cache_read_input_tokens");
  const cacheWriteTokens = numberField(usage, "cache_creation_input_tokens");
  const cacheReported =
    "cache_read_input_tokens" in usage || "cache_creation_input_tokens" in usage;
  const cacheableInput = inputTokens + cacheReadTokens + cacheWriteTokens;
  if (!inputTokens && !outputTokens && !cacheableInput) return undefined;
  return {
    ...(inputTokens ? { inputTokens } : {}),
    ...(outputTokens ? { outputTokens } : {}),
    ...(cacheReadTokens ? { cacheReadTokens } : {}),
    ...(cacheWriteTokens ? { cacheWriteTokens } : {}),
    ...(cacheReported && cacheableInput
      ? { cacheHitPercent: (cacheReadTokens / cacheableInput) * 100 }
      : {}),
  };
}

/**
 * Context level from an `assistant` message. Callers must skip subagent
 * messages — subagents run their own window and would make the reading jump.
 */
export function contextUsedFromAssistant(rec: Record<string, unknown>): number | undefined {
  const usage = asRecord(asRecord(rec.message)?.usage);
  if (!usage) return undefined;
  const used = contextUsedFromUsage(usage);
  return used > 0 ? used : undefined;
}

/**
 * Context level and window from a turn `result`.
 *
 * Top-level `usage` sums the whole turn (it can exceed the window), so only the
 * last `usage.iterations` entry is a level; assistant messages cover the rest.
 * `modelUsage` carries the window, so the CLI tells us rather than a table.
 */
export function contextFromResult(
  rec: Record<string, unknown>,
  model?: string,
): { used?: number; window?: number } | undefined {
  const usage = asRecord(rec.usage);
  const iterations = Array.isArray(usage?.iterations) ? usage.iterations : [];
  const last = asRecord(iterations[iterations.length - 1]);
  const used = contextUsedFromUsage(last);

  const modelUsage = asRecord(rec.modelUsage);
  const entries = model && modelUsage ? [modelUsage[model]] : Object.values(modelUsage ?? {});
  const windows = entries
    .map((entry) => numberField(asRecord(entry), "contextWindow"))
    .filter((window) => Number.isSafeInteger(window) && window > 0);
  const window = windows.every((value) => value === windows[0]) ? windows[0] : undefined;

  if (!used && !window) return undefined;
  return { used: used > 0 ? used : undefined, window };
}

export function usageFromResult(rec: Record<string, unknown>): TurnUsage | undefined {
  const processCostUsd = optionalNumber(rec.total_cost_usd);
  const processApiMs = optionalNumber(rec.duration_api_ms);
  if (processCostUsd == null && processApiMs == null) return undefined;
  return { processCostUsd, processApiMs };
}

function optionalNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export { asRecord } from "../../../../shared/lib/records";
