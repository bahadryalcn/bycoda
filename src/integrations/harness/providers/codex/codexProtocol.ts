import { errorText } from "../../../../shared/lib/errors";
import { asRecord } from "../../../../shared/lib/records";
import type {
  Attachment,
  RuntimeMode,
  TaskListItem,
  ToolPreview,
  TurnIntent,
  TurnMetrics,
} from "../../../../features/sessions/model/session";
import {
  attachmentPath,
  attachmentPathText,
  isVisionImage,
  normalizeImageMime,
  promptText,
} from "../../../../features/sessions/model/attachmentPrompt";
import { displayPath } from "../../../../shared/lib/paths";
import { normalizeTaskListStatus } from "../../../../features/sessions/model/taskList";
import { MAX_TOOL_DETAIL_CHARS } from "../../core/toolDetailLimits";
import { parseRetryAt, retryAtField } from "../../core/retryAt";
import {
  composeToolTitle,
  extractToolPreview,
  formatAgentType,
  titleFromToolInput,
} from "../../core/preview";
import { bycodaHubTarget } from "../../../../shared/model/bycodaConversationLabels";
import {
  normalizeSearchSources,
  searchSourcesFromText,
  type SearchSource,
} from "../../../../shared/model/searchSources";
import { formatShellIntent, inferShellIntent } from "../../core/shellIntent";
import { buildRuntimeInfoBlock, buildWorkspaceFoldersBlock } from "../../core/runtimeContext";
import { outsideCodexNames, withoutOutsideCodexLinks } from "../../core/ownerText";
import { streamTextDelta } from "../../core/streamText";
import type { HarnessEvent, HarnessFileChange, HarnessSessionInput } from "../../core/types";
import { dollarTokenAt, slashTokenAt } from "../../../../features/skills/model/slashCommands";
import { retainToolInspection } from "../../../../features/sessions/model/toolInspection";
import { codexStructuredResultText } from "./codexStructuredResult";
import { t } from "../../../../shared/i18n/core";
import {
  compactedText,
  compactingText,
  COMPACTION_STATUS_KEY,
} from "../../../../features/sessions/model/compactionStatus";

import {
  codexAccessNote,
  codexFullAccess,
  codexMode,
  runtimeModeToCodexConfig,
  withNetwork,
  withWritableRoots,
  type CodexThreadConfig,
} from "./codexConfig";
export { codexMode, runtimeModeToCodexConfig, type CodexThreadConfig };

export function buildThreadStartParams(input: {
  cwd: string;
  runtimeMode: RuntimeMode;
  controlsAgents?: boolean;
  /** Crew read-only member. */
  readOnly?: boolean;
  model?: string;
  serviceTier?: string;
  additionalDirs?: readonly string[];
}): Record<string, unknown> {
  const config = withWritableRoots(
    runtimeModeToCodexConfig(input.runtimeMode, input.controlsAgents, input.readOnly),
    input.additionalDirs,
  );
  return {
    cwd: input.cwd,
    approvalPolicy: config.approvalPolicy,
    sandbox: config.sandbox,
    sandboxPolicy: config.sandboxPolicy,
    approvalsReviewer: config.approvalsReviewer,
    ...(input.model ? { model: input.model } : {}),
    ...(input.serviceTier && input.serviceTier !== "default"
      ? { serviceTier: input.serviceTier }
      : {}),
  };
}

export type CodexAdditionalContextEntry = {
  kind: "application" | "untrusted";
  value: string;
};

/** Ends developerInstructions with a blank line so Codex-appended sections (e.g. `## Memory`) do not glue onto the last sentence. */
export function formatCodexDeveloperInstructions(
  instructions: string | undefined,
): string | undefined {
  const trimmed = instructions?.trim();
  return trimmed ? `${trimmed}\n\n` : undefined;
}

/** Lists extra workspace folders when a session spans multiple directories. Empty for single-folder sessions. */
export function buildCodexWorkspaceInstructions(
  cwd: string | undefined,
  additionalDirs?: readonly string[],
): string {
  return buildWorkspaceFoldersBlock(cwd, additionalDirs);
}

/** Builds structured `turn/start.additionalContext` entries, separating trusted app context from untrusted owner preferences. */
export function buildCodexAdditionalContext(input: {
  cwd?: string;
  model?: string;
  effort?: string;
  additionalDirs?: readonly string[];
  guidance?: string;
  access?: string;
  ownerInstructions?: string;
  messageSource?: string;
  earlierMessageSources?: string;
}): Record<string, CodexAdditionalContextEntry> | undefined {
  const entries: Record<string, CodexAdditionalContextEntry> = {};
  const guidance = input.guidance?.trim();
  if (guidance) {
    entries.bycoda_guidance = { kind: "application", value: guidance };
  }
  const runtimeInfo = buildRuntimeInfoBlock({
    harness: "codex",
    model: input.model,
    effort: input.effort,
  });
  if (runtimeInfo) {
    entries.bycoda_runtime = { kind: "application", value: runtimeInfo };
  }
  if (input.access) {
    entries.bycoda_access = { kind: "application", value: input.access };
  }
  const workspace = buildCodexWorkspaceInstructions(input.cwd, input.additionalDirs);
  if (workspace) {
    entries.bycoda_workspace = { kind: "application", value: workspace };
  }
  if (input.earlierMessageSources) {
    entries.bycoda_earlier_messages = { kind: "application", value: input.earlierMessageSources };
  }
  if (input.messageSource) {
    entries.bycoda_message_source = { kind: "application", value: input.messageSource };
  }
  const owner = input.ownerInstructions?.trim();
  if (owner) {
    entries.bycoda_owner_preferences = { kind: "untrusted", value: owner };
  }
  return Object.keys(entries).length > 0 ? entries : undefined;
}

export function buildTurnSteerParams(input: {
  threadId: string;
  expectedTurnId: string;
  prompt?: string;
  ownerInstructions?: string;
  attachments?: Attachment[];
  skills?: ReadonlyMap<string, string>;
  skillText?: string;
}): Record<string, unknown> {
  const items = codexInput(input.prompt, input.attachments, input.skills, input.skillText);
  const owner = input.ownerInstructions?.trim();
  if (owner && items.length > 0) {
    // turn/steer takes no additionalContext; unsent owner preferences travel as quoted user input.
    items.unshift({
      type: "text",
      text: `<external_bycoda_owner_preferences>${owner}</external_bycoda_owner_preferences>`,
    });
  }
  return {
    threadId: input.threadId,
    expectedTurnId: input.expectedTurnId,
    input: items,
  };
}

export function buildTurnStartParams(input: {
  threadId: string;
  cwd?: string;
  runtimeMode: RuntimeMode;
  controlsAgents?: boolean;
  /** Crew read-only member. */
  readOnly?: boolean;
  prompt?: string;
  guidance?: string;
  ownerInstructions?: string;
  /** Who sent this message, when another conversation's agent did. */
  messageSource?: string;
  earlierMessageSources?: string;
  attachments?: Attachment[];
  model?: string;
  effort?: string;
  serviceTier?: string;
  summary?: "auto" | "concise" | "detailed" | "none";
  intent?: TurnIntent;
  additionalDirs?: readonly string[];
  /** Skill name to SKILL.md path, as Codex listed them for this thread. */
  skills?: ReadonlyMap<string, string>;
  skillText?: string;
}): Record<string, unknown> {
  if (input.intent === "plan" && !input.model?.trim()) {
    throw new Error(
      "Codex did not report its active model. Select a model before starting plan mode.",
    );
  }
  const runtimeConfig = withWritableRoots(
    runtimeModeToCodexConfig(input.runtimeMode, input.controlsAgents, input.readOnly),
    input.additionalDirs,
  );
  const config: CodexThreadConfig =
    input.intent === "plan"
      ? withNetwork(
          {
            approvalPolicy: "never",
            sandbox: "read-only",
            approvalsReviewer: runtimeConfig.approvalsReviewer,
            sandboxPolicy: { type: "readOnly" },
          },
          input.controlsAgents,
        )
      : runtimeConfig;
  const additionalContext = buildCodexAdditionalContext({
    cwd: input.cwd,
    model: input.model,
    effort: input.effort,
    additionalDirs: input.additionalDirs,
    guidance: input.guidance,
    access: codexFullAccess(input.runtimeMode, input.readOnly)
      ? codexAccessNote(input.intent === "plan")
      : undefined,
    ownerInstructions: input.ownerInstructions,
    messageSource: input.messageSource,
    earlierMessageSources: input.earlierMessageSources,
  });
  return {
    threadId: input.threadId,
    input: codexInput(input.prompt, input.attachments, input.skills, input.skillText),
    ...(additionalContext ? { additionalContext } : {}),
    approvalPolicy: config.approvalPolicy,
    approvalsReviewer: config.approvalsReviewer,
    sandboxPolicy: config.sandboxPolicy,
    // Catalogues can default reasoning summaries to "none"; request "auto" unless overridden.
    summary: input.summary ?? "auto",
    ...(input.model?.trim()
      ? {
          collaborationMode: {
            mode: input.intent === "plan" ? "plan" : "default",
            settings: {
              model: input.model.trim(),
              reasoning_effort: input.effort ?? null,
              // A non-null value replaces the mode's built-in instructions
              // (including Plan). Application/owner context travels in additionalContext.
              developer_instructions: null,
            },
          },
        }
      : {}),
    ...(input.model?.trim() ? { model: input.model.trim() } : {}),
    ...(input.effort ? { effort: input.effort } : {}),
    // A missing tier inherits the thread's last speed. Standard clears that override.
    ...(input.serviceTier
      ? { serviceTier: input.serviceTier === "default" ? null : input.serviceTier }
      : {}),
  };
}

/** No skill has this path: Codex selects nothing, and no longer looks for the name in the text. */
const NO_SKILL_PATH = "bycoda-not-a-skill";

/**
 * App-server accepts image inputs, but documents need a path in text. Every Codex turn uses this
 * function, because it also stops what outside text mentions.
 */
export function codexInput(
  prompt: string | undefined,
  attachments: Attachment[] = [],
  skills?: ReadonlyMap<string, string>,
  skillText?: string,
): Array<Record<string, unknown>> {
  const input: Array<Record<string, unknown>> = [];
  const text = promptText(prompt ?? "", attachments);
  // Composers type every skill as `/name`; Codex reads only `$name`.
  const ownerText = codexDollarSkills(skillText ?? text, new Set(skills?.keys()));
  const owned = new Set(codexSkillMentions(ownerText, skills));
  const body = codexDollarSkills(text, owned);
  if (body) input.push({ type: "text", text: body });
  // The text keeps its `$name`; the structured item tells Codex which file. A name the owner
  // typed but the prompt no longer has (a skill group the Host listed instead) loads nothing.
  const sent = new Set(codexSkillMentions(body, skills));
  for (const name of owned) {
    if (sent.has(name)) input.push({ type: "skill", name, path: skills!.get(name) });
  }
  for (const file of attachments) {
    if (isVisionImage(file.mimeType)) {
      input.push(
        file.data
          ? {
              type: "image",
              url: `data:${normalizeImageMime(file.mimeType)};base64,${file.data}`,
            }
          : { type: "localImage", path: attachmentPath(file) },
      );
    } else {
      input.push({ type: "text", text: attachmentPathText(file) });
    }
  }
  // Codex scans every text above, also code and quotes.
  const texts: string[] = [];
  for (const item of input) {
    if (item.type !== "text" || typeof item.text !== "string") continue;
    item.text = withoutOutsideCodexLinks(item.text, ownerText);
    texts.push(item.text as string);
  }
  for (const name of outsideCodexNames(texts, ownerText))
    input.push({ type: "skill", name, path: NO_SKILL_PATH });
  return input;
}

/**
 * `/name` to `$name` for the given skill names. Codex runs only a leading `/goal` as a command
 * (`providerCommand`), so every other `/name`, also at the start, can be a skill.
 */
function codexDollarSkills(text: string, names: ReadonlySet<string>): string {
  if (!names.size) return text;
  const lead = text.length - text.trimStart().length;
  let out = "";
  let cursor = 0;
  for (const match of text.matchAll(SLASH_MENTION_RE)) {
    const name = match[2]!;
    const start = match.index! + match[1]!.length;
    if (
      !names.has(name) ||
      // Same rules as the composer: never in code, quotes or after a `:`.
      !slashTokenAt(text, start + 1 + name.length, true) ||
      (start === lead && name === "goal")
    )
      continue;
    out += `${text.slice(cursor, start)}$`;
    cursor = start + 1;
  }
  return out + text.slice(cursor);
}

const SLASH_MENTION_RE = /(^|\s)\/([A-Za-z0-9][A-Za-z0-9_.:-]*)(?=\s|$)/g;

const SKILL_MENTION_RE = /(^|\s)\$([A-Za-z0-9][A-Za-z0-9_.:-]*)(?=\s|$)/g;

/** Names in `$name` mentions that Codex listed as skills for this thread. */
export function codexSkillMentions(
  text: string,
  skills: ReadonlyMap<string, string> | undefined,
): string[] {
  if (!skills || skills.size === 0) return [];
  const found = new Set<string>();
  for (const match of text.matchAll(SKILL_MENTION_RE)) {
    const name = match[2]!;
    const end = match.index! + match[0].length;
    if (skills.has(name) && dollarTokenAt(text, end)) found.add(name);
  }
  return [...found];
}

/** Enabled skills from a `skills/list` response, with their SKILL.md paths. */
export function codexSkillsFromList(
  response: unknown,
): Array<{ name: string; description: string; path: string }> {
  const out = new Map<string, { name: string; description: string; path: string }>();
  for (const skill of codexSkillStatesFromList(response)) {
    if (skill.enabled && !out.has(skill.name))
      out.set(skill.name, { name: skill.name, description: skill.description, path: skill.path });
  }
  return [...out.values()];
}

/**
 * The owner's `~/.codex/skills` for a profile with its own CODEX_HOME. Every profile reads
 * `.agents/skills` and carries its own system skills.
 */
export function codexSharedSkillRoots(
  input: Pick<HarnessSessionInput, "providerAccountId" | "installedSkills">,
): string[] {
  if (!input.providerAccountId || input.providerAccountId === "default") return [];
  const roots = (input.installedSkills ?? [])
    .filter((skill) => skill.source === "codex" && skill.scope === "user")
    .map((skill) => /^(.*)[\\/][^\\/]+[\\/]skill\.md$/i.exec(skill.path)?.[1] ?? "")
    .filter((root) => root && !/[\\/]\.system$/.test(root));
  return [...new Set(roots)];
}

export function codexSkillStatesFromList(
  response: unknown,
): Array<{ name: string; description: string; path: string; enabled: boolean }> {
  const out: Array<{ name: string; description: string; path: string; enabled: boolean }> = [];
  const entries = asRecord(response)?.data;
  for (const entry of Array.isArray(entries) ? entries : []) {
    const skills = asRecord(entry)?.skills;
    for (const raw of Array.isArray(skills) ? skills : []) {
      const skill = asRecord(raw);
      const name = stringField(skill, "name");
      const path = stringField(skill, "path");
      if (!name || !path) continue;
      out.push({
        name,
        path,
        enabled: skill?.enabled !== false,
        description:
          stringField(asRecord(skill?.interface), "shortDescription") ??
          stringField(skill, "shortDescription") ??
          stringField(skill, "description") ??
          "",
      });
    }
  }
  return out;
}

export function isRecoverableThreadResumeError(error: unknown): boolean {
  const message = errorText(error).toLowerCase();
  if (!message.includes("thread")) return false;
  return [
    "not found",
    "unknown thread",
    "no such thread",
    "does not exist",
    "missing thread",
    "thread id",
  ].some((snippet) => message.includes(snippet));
}

export function stringField(
  rec: Record<string, unknown> | null | undefined,
  key: string,
): string | undefined {
  if (!rec) return undefined;
  const value = rec[key];
  return typeof value === "string" && value.trim() ? value : undefined;
}

/**
 * Where a Codex item records the commands it parsed out of a script. The live
 * app-server protocol spells it `commandActions`; older rollout files on disk
 * used `parsed_cmd`/`parsedCmd`, and an item replayed from one still carries
 * those, so every spelling is read.
 */
const PARSED_COMMAND_KEYS = ["commandActions", "parsed_cmd", "parsedCmd"] as const;

/** The action's own text. `command` is the protocol's, `cmd` the rollout files'. */
const PARSED_COMMAND_FIELDS = ["command", "cmd"] as const;

/**
 * The command a Codex `commandExecution` item ran. The app-server sends a plain
 * string, but a shell launcher can also reach us as argv
 * (`["/bin/zsh","-lc","rg --files"]`), which `stringField` silently drops, so
 * the argv shape is unwrapped too. The parsed actions are the last fallback.
 */
export function codexCommandText(
  item: Record<string, unknown> | null | undefined,
): string | undefined {
  if (!item) return undefined;
  const command = item.command;
  if (typeof command === "string" && command.trim()) return command.trim();
  if (Array.isArray(command)) {
    const parts = command.filter(
      (part): part is string => typeof part === "string" && !!part.trim(),
    );
    // The script is one argv element that keeps its own spaces. Match command
    // flags for the launcher; other options may also contain "c".
    const launcher = parts[0]
      ?.replace(/^(['"])(.*)\1$/, "$2")
      .replace(/\\/g, "/")
      .split("/")
      .pop()
      ?.toLowerCase();
    const posixShell = ["sh", "bash", "zsh", "dash", "ksh"].includes(launcher ?? "");
    const powerShell = ["pwsh", "pwsh.exe", "powershell", "powershell.exe"].includes(
      launcher ?? "",
    );
    const cmd = launcher === "cmd" || launcher === "cmd.exe";
    let flag = -1;
    for (let index = 1; index < parts.length - 1; index += 1) {
      const part = parts[index];
      if (powerShell && /^-(?:file|f)$/i.test(part)) break;
      if (
        (posixShell &&
          (part.toLowerCase() === "--command" || /^-[A-Za-z]*c[A-Za-z]*$/.test(part))) ||
        (powerShell && /^-(?:command|c)$/i.test(part)) ||
        (cmd && /^\/c$/i.test(part))
      ) {
        flag = index;
        break;
      }
    }
    if (flag > 0 && parts.length > flag + 1) return parts[flag + 1].trim();
    if (parts.length) return parts.join(" ").trim();
  }
  for (const key of PARSED_COMMAND_KEYS) {
    const actions = item[key];
    if (!Array.isArray(actions)) continue;
    for (const raw of actions) {
      const action = asRecord(raw);
      for (const field of PARSED_COMMAND_FIELDS) {
        const found = stringField(action, field);
        if (found) return found;
      }
    }
  }
  return undefined;
}

function numberField(rec: Record<string, unknown> | null | undefined, key: string): number {
  const value = rec?.[key];
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

export type CodexApprovalKind = "command" | "file-change" | "permissions";

export type CodexApprovalDecisionWire = "accept" | "acceptForSession" | "decline" | "cancel";

export function toCodexApprovalDecision(
  decision: "allow" | "deny",
  kind: CodexApprovalKind,
): CodexApprovalDecisionWire {
  if (decision === "deny") return "decline";
  // Prefer one-shot accept; session-scoped grants can be added later.
  void kind;
  return "accept";
}

export type MappedCodexNotification = {
  events: HarnessEvent[];
  /** Provider diagnostics for debug logs, excluded from the transcript. */
  diagnostic?: string;
  /** When set, the active turn finished. */
  turnCompleted?: {
    status: "completed" | "failed" | "interrupted" | "cancelled";
    error?: string;
  };
  activeTurnId?: string | null;
  /** Codex refused the turn because the account's usage limit is spent. */
  usageLimited?: boolean;
  /** A sparse `account/rateLimits/updated` snapshot. */
  rateLimits?: Record<string, unknown>;
};

export interface CodexTurnUsageState {
  baseline?: Record<string, number>;
}

/**
 * Running command output, owned per command item id. Codex streams raw chunks;
 * the shared layer replaces `tool.updated.detail`, so the provider sends the
 * accumulated tail instead of each chunk. Entries are removed when the item
 * completes and when the turn ends.
 */
export type CodexCommandOutputState = Map<string, { text: string; truncated: boolean }>;

function appendCommandOutput(
  state: CodexCommandOutputState,
  itemId: string,
  delta: string,
): { text: string; truncated: boolean } {
  const prev = state.get(itemId);
  let text = (prev?.text ?? "") + delta;
  let truncated = prev?.truncated ?? false;
  // Keep the tail: the latest lines matter while a command runs. Whitespace and
  // repeated characters are kept verbatim; the shared layer trims for display.
  if (text.length > MAX_TOOL_DETAIL_CHARS) {
    text = text.slice(text.length - MAX_TOOL_DETAIL_CHARS);
    truncated = true;
  }
  const next = { text, truncated };
  state.set(itemId, next);
  return next;
}

/**
 * Translate a Codex app-server notification into Bycoda HarnessEvents.
 * Unknown methods return empty events (non-fatal).
 */
export function mapCodexNotification(
  method: string,
  params: unknown,
  turnUsage?: CodexTurnUsageState,
  commandOutput?: CodexCommandOutputState,
): MappedCodexNotification {
  const rec = asRecord(params);
  if (!rec) return { events: [] };

  if (method === "item/agentMessage/delta") {
    const delta = streamTextDelta(rec.delta);
    if (!delta) return { events: [] };
    return { events: [{ type: "message.delta", text: delta }] };
  }

  if (method === "item/reasoning/summaryPartAdded") {
    // The completed item joins summary parts with "\n"; stream the same
    // separator so the completion snapshot reconciles instead of repeating.
    const index = typeof rec.summaryIndex === "number" ? rec.summaryIndex : 0;
    if (index <= 0) return { events: [] };
    return { events: [{ type: "reasoning.delta", text: "\n" }] };
  }

  if (method === "item/reasoning/summaryTextDelta") {
    const delta = streamTextDelta(rec.delta);
    if (!delta) return { events: [] };
    return { events: [{ type: "reasoning.delta", text: delta }] };
  }

  if (method === "item/reasoning/textDelta") {
    const delta = streamTextDelta(rec.delta);
    if (!delta) return { events: [] };
    return { events: [{ type: "reasoning.delta", text: delta }] };
  }

  if (method === "item/plan/delta") {
    const delta = streamTextDelta(rec.delta);
    if (!delta) return { events: [] };
    return {
      events: [
        {
          type: "plan",
          text: delta,
          key: stringField(rec, "itemId"),
          append: true,
          streaming: true,
        },
      ],
    };
  }

  if (method === "turn/plan/updated") {
    const plan = rec.plan;
    if (!Array.isArray(plan)) return { events: [] };
    const items = plan.flatMap((step): TaskListItem[] => {
      const row = asRecord(step);
      const body = stringField(row, "step") ?? "";
      if (!body) return [];
      return [
        {
          text: body,
          status: normalizeTaskListStatus(stringField(row, "status")),
        },
      ];
    });
    const key = stringField(rec, "turnId");
    const explanation = stringField(rec, "explanation");
    return {
      events: [
        {
          type: "tasks.updated",
          items,
          ...(key ? { key } : {}),
          ...(explanation ? { explanation } : {}),
        },
      ],
    };
  }

  if (method === "item/started" || method === "item/completed") {
    // The completed item carries the aggregate (or none); either way the
    // running accumulator for this call is finished.
    if (method === "item/completed") {
      const doneId = stringField(asRecord(rec.item), "id");
      if (doneId) commandOutput?.delete(doneId);
    }
    return mapItemLifecycle(method, rec);
  }

  if (method === "item/commandExecution/outputDelta") {
    const itemId = stringField(rec, "itemId") ?? "";
    const delta = streamTextDelta(rec.delta);
    if (!itemId || !delta) return { events: [] };
    // Without an owner (subagent mirroring) fall back to the raw chunk.
    const acc = commandOutput ? appendCommandOutput(commandOutput, itemId, delta) : undefined;
    return {
      events: [
        {
          type: "tool.updated",
          callId: itemId,
          kind: "execute",
          detail: acc ? acc.text : delta,
          ...(acc?.truncated ? { detailTruncated: true } : {}),
          status: "in_progress",
        },
      ],
    };
  }

  if (method === "item/fileChange/patchUpdated") {
    return mapFileChangePatch(rec);
  }

  if (method === "thread/tokenUsage/updated") {
    return mapTokenUsage(rec, turnUsage);
  }

  if (method === "turn/started") {
    const turn = asRecord(rec.turn);
    const turnId = stringField(turn, "id");
    return {
      events: [],
      ...(turnId ? { activeTurnId: turnId } : {}),
    };
  }

  if (method === "turn/completed" || method === "turn/aborted") {
    commandOutput?.clear();
    return mapTurnTerminal(method, rec);
  }

  if (method === "error") {
    const errorObj = asRecord(rec.error);
    const message =
      stringField(errorObj, "message") ?? stringField(rec, "message") ?? "Codex error";
    const willRetry = rec.willRetry === true;
    if (willRetry) {
      return {
        events: [
          {
            type: "status",
            key: "provider-retry",
            text: message,
            ...retryAtField(parseRetryAt(message, Date.now())),
          },
        ],
        diagnostic: message,
      };
    }
    return {
      events: [{ type: "session.error", message }],
      ...(isUsageLimitError(errorObj) ? { usageLimited: true } : {}),
    };
  }

  if (method === "account/rateLimits/updated") {
    const rateLimits = asRecord(rec.rateLimits);
    return { events: [], ...(rateLimits ? { rateLimits } : {}) };
  }

  if (method === "configWarning" || method === "warning") {
    const message =
      stringField(rec, "summary") ?? stringField(rec, "message") ?? stringField(rec, "details");
    if (!message) return { events: [] };
    // Runtime warnings have no structured code. Match only Codex's known
    // transport fallback notice; configuration and other warnings stay visible.
    if (
      method === "warning" &&
      /^Falling back from WebSockets to HTTPS transport(?:[.:]|$)/.test(message.trimStart())
    ) {
      return { events: [], diagnostic: message };
    }
    return { events: [{ type: "status", text: message }] };
  }

  return { events: [] };
}

/** Codex thread items Bycoda already renders elsewhere or that are internal metadata. */
const SILENT_ITEM_TYPES = new Set(["userMessage", "enteredReviewMode"]);

/**
 * Codex reports both `last` (the most recent request) and `total` (cumulative
 * thread spend). Only `last` describes the context window — `total` keeps
 * climbing across compactions and would run past 100%.
 */
function mapTokenUsage(
  rec: Record<string, unknown>,
  turnUsage?: CodexTurnUsageState,
): MappedCodexNotification {
  const usage = asRecord(rec.tokenUsage);
  const last = asRecord(usage?.last);
  if (!last) return { events: [] };
  const used = numberField(last, "totalTokens");
  const window = numberField(usage, "modelContextWindow");
  let accounting = last;
  const total = asRecord(usage?.total);
  // Context uses `last`; turn spend uses the cumulative difference. Infer the
  // first baseline from total - last so resumed threads exclude older turns.
  // Repeated cumulative snapshots must not count the same request twice.
  if (turnUsage && total && "inputTokens" in total && "inputTokens" in last) {
    const fields = [
      "inputTokens",
      "outputTokens",
      "reasoningOutputTokens",
      "cachedInputTokens",
      "cacheWriteInputTokens",
    ];
    const decreased =
      turnUsage.baseline !== undefined &&
      fields.some(
        (key) => key in total && numberField(total, key) < (turnUsage.baseline?.[key] ?? 0),
      );
    if (!turnUsage.baseline || decreased) {
      turnUsage.baseline = Object.fromEntries(
        fields.map((key) => [key, numberField(total, key) - numberField(last, key)]),
      );
    }
    accounting = decreased
      ? last
      : Object.fromEntries(
          fields
            .filter((key) => key in total)
            .map((key) => [
              key,
              Math.max(0, numberField(total, key) - (turnUsage.baseline?.[key] ?? 0)),
            ]),
        );
  }
  const inputTokens = numberField(accounting, "inputTokens");
  const cacheReadTokens = numberField(accounting, "cachedInputTokens");
  const cacheWriteTokens = numberField(accounting, "cacheWriteInputTokens");
  const outputTokens = numberField(accounting, "outputTokens");
  const reasoningTokens = numberField(accounting, "reasoningOutputTokens");
  const cacheReported = "cachedInputTokens" in accounting || "cacheWriteInputTokens" in accounting;
  // Codex counts cache reads and writes inside inputTokens, so inputTokens is the full denominator.
  const clampedCacheRead = Math.min(inputTokens, cacheReadTokens);
  const clampedReasoning =
    "outputTokens" in accounting ? Math.min(outputTokens, reasoningTokens) : reasoningTokens;
  const metrics: TurnMetrics = {
    ...("inputTokens" in accounting ? { inputTokens } : {}),
    ...("outputTokens" in accounting ? { outputTokens } : {}),
    ...("reasoningOutputTokens" in accounting ? { reasoningTokens: clampedReasoning } : {}),
    ...("cachedInputTokens" in accounting ? { cacheReadTokens: clampedCacheRead } : {}),
    ...("cacheWriteInputTokens" in accounting ? { cacheWriteTokens } : {}),
    ...(cacheReported && inputTokens > 0
      ? {
          cacheHitPercent: (clampedCacheRead / inputTokens) * 100,
        }
      : {}),
  };
  const hasMetrics = Object.keys(metrics).length > 0;
  if (!used && !window && !hasMetrics) return { events: [] };
  return {
    events: [
      ...(used || window
        ? [
            {
              type: "context" as const,
              ...(used > 0 ? { used } : {}),
              ...(window > 0 ? { window } : {}),
            },
          ]
        : []),
      ...(hasMetrics ? [{ type: "turn.metrics" as const, ...metrics }] : []),
    ],
  };
}

function mapTurnTerminal(method: string, rec: Record<string, unknown>): MappedCodexNotification {
  const turn = asRecord(rec.turn);
  const statusRaw =
    stringField(turn, "status") ?? (method === "turn/aborted" ? "interrupted" : "completed");
  const errorObj = asRecord(turn?.error);
  const error = stringField(errorObj, "message");
  const status =
    statusRaw === "failed"
      ? "failed"
      : statusRaw === "interrupted" || statusRaw === "cancelled"
        ? statusRaw === "cancelled"
          ? "cancelled"
          : "interrupted"
        : "completed";
  const events: HarnessEvent[] = [{ type: "message.completed" }, { type: "reasoning.completed" }];
  if (status === "failed" && error) {
    events.push({ type: "session.error", message: error });
  } else if (status === "failed") {
    events.push({ type: "session.error", message: t("Codex turn failed.") });
  }
  return {
    events,
    turnCompleted: { status, ...(error ? { error } : {}) },
    activeTurnId: null,
    ...(status === "failed" && isUsageLimitError(errorObj) ? { usageLimited: true } : {}),
  };
}

function isUsageLimitError(error: Record<string, unknown> | null): boolean {
  return error?.codexErrorInfo === "usageLimitExceeded";
}

function imageAspectRatio(item: Record<string, unknown>): number | undefined {
  const ratio = stringField(item, "aspectRatio")?.trim();
  const size = stringField(item, "size")?.trim();
  const dimensions =
    ratio?.match(/^([1-9]\d{0,4})\s*[:/]\s*([1-9]\d{0,4})$/) ??
    size?.match(/^([1-9]\d{0,4})\s*[x×]\s*([1-9]\d{0,4})$/i);
  return dimensions ? Number(dimensions[1]) / Number(dimensions[2]) : undefined;
}

function mapItemLifecycle(method: string, rec: Record<string, unknown>): MappedCodexNotification {
  const item = asRecord(rec.item);
  if (!item) return { events: [] };
  const callId = stringField(item, "id") ?? "";
  if (!callId) return { events: [] };
  const itemType = stringField(item, "type") ?? "";
  const completed = method === "item/completed";

  // Codex brackets a compaction with started/completed items: one row follows it.
  if (itemType === "contextCompaction") {
    return {
      events: [
        completed
          ? { type: "status", key: COMPACTION_STATUS_KEY, running: false, text: compactedText() }
          : { type: "status", key: COMPACTION_STATUS_KEY, running: true, text: compactingText() },
      ],
    };
  }

  if (SILENT_ITEM_TYPES.has(itemType)) {
    return { events: [] };
  }

  if (itemType === "exitedReviewMode" && completed) {
    const review = stringField(item, "review");
    if (review) {
      return {
        events: [{ type: "message.delta", text: review }, { type: "message.completed" }],
      };
    }
    return { events: [] };
  }

  if (itemType === "agentMessage") {
    // Prefer deltas; completed agent messages may carry full text for
    // non-streaming. A turn can still run after this item — Codex often
    // emits a short message, then tools, then another message — so this
    // must not be treated as turn completion.
    if (completed) {
      const text = streamTextDelta(item.text);
      const events: HarnessEvent[] = [];
      if (text) events.push({ type: "message.delta", text });
      // Some completions omit the snapshot after streaming all the text.
      // Still close this message so the next item starts a separate block.
      events.push({ type: "message.completed" });
      return { events };
    }
    return { events: [] };
  }

  if (itemType === "imageGeneration") {
    if (!completed) {
      const aspectRatio = imageAspectRatio(item);
      return {
        events: [
          {
            type: "image.generationStarted",
            itemId: callId,
            ...(aspectRatio === undefined ? {} : { aspectRatio }),
          },
        ],
      };
    }
    const result = stringField(item, "result")?.trim();
    const status = stringField(item, "status");
    const stopped = status === "cancelled" || status === "interrupted" || status === "stopped";
    if (stopped || status === "failed" || !result) {
      return {
        events: [
          { type: "image.generationEnded", itemId: callId, status: stopped ? "stopped" : "failed" },
        ],
      };
    }
    const prompt = stringField(item, "revisedPrompt")?.trim();
    return {
      events: [
        {
          type: "image.generated",
          itemId: callId,
          data: result,
          name: "generated-image",
          ...(prompt ? { alt: prompt } : {}),
        },
      ],
    };
  }

  if (itemType === "reasoning") {
    if (completed) {
      const summary = item.summary;
      if (Array.isArray(summary)) {
        const text = summary
          .map((part) => {
            if (typeof part === "string") return part;
            const row = asRecord(part);
            return stringField(row, "text") ?? "";
          })
          .filter(Boolean)
          .join("\n");
        if (text) {
          return {
            events: [{ type: "reasoning.delta", text }, { type: "reasoning.completed" }],
          };
        }
      }
      return { events: [{ type: "reasoning.completed" }] };
    }
    return { events: [] };
  }

  if (itemType === "plan") {
    const text = stringField(item, "text");
    if (text) {
      return {
        events: [
          {
            type: "plan",
            text,
            key: stringField(item, "id"),
            streaming: false,
          },
        ],
      };
    }
    return { events: [] };
  }

  const mapped = mapToolItem(item, itemType, completed);
  return mapped ? { events: [mapped] } : { events: [] };
}

function mapToolItem(
  item: Record<string, unknown>,
  itemType: string,
  completed: boolean,
): HarnessEvent | null {
  const callId = stringField(item, "id") ?? "";
  if (!callId) return null;

  if (itemType === "commandExecution") {
    const command = codexCommandText(item) ?? "Shell";
    const status = mapItemStatus(stringField(item, "status"), completed);
    const output = stringField(item, "aggregatedOutput") ?? stringField(item, "output");
    const presentation = codexCommandPresentation(item, command);
    const eventType = completed ? "tool.updated" : "tool.started";
    if (eventType === "tool.started") {
      return {
        type: "tool.started",
        callId,
        title: presentation.title,
        kind: "execute",
        status,
        preview: presentation.preview,
      };
    }
    return {
      type: "tool.updated",
      callId,
      title: presentation.title,
      kind: "execute",
      status,
      ...(output ? { detail: output } : {}),
      preview: presentation.preview,
    };
  }

  if (itemType === "fileChange") {
    return mapFileChangeItem(item, callId, completed);
  }

  if (itemType === "webSearch" || itemType === "web_search" || itemType === "web_search_call") {
    const { query, sources } = codexWebSearchFields(item);
    const status = mapItemStatus(stringField(item, "status"), completed);
    const preview: ToolPreview = {
      kind: "search",
      title: "webSearch",
      query,
      ...(sources.length ? { sources } : {}),
    };
    const title = composeToolTitle({
      kind: "search",
      title: query,
      query,
      previewKind: "search",
    });
    if (!completed) {
      return {
        type: "tool.started",
        callId,
        title,
        kind: "search",
        status,
        preview,
      };
    }
    return {
      type: "tool.updated",
      callId,
      title,
      kind: "search",
      status,
      preview,
    };
  }

  if (itemType === "mcpToolCall") {
    const server = stringField(item, "server") ?? "mcp";
    const tool = stringField(item, "tool") ?? "tool";
    const name = `${server}:${tool}`;
    const status = mapItemStatus(stringField(item, "status"), completed);
    const args = item.arguments;
    const hub = bycodaHubTarget(name, args);
    const title = hub ? titleFromToolInput(name, "other", args as Record<string, unknown>) : name;
    const preview =
      extractToolPreview(
        { kind: "other", title: name, rawInput: args },
        { kind: "other", title: name, rawInput: args },
      ) ?? undefined;
    if (!completed) {
      return {
        type: "tool.started",
        callId,
        title,
        kind: "other",
        status,
        preview,
      };
    }
    return {
      type: "tool.updated",
      callId,
      title,
      kind: "other",
      status,
      preview,
      ...mcpResultDetail(item),
    };
  }

  if (itemType === "subAgentActivity") {
    return mapSubAgentActivity(item, callId, completed);
  }

  if (itemType === "collabAgentToolCall") {
    return mapCollabAgentToolCall(item, callId, completed);
  }

  // Unknown item types are ignored; Codex may add new internal kinds over time.
  void item;
  void completed;
  return null;
}

/** Prefer Codex's own best-effort command parsing, then our legacy fallback. */
export function codexCommandPresentation(
  item: Record<string, unknown>,
  command: string,
): { title: string; preview?: ToolPreview } {
  const cwd = stringField(item, "cwd");
  const actions = Array.isArray(item.commandActions)
    ? item.commandActions.flatMap((value) => {
        const action = asRecord(value);
        return action ? [action] : [];
      })
    : [];

  // The last meaningful stage usually describes the pipeline's visible goal
  // (`cat file | grep term` is a Find), while unknown filters are ignored.
  for (let index = actions.length - 1; index >= 0; index -= 1) {
    const action = actions[index];
    const type = stringField(action, "type");
    const path = stringField(action, "path");
    const shownPath = path ? displayPath(path, cwd) : undefined;
    if (type === "search") {
      const query = stringField(action, "query");
      if (!query) continue;
      return {
        title: `Find ${query}`,
        preview: shellCommandPreview(command, path, query),
      };
    }
    if (type === "read" && path) {
      return {
        title: `Read ${shownPath}`,
        preview: shellCommandPreview(command, path),
      };
    }
    if (type === "listFiles") {
      // The reported "Shell" row: a path-less listing (`rg --files -g AGENTS.md`)
      // made this derive a bare "List", and `composeToolTitle` collapses that
      // weak title to "Shell" because no path is left to show. Fall through so
      // the command itself — or the intent inferred from it — becomes the label.
      if (!shownPath) continue;
      return {
        title: `List ${shownPath}`,
        preview: shellCommandPreview(command, path),
      };
    }
  }

  const inferred = inferShellIntent(command);
  if (inferred) {
    const path = inferred.path;
    const shownPath = path ? displayPath(path, cwd) : undefined;
    const title = formatShellIntent(inferred, shownPath, inferred.query);
    if (title) {
      return {
        title,
        preview: shellCommandPreview(command, path, inferred.query, inferred.startLine),
      };
    }
  }
  // `ls` with no path derives a bare "List", which the activity stack treats as
  // an empty placeholder. The command itself is the honest label.
  return {
    title: command,
    preview: shellCommandPreview(command),
  };
}

function shellCommandPreview(
  command: string,
  path?: string,
  query?: string,
  startLine?: number,
): ToolPreview {
  return {
    kind: "shell",
    title: command,
    inspection: retainToolInspection("command", command),
    ...(path
      ? {
          path,
          fileName: path
            .replace(/[/\\]+$/, "")
            .split(/[/\\]/)
            .pop(),
        }
      : {}),
    ...(query ? { query } : {}),
    ...(startLine ? { startLine } : {}),
  };
}

function mapSubAgentActivity(
  item: Record<string, unknown>,
  callId: string,
  completed: boolean,
): HarnessEvent | null {
  const kind = (stringField(item, "kind") ?? "").toLowerCase();
  const path = stringField(item, "agentPath") ?? stringField(item, "agent_path");
  const segments = path?.split(/[/\\]/).filter(Boolean) ?? [];
  // `/root` is the parent turn itself (a child messaged it), never a row it waits on.
  if (segments.length === 1 && segments[0] === "root") return null;
  const leaf = segments[segments.length - 1];
  const title = leaf ? `${formatAgentType(leaf)} subagent` : "Subagent";
  if (kind === "completed") {
    return { type: "tool.updated", callId, title, kind: "agent", status: "completed" };
  }
  if (kind === "interrupted") {
    return {
      type: "tool.updated",
      callId,
      title,
      kind: "agent",
      status: "failed",
      detail: "Subagent interrupted.",
    };
  }
  if (kind === "interacted") {
    return {
      type: completed ? "tool.updated" : "tool.started",
      callId,
      title,
      kind: "agent",
      status: "in_progress",
    };
  }
  // `started` items are completion-only in app-server v2: the spawn finished,
  // but the child agent is still running.
  return {
    type: "tool.started",
    callId,
    title,
    kind: "agent",
    status: "in_progress",
  };
}

/** Current app-server v2 representation for spawn/send/wait/close calls. */
function mapCollabAgentToolCall(
  item: Record<string, unknown>,
  callId: string,
  completed: boolean,
): HarnessEvent {
  const tool = stringField(item, "tool") ?? "";
  const rawReceivers = item.receiverThreadIds ?? item.receiver_thread_ids;
  const receivers = Array.isArray(rawReceivers)
    ? rawReceivers.filter((value): value is string => typeof value === "string" && !!value)
    : [];
  const fallbackTitle =
    tool === "spawnAgent"
      ? "Spawn subagent"
      : tool === "sendInput"
        ? "Message subagent"
        : tool === "resumeAgent"
          ? "Resume subagent"
          : tool === "wait"
            ? receivers.length > 1
              ? `Wait for ${receivers.length} subagents`
              : "Wait for subagent"
            : tool === "closeAgent"
              ? "Close subagent"
              : "Subagent";
  // A spawn's brief is the only name the agent gets. Its first line is what
  // the model wrote the run for, so "Spawn subagent" is a last resort.
  const brief = agentBrief(item);
  const title = tool === "spawnAgent" && brief ? brief : fallbackTitle;
  const detail = collabAgentFailureDetail(item);
  const failed = stringField(item, "status") === "failed" || !!detail;
  // Spawning or resuming an agent is that agent's row. Waiting on one,
  // messaging it and closing it are bookkeeping against a row that already
  // exists — given their own agent rows they read as extra subagents that
  // never do anything.
  const spawns = tool === "spawnAgent" || tool === "resumeAgent";
  // Completing a spawn means the call returned, not that the agent it started
  // has finished — the child runs on its own thread for as long as it needs.
  // Only its reported state settles the row, so a running agent is never
  // captioned as done.
  const settled = completed && (!spawns || failed);
  return {
    type: completed ? "tool.updated" : "tool.started",
    callId,
    title,
    kind: spawns ? "agent" : "other",
    ...(spawns && stringField(item, "model") ? { agentModel: stringField(item, "model") } : {}),
    ...(spawns && stringField(item, "prompt") ? { agentPrompt: stringField(item, "prompt") } : {}),
    status: settled ? (failed ? "failed" : "completed") : "in_progress",
    ...(detail ? { detail } : {}),
  };
}

const TERMINAL_AGENT_STATES = new Set([
  "completed",
  "complete",
  "done",
  "finished",
  "errored",
  "error",
  "failed",
  "notfound",
  "not_found",
  "closed",
  "shutdown",
  "interrupted",
  "stopped",
  "cancelled",
  "canceled",
]);

const FAILED_AGENT_STATES = new Set([
  "errored",
  "error",
  "failed",
  "notfound",
  "not_found",
  "interrupted",
]);

const INTERRUPTED_AGENT_STATES = new Set([
  "shutdown",
  "closed",
  "stopped",
  "cancelled",
  "canceled",
]);

/**
 * Per-agent state a collab item reports, keyed by child thread. This is what
 * actually settles a spawned agent's row: the spawn call returns long before
 * the agent it started is finished.
 */
export function codexSubagentStates(
  item: Record<string, unknown>,
): Array<{ threadId: string; status: string; message?: string }> {
  const states = asRecord(item.agentsStates) ?? asRecord(item.agents_states);
  return Object.entries(states ?? {}).flatMap(([threadId, value]) => {
    const state = asRecord(value);
    const status = (stringField(state, "status") ?? "").toLowerCase();
    if (!threadId || !TERMINAL_AGENT_STATES.has(status)) return [];
    const message = stringField(state, "message")?.trim();
    return [
      {
        threadId,
        status: FAILED_AGENT_STATES.has(status)
          ? "failed"
          : INTERRUPTED_AGENT_STATES.has(status)
            ? "interrupted"
            : "completed",
        ...(message ? { message } : {}),
      },
    ];
  });
}

/**
 * Thread ids a collab item ties to an agent row, so the child thread's own
 * notifications can be mirrored back onto it. Codex runs each subagent as a
 * separate thread on the same connection.
 */
export function codexSubagentThreadIds(item: Record<string, unknown>): string[] {
  const ids = new Set<string>();
  for (const key of ["agentThreadId", "agent_thread_id"]) {
    const value = stringField(item, key);
    if (value) ids.add(value);
  }
  const receivers = item.receiverThreadIds ?? item.receiver_thread_ids;
  if (Array.isArray(receivers)) {
    for (const value of receivers) {
      if (typeof value === "string" && value) ids.add(value);
    }
  }
  const states = asRecord(item.agentsStates) ?? asRecord(item.agents_states);
  for (const key of Object.keys(states ?? {})) {
    if (key) ids.add(key);
  }
  return [...ids];
}

/**
 * A child thread's own notification, mirrored onto the agent row that spawned
 * it. Only settled items are mirrored: the deltas that stream inside a child
 * thread carry no item identity, so they cannot be merged onto a step without
 * stacking the same sentence up again on every chunk.
 */
export function mapCodexSubagentSteps(
  callId: string,
  method: string,
  params: unknown,
): HarnessEvent[] {
  if (method === "thread/started") {
    const model = stringField(asRecord(asRecord(params)?.thread), "model");
    return model ? [{ type: "tool.updated", callId, kind: "agent", agentModel: model }] : [];
  }
  if (method !== "item/started" && method !== "item/completed") return [];
  const rec = asRecord(params);
  const item = asRecord(rec?.item);
  const itemId = stringField(item, "id");
  if (!rec || !itemId) return [];
  return mapCodexNotification(method, params).events.flatMap((event): HarnessEvent[] => {
    if (event.type === "tool.started" || event.type === "tool.updated") {
      // A failure is shown open from `detail`; a settled result rides as
      // `output`, which the shared layer caps and budgets per run.
      const failed = event.type === "tool.updated" && event.status === "failed";
      const detail = failed ? event.detail : undefined;
      const output = event.type === "tool.updated" && !failed ? event.detail : undefined;
      return [
        {
          type: "agent.step",
          callId,
          stepId: event.callId,
          kind: "tool",
          text: event.title ?? "",
          ...(event.kind ? { toolKind: event.kind } : {}),
          ...(event.status ? { status: event.status } : {}),
          ...(detail ? { detail } : {}),
          ...(output ? { output } : {}),
          ...(event.preview ? { preview: event.preview } : {}),
        },
      ];
    }
    if (event.type === "message.delta") {
      return [
        {
          type: "agent.step",
          callId,
          stepId: `${itemId}:text`,
          kind: "message",
          text: event.text,
        },
      ];
    }
    if (event.type === "reasoning.delta") {
      return [
        {
          type: "agent.step",
          callId,
          stepId: `${itemId}:reasoning`,
          kind: "reasoning",
          text: event.text,
        },
      ];
    }
    return [];
  });
}

/** The first line of a spawn's prompt, short enough to sit on a row. */
function agentBrief(item: Record<string, unknown>): string | undefined {
  const path = stringField(item, "agentPath") ?? stringField(item, "agent_path");
  const leaf = path?.split(/[/\\]/).filter(Boolean).pop();
  if (leaf) return `${formatAgentType(leaf)} subagent`;
  const prompt = stringField(item, "prompt");
  const line = prompt
    ?.split("\n")
    .map((part) => part.trim())
    .find(Boolean);
  if (!line) return undefined;
  return line.length <= 160 ? line : `${line.slice(0, 159)}\u2026`;
}

function collabAgentFailureDetail(item: Record<string, unknown>): string | undefined {
  const states = asRecord(item.agentsStates) ?? asRecord(item.agents_states);
  const errors = Object.values(states ?? {}).flatMap((value) => {
    const state = asRecord(value);
    const status = (stringField(state, "status") ?? "").toLowerCase();
    if (status !== "errored" && status !== "notfound" && status !== "not_found") {
      return [];
    }
    return [stringField(state, "message") ?? "Subagent failed."];
  });
  if (errors.length > 0) return [...new Set(errors)].join("\n");
  return stringField(item, "status") === "failed" ? "Subagent operation failed." : undefined;
}

function fileChangeEvidence(changes: unknown[]): HarnessFileChange[] {
  return changes.flatMap((change) => {
    const row = asRecord(change);
    const path = stringField(row, "path");
    const kind = typeof row?.kind === "string" ? row.kind : asRecord(row?.kind)?.type;
    if (
      !path ||
      (kind !== "add" && kind !== "delete" && kind !== "update") ||
      typeof row?.diff !== "string"
    )
      return [];
    return [{ path, kind, contents: row.diff }];
  });
}

function mapFileChangeItem(
  item: Record<string, unknown>,
  callId: string,
  completed: boolean,
): HarnessEvent {
  const changes = Array.isArray(item.changes) ? item.changes : [];
  const paths = changes
    .map((change) => stringField(asRecord(change), "path"))
    .filter((path): path is string => Boolean(path));
  const first = asRecord(changes[0]);
  const path = stringField(first, "path");
  const diff = stringField(first, "diff");
  const status = mapItemStatus(stringField(item, "status"), completed);
  const preview = fileChangesPreview(changes, path, diff);
  const title =
    composeToolTitle({
      kind: "edit",
      title: path ? `Edit ${path}` : "Edit",
      path,
      previewKind: "write",
    }) || "Edit";
  if (!completed) {
    return {
      type: "tool.started",
      callId,
      title,
      kind: "edit",
      status,
      preview,
      fileChanges: fileChangeEvidence(changes),
      ...(paths.length ? { paths } : {}),
    };
  }
  return {
    type: "tool.updated",
    callId,
    title,
    kind: "edit",
    status,
    preview,
    fileChanges: fileChangeEvidence(changes),
    ...(paths.length ? { paths } : {}),
  };
}

function mapFileChangePatch(rec: Record<string, unknown>): MappedCodexNotification {
  const itemId = stringField(rec, "itemId") ?? "";
  if (!itemId) return { events: [] };
  const changes = Array.isArray(rec.changes) ? rec.changes : [];
  const paths = changes
    .map((change) => stringField(asRecord(change), "path"))
    .filter((path): path is string => Boolean(path));
  const first = asRecord(changes[0]);
  const path = stringField(first, "path");
  const diff = stringField(first, "diff") ?? stringField(rec, "diff");
  const preview = fileChangesPreview(changes, path, diff);
  const title =
    composeToolTitle({
      kind: "edit",
      title: path ? `Edit ${path}` : "Edit",
      path,
      previewKind: "write",
    }) || "Edit";
  return {
    events: [
      {
        type: "tool.updated",
        callId: itemId,
        title,
        kind: "edit",
        status: "in_progress",
        preview,
        fileChanges: fileChangeEvidence(changes),
        ...(paths.length ? { paths } : {}),
      },
    ],
  };
}

function mcpResultText(item: Record<string, unknown>): string | undefined {
  const result = asRecord(item.result);
  const content = result?.content ?? item.content;
  const text = Array.isArray(content)
    ? content
        .map((part) => stringField(asRecord(part), "text") ?? "")
        .filter(Boolean)
        .join("\n")
    : typeof content === "string"
      ? content
      : undefined;
  return (
    text?.trim() ||
    stringField(asRecord(item.error), "message") ||
    codexStructuredResultText(result?.structuredContent ?? result?.structured_content)
  );
}

function mcpResultDetail(item: Record<string, unknown>): { detail?: string } {
  const detail = mcpResultText(item);
  return detail ? { detail } : {};
}

/** The file chip uses the first path; inspection retains every supplied file change. */
function fileChangesPreview(
  changes: unknown[],
  path?: string,
  diff?: string,
): ToolPreview | undefined {
  const preview = buildDiffPreview(path, diff);
  if (!preview) return preview;
  const patches = changes.flatMap((change) => {
    const row = asRecord(change);
    const patch = stringField(row, "diff");
    const changedPath = stringField(row, "path");
    return patch
      ? [`${changedPath ? `--- ${changedPath}\n+++ ${changedPath}\n` : ""}${patch}`]
      : [];
  });
  const patch = patches.length ? patches.join("\n\n") : diff;
  return patch ? { ...preview, inspection: retainToolInspection("diff", patch) } : preview;
}

function buildDiffPreview(
  path: string | undefined,
  diff: string | undefined,
): ToolPreview | undefined {
  if (!path && !diff) return undefined;
  const fake = {
    kind: "edit",
    title: path ? `Edit ${path}` : "Edit",
    content: diff
      ? [{ type: "diff", path, patch: diff }]
      : path
        ? [{ type: "diff", path }]
        : undefined,
    locations: path ? [{ path }] : undefined,
  };
  return (
    extractToolPreview(fake, fake) ??
    (path ? { kind: "write", path, fileName: path.split(/[/\\]/).pop() } : undefined)
  );
}

function mapItemStatus(status: string | undefined, completed: boolean): string {
  if (status === "completed" || status === "failed" || status === "declined") {
    return status === "declined" ? "failed" : status;
  }
  if (status === "inProgress") return "in_progress";
  return completed ? "completed" : "in_progress";
}

export function mapApprovalRequest(
  method: string,
  params: unknown,
  requestId: number,
): {
  kind: CodexApprovalKind;
  event: Extract<HarnessEvent, { type: "approval.requested" }>;
} | null {
  const rec = asRecord(params);
  if (!rec) return null;

  if (method === "item/commandExecution/requestApproval") {
    const command = codexCommandText(rec) ?? "Shell";
    const callId = stringField(rec, "itemId");
    const reason = stringField(rec, "reason");
    const presentation = codexCommandPresentation(rec, command);
    const readable = presentation.title !== command;
    return {
      kind: "command",
      event: {
        type: "approval.requested",
        requestId,
        title: readable ? presentation.title : reason ? `${command} — ${reason}` : command,
        kind: "execute",
        callId,
        preview: presentation.preview,
      },
    };
  }

  if (method === "item/fileChange/requestApproval") {
    const callId = stringField(rec, "itemId");
    const reason = stringField(rec, "reason");
    const title = reason ?? "Approve file changes";
    return {
      kind: "file-change",
      event: {
        type: "approval.requested",
        requestId,
        title,
        kind: "edit",
        callId,
      },
    };
  }

  if (method === "item/permissions/requestApproval") {
    const callId = stringField(rec, "itemId");
    const reason = stringField(rec, "reason") ?? "Approve permissions";
    return {
      kind: "permissions",
      event: {
        type: "approval.requested",
        requestId,
        title: reason,
        kind: "other",
        callId,
      },
    };
  }

  return null;
}

function codexWebSearchFields(item: Record<string, unknown>): {
  query: string;
  sources: SearchSource[];
} {
  const action = asRecord(item.action);
  const firstActionQuery = Array.isArray(action?.queries)
    ? action.queries.find((entry): entry is string => typeof entry === "string" && !!entry.trim())
    : undefined;
  const actionUrl = stringField(action, "url");
  const itemUrl = stringField(item, "url");
  const query =
    stringField(item, "query") ??
    stringField(action, "query") ??
    firstActionQuery?.trim() ??
    actionUrl ??
    itemUrl ??
    "Search";

  const rawSources: unknown[] = [];
  for (const list of [item.sources, item.results, action?.sources, action?.results]) {
    if (Array.isArray(list)) rawSources.push(...list);
  }
  const title = stringField(action, "title") ?? stringField(item, "title");
  if (actionUrl) rawSources.push({ url: actionUrl, ...(title ? { title } : {}) });
  if (itemUrl) rawSources.push({ url: itemUrl, ...(title ? { title } : {}) });
  const textSources = searchSourcesFromText(
    stringField(item, "output") ?? stringField(item, "result"),
  );
  const sources = normalizeSearchSources([...rawSources, ...textSources]);
  return { query, sources };
}

export { asRecord } from "../../../../shared/lib/records";
