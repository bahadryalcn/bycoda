import { trimAndCapText as cap } from "../../../../shared/lib/cappedText";
import { asRecord, numberField, pickOption, stringField } from "../../../../shared/lib/records";
import { humanField, textFromContent } from "../../../../shared/lib/contentText";
import {
  promptBlocks,
  type PromptContentBlock,
} from "../../../../features/sessions/model/attachmentPrompt";
import type {
  AgentModel,
  ModelSetting,
  ModelSettingChoice,
} from "../../../../features/sessions/model/models";
import type {
  Attachment,
  RuntimeMode,
  ToolPreview,
} from "../../../../features/sessions/model/session";
import type {
  UserQuestion,
  UserQuestionOption,
  UserQuestionReply,
} from "../../../../shared/model/userQuestion";
import { normalizeTaskListStatus } from "../../../../features/sessions/model/taskList";
import type { ApprovalDecision, HarnessEvent } from "../../core/types";
import {
  composeToolTitle,
  extractSearchQuery,
  extractShellCommand,
  extractSkillName,
  extractToolPreview,
} from "../../core/preview";
import { acpAgentInfo } from "../../core/acpSubagents";

export type AntigravityModeId = "default" | "auto_edit" | "yolo" | "accept-edits" | "auto";

export type AntigravityPermissionRequest = {
  title: string;
  kind?: string;
  callId?: string;
  preview?: ToolPreview;
  optionIds: string[];
  optionKinds: Record<string, string>;
};

export type SessionConfigOption = {
  id: string;
  category?: string;
  type?: string;
  currentValue?: string | boolean;
  /** Advertised value ids when the option is a select; absent for free-form or boolean options. */
  values?: string[];
};

export function antigravityPromptBlocks(
  text: string,
  attachments: Attachment[] = [],
): PromptContentBlock[] {
  return promptBlocks(text, attachments);
}

/** The raw .par locates sibling resources relative to its process directory. */
export function antigravitySpawnCwd(binary: string, fallback: string): string {
  const separator = Math.max(binary.lastIndexOf("/"), binary.lastIndexOf("\\"));
  return separator >= 0 ? binary.slice(0, separator + 1) : fallback;
}

/** The mode ids a session/new, load or resume result offers; empty when it lists none. */
export function offeredModeIds(setup: unknown): string[] {
  const modes = asRecord(asRecord(setup)?.modes)?.availableModes;
  return Array.isArray(modes)
    ? modes.flatMap((mode) => {
        const id = stringField(asRecord(mode) ?? {}, "id");
        return id ? [id] : [];
      })
    : [];
}

/**
 * The standalone ACP server offers `auto_edit` and `yolo`; `agy acp` offers `accept-edits` and
 * `auto` (it still asks before irreversible actions, which full access approves on the client).
 */
export function antigravityModeId(
  runtimeMode: RuntimeMode,
  planning = false,
  offered: readonly string[] = [],
): AntigravityModeId {
  // Use default and deny non-read permissions on the client; agy's plan mode still edits.
  if (planning) return "default";
  const pick = (...ids: AntigravityModeId[]) =>
    (offered.length ? ids.find((id) => offered.includes(id)) : ids[0]) ?? "default";
  if (runtimeMode === "full-access") return pick("yolo", "auto");
  if (runtimeMode === "auto-accept-edits") return pick("auto_edit", "accept-edits");
  return "default";
}

export function autoPermissionOption(
  runtimeMode: RuntimeMode,
  kind: string | undefined,
  optionIds: string[],
  optionKinds: Record<string, string> = {},
): string | null {
  if (runtimeMode !== "full-access" && !(runtimeMode === "auto-accept-edits" && kind === "edit"))
    return null;
  return permissionOptionId("allow", optionIds, optionKinds);
}

/** ACP option IDs are opaque; prefer the advertised semantic kind. */
export function permissionOptionId(
  decision: ApprovalDecision,
  optionIds: string[],
  optionKinds: Record<string, string> = {},
): string | null {
  const kinds =
    decision === "allow" ? ["allow_once", "allow_always"] : ["reject_once", "reject_always"];
  for (const kind of kinds) {
    const id = optionIds.find((id) => optionKinds[id] === kind);
    if (id) return id;
  }
  return pickOption(
    optionIds,
    decision === "allow"
      ? ["allow-once", "allow_once", "allow-always", "allow_always", "allow"]
      : ["reject-once", "reject_once", "reject-always", "reject_always", "reject", "deny"],
  );
}

export function permissionRequestFromAcp(params: unknown): AntigravityPermissionRequest {
  const rec = asRecord(params);
  const subject = asRecord(rec?.subject);
  const tool =
    asRecord(rec?.toolCall) ??
    asRecord(rec?.tool_call) ??
    asRecord(subject?.toolCall) ??
    asRecord(subject) ??
    rec ??
    {};
  const command = stringField(subject ?? {}, "command");
  const kind = stringField(tool, "kind") ?? stringField(subject ?? {}, "kind");
  const preview = extractToolPreview(tool, tool);
  const label = toolLabel(tool) ?? command ?? stringField(rec ?? {}, "title");
  const title =
    composeToolTitle({
      kind,
      title: label,
      command: command ?? extractShellCommand(tool),
      skill: extractSkillName(tool),
      path: preview?.path,
      query: preview?.query ?? extractSearchQuery(tool),
      previewKind: preview?.kind,
    }) || "Permission";
  const options = Array.isArray(rec?.options) ? rec.options : [];
  const optionIds = options
    .map((item) => asRecord(item)?.optionId ?? asRecord(item)?.option_id)
    .filter((value): value is string => typeof value === "string");
  const optionKinds: Record<string, string> = {};
  for (const item of options) {
    const option = asRecord(item);
    const id = option?.optionId ?? option?.option_id;
    if (typeof id === "string" && typeof option?.kind === "string") {
      optionKinds[id] = option.kind;
    }
  }

  return {
    title,
    kind,
    callId:
      stringField(tool, "toolCallId") ??
      stringField(tool, "tool_call_id") ??
      stringField(rec ?? {}, "toolCallId") ??
      stringField(subject ?? {}, "toolCallId"),
    preview,
    optionIds,
    optionKinds,
  };
}

export function eventsFromAcpUpdate(params: unknown): HarnessEvent[] {
  const rec = asRecord(params);
  const update = asRecord(rec?.update) ?? rec;
  if (!update) return [];
  const kind = String(update.sessionUpdate ?? update.session_update ?? update.type ?? "");

  if (kind === "agent_message_chunk" || kind === "agent_message") {
    const text = textFromContent(
      update.content ?? update.text,
      kind === "agent_message" ? "\n" : "",
    );
    return text ? [{ type: "message.delta", text }] : [];
  }

  if (kind === "agent_thought_chunk" || kind === "agent_thought") {
    const text = textFromContent(
      update.content ?? update.text,
      kind === "agent_thought" ? "\n" : "",
    );
    return text ? [{ type: "reasoning.delta", text }] : [];
  }

  if (kind === "tool_call" || kind === "tool_call_update" || kind === "tool_call_content_chunk") {
    const tool = asRecord(update.toolCall) ?? asRecord(update.tool_call) ?? update;
    const callId = String(
      tool.toolCallId ?? tool.tool_call_id ?? update.toolCallId ?? update.tool_call_id ?? "",
    );
    if (!callId) return [];
    const status = stringField(update, "status") ?? stringField(tool, "status");
    const toolKind = stringField(update, "kind") ?? stringField(tool, "kind");
    const preview = extractToolPreview(update, tool);
    const title =
      composeToolTitle({
        kind: toolKind,
        title: toolLabel(update) ?? toolLabel(tool),
        command: extractShellCommand(
          update.rawInput,
          tool.rawInput,
          update.raw_input,
          tool.raw_input,
          update.input,
          tool.input,
          update,
        ),
        skill: extractSkillName(
          update.rawInput,
          tool.rawInput,
          update.raw_input,
          tool.raw_input,
          update.input,
          tool.input,
          update,
        ),
        path: preview?.path,
        query:
          preview?.query ??
          extractSearchQuery(
            update.rawInput ??
              tool.rawInput ??
              update.raw_input ??
              tool.raw_input ??
              update.input ??
              tool.input,
          ),
        previewKind: preview?.kind,
      }) ||
      toolLabel(update) ||
      toolLabel(tool);
    return [
      {
        type: "tool.updated",
        callId,
        title,
        kind: toolKind,
        status,
        detail: toolDetail(update, tool),
        preview,
        ...acpAgentInfo(update, tool, toolKind, title),
      },
    ];
  }

  if (kind === "plan" || kind === "current_plan") {
    const event = planEvent(update);
    return event ? [event] : [];
  }

  return usageFromUpdate(update);
}

/** Extract the Reasoning (`thought_level`) setting from one ACP `configOptions` array. */
export function thoughtLevelSettingsFromConfigOptions(rawOptions: unknown): ModelSetting[] {
  const options = Array.isArray(rawOptions) ? rawOptions : [];
  const settings: ModelSetting[] = [];
  for (const item of options) {
    const option = asRecord(item);
    if (option?.category !== "thought_level") continue;
    const values = configChoices(option.options);
    if (values.length < 2) continue;
    const current = String(option.currentValue ?? "");
    settings.push({
      id: "effort",
      label: "Reasoning",
      kind: "select",
      value: values.some((choice) => choice.value === current) ? current : values[0].value,
      options: values,
    });
  }
  return settings;
}

const GEMINI_4_FAMILY_ORDER = ["neon", "carbon", "hydrogen", "argon"];

function antigravityModelSortRank(model: AgentModel): readonly [number, number] {
  const id = (model.nativeId ?? model.id).toLowerCase();
  const name = model.name.toLowerCase();
  if (id.includes("orchestrator") || name.startsWith("orchestrator")) {
    const family = GEMINI_4_FAMILY_ORDER.findIndex(
      (item) => id.includes(item) || name.includes(item),
    );
    return [1, family >= 0 ? family : GEMINI_4_FAMILY_ORDER.length];
  }
  if (id.startsWith("gemini-") || name.startsWith("gemini ")) {
    const gemini4 = /^gemini-4-([a-z0-9]+)/.exec(id)?.[1];
    const family = gemini4 ? GEMINI_4_FAMILY_ORDER.indexOf(gemini4) : -1;
    return [0, family >= 0 ? family : GEMINI_4_FAMILY_ORDER.length];
  }
  if (id.startsWith("claude-") || name.startsWith("claude ")) {
    return [2, id.includes("opus") ? 0 : id.includes("sonnet") ? 1 : 2];
  }
  return [3, 0];
}

/**
 * Order Antigravity models consistently with direct Gemini models first,
 * followed by Orchestrator workflows, then Claude models and any others.
 */
export function orderAntigravityModels(models: readonly AgentModel[]): AgentModel[] {
  return models
    .map((model, index) => ({ model, index, rank: antigravityModelSortRank(model) }))
    .sort((a, b) => a.rank[0] - b.rank[0] || a.rank[1] - b.rank[1] || a.index - b.index)
    .map((entry) => entry.model);
}

/** Model selector id, current value and choices advertised by an ACP `session/new` result. */
export function sessionModelConfig(raw: unknown): {
  configId: string;
  currentValue?: string;
  choices: ModelSettingChoice[];
} {
  const rec = asRecord(raw);
  const options = Array.isArray(rec?.configOptions) ? rec.configOptions : [];
  const configId = extractModelConfigId(readConfigOptions(options));
  const modelOption = options.map(asRecord).find((item) => item?.id === configId);
  const currentValue =
    typeof modelOption?.currentValue === "string" && modelOption.currentValue.trim()
      ? modelOption.currentValue.trim()
      : undefined;
  return {
    configId,
    currentValue,
    choices: configChoices(modelOption?.options),
  };
}

/**
 * Discover models and per-model reasoning controls from ACP session config.
 * When `perModelConfigOptions` is supplied (from probing each model via
 * `session/set_config_option`), each model receives only its own advertised
 * `thought_level` options. Without it, a known `currentValue` receives the
 * session's initial `thought_level` options so models without reasoning
 * controls (e.g. Orchestrators) never inherit another model's levels.
 */
export function modelsFromSessionNew(
  raw: unknown,
  perModelConfigOptions?: ReadonlyMap<string, unknown>,
): AgentModel[] {
  const rec = asRecord(raw);
  const options = Array.isArray(rec?.configOptions) ? rec.configOptions : [];
  const { currentValue, choices } = sessionModelConfig(raw);
  const initialSettings = thoughtLevelSettingsFromConfigOptions(options);
  const legacy = asRecord(rec?.models);
  const available = Array.isArray(legacy?.availableModels) ? legacy.availableModels : [];
  const models =
    choices.length > 0
      ? choices
      : available.flatMap((item) => {
          const model = asRecord(item);
          const value = stringField(model ?? {}, "modelId");
          return value ? [{ value, label: String(model?.name ?? value) }] : [];
        });
  const deduped = [
    ...new Map(
      models.map(({ value, label }) => {
        const settings = perModelConfigOptions
          ? perModelConfigOptions.has(value)
            ? thoughtLevelSettingsFromConfigOptions(perModelConfigOptions.get(value))
            : []
          : !currentValue || currentValue === value
            ? initialSettings
            : [];
        return [
          value,
          {
            id: `antigravity:${value}`,
            harness: "antigravity" as const,
            name: label,
            nativeId: value,
            ...(settings.length > 0 ? { settings } : {}),
          },
        ] as const;
      }),
    ).values(),
  ];
  return orderAntigravityModels(deduped);
}

function configChoices(raw: unknown): ModelSettingChoice[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item) => {
    const rec = asRecord(item);
    if (Array.isArray(rec?.options)) return configChoices(rec.options);
    const value = stringField(rec ?? {}, "value");
    return value ? [{ value, label: String(rec?.name ?? rec?.label ?? value) }] : [];
  });
}

export function readConfigOptions(raw: unknown): SessionConfigOption[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item) => {
    const rec = asRecord(item);
    const id = String(rec?.id ?? rec?.configId ?? "").trim();
    if (!id) return [];
    const values = configChoices(rec?.options).map((choice) => choice.value);
    return [
      {
        id,
        category: typeof rec?.category === "string" ? rec.category : undefined,
        type: typeof rec?.type === "string" ? rec.type : undefined,
        currentValue:
          typeof rec?.currentValue === "string" || typeof rec?.currentValue === "boolean"
            ? rec.currentValue
            : undefined,
        ...(values.length > 0 ? { values } : {}),
      },
    ];
  });
}

export function extractModelConfigId(options: SessionConfigOption[]): string {
  // A model selector is never a boolean option — a boolean typed "model" would
  // coerce any model id to false in set_config_option.
  const isSelectable = (option: SessionConfigOption) => option.type !== "boolean";
  const exact = options.find((option) => option.id === "model" && isSelectable(option));
  if (exact) return exact.id;
  // A provider selector is not the model picker.
  const model = options.find(
    (option) => option.category === "model" && option.id !== "provider" && isSelectable(option),
  );
  return model?.id ?? "model";
}

export function resolveSettingConfigId(
  options: SessionConfigOption[],
  settingId: string,
): string | undefined {
  const needle = settingId.trim().toLowerCase();
  const exact = options.find((option) => option.id.toLowerCase() === needle);
  if (exact) return exact.id;
  if (needle === "effort" || needle === "reasoning") {
    return options.find(
      (option) =>
        option.id === "effort" || option.id === "reasoning" || option.category === "thought_level",
    )?.id;
  }
  if (needle === "fast" || needle === "fastmode" || needle === "fast_mode") {
    return options.find(
      (option) =>
        option.id === "fast" ||
        option.id === "fast_mode" ||
        option.id.toLowerCase().includes("fast"),
    )?.id;
  }
  return undefined;
}

export function sessionIdFromResult(result: unknown): string | undefined {
  const rec = asRecord(result);
  const id = rec?.sessionId ?? rec?.session_id ?? rec?.id;
  return typeof id === "string" && id.trim() ? id.trim() : undefined;
}

function usageFromUpdate(update: Record<string, unknown>): HarnessEvent[] {
  const usage =
    asRecord(update.usage) ??
    asRecord(update.tokenUsage) ??
    asRecord(update.token_usage) ??
    (hasUsageFields(update) ? update : null);
  if (!usage) return [];
  const used =
    numberField(usage, "used") ??
    numberField(usage, "usedTokens") ??
    numberField(usage, "used_tokens") ??
    sumNumbers(usage, ["inputTokens", "outputTokens", "input_tokens", "output_tokens"]);
  const window =
    numberField(usage, "window") ??
    numberField(usage, "size") ??
    numberField(usage, "contextWindow") ??
    numberField(usage, "context_window") ??
    numberField(usage, "maxTokens") ??
    numberField(usage, "max_tokens");
  const events: HarnessEvent[] = [];
  if (used != null || window != null) {
    events.push({
      type: "context",
      ...(used != null ? { used } : {}),
      ...(window != null ? { window } : {}),
    });
  }
  const inputTokens = numberField(usage, "inputTokens") ?? numberField(usage, "input_tokens");
  const outputTokens = numberField(usage, "outputTokens") ?? numberField(usage, "output_tokens");
  const cacheReadTokens =
    numberField(usage, "cacheReadTokens") ?? numberField(usage, "cache_read_input_tokens");
  const cacheWriteTokens =
    numberField(usage, "cacheWriteTokens") ?? numberField(usage, "cache_creation_input_tokens");
  const cacheReported = cacheReadTokens != null || cacheWriteTokens != null;
  if (
    inputTokens != null ||
    outputTokens != null ||
    cacheReadTokens != null ||
    cacheWriteTokens != null
  ) {
    const cacheableInput = (inputTokens ?? 0) + (cacheReadTokens ?? 0) + (cacheWriteTokens ?? 0);
    events.push({
      type: "turn.metrics",
      ...(inputTokens != null ? { inputTokens } : {}),
      ...(outputTokens != null ? { outputTokens } : {}),
      ...(cacheReadTokens != null ? { cacheReadTokens } : {}),
      ...(cacheWriteTokens != null ? { cacheWriteTokens } : {}),
      ...(cacheReported && cacheableInput > 0
        ? { cacheHitPercent: ((cacheReadTokens ?? 0) / cacheableInput) * 100 }
        : {}),
    });
  }
  return events;
}

function hasUsageFields(rec: Record<string, unknown>): boolean {
  return [
    "used",
    "usedTokens",
    "used_tokens",
    "inputTokens",
    "input_tokens",
    "outputTokens",
    "output_tokens",
    "cacheReadTokens",
    "cache_read_input_tokens",
    "cacheWriteTokens",
    "cache_creation_input_tokens",
    "window",
    "size",
    "contextWindow",
    "context_window",
    "maxTokens",
    "max_tokens",
  ].some((key) => numberField(rec, key) != null);
}

function planEvent(update: Record<string, unknown>): HarnessEvent | null {
  const entries = update.entries ?? update.plan;
  if (Array.isArray(entries)) {
    const items = entries.flatMap((item) => {
      const rec = asRecord(item);
      if (!rec) return [];
      const content = String(rec.content ?? rec.text ?? rec.title ?? "").trim();
      if (!content) return [];
      return [
        {
          text: content,
          status: normalizeTaskListStatus(rec.status),
        },
      ];
    });
    return { type: "tasks.updated", items };
  }
  if (typeof update.text === "string" && update.text.trim()) {
    return { type: "plan", text: update.text };
  }
  return null;
}

function toolLabel(rec: Record<string, unknown>): string | undefined {
  return (
    humanField(rec, "title") ??
    humanField(rec, "name") ??
    humanField(rec, "toolName") ??
    humanField(rec, "tool_name")
  );
}

function toolDetail(
  update: Record<string, unknown>,
  tool: Record<string, unknown>,
): string | undefined {
  const content = textFromContent(update.content, "\n") || textFromContent(tool.content, "\n");
  if (content.trim()) return cap(content);
  const output = update.rawOutput ?? tool.rawOutput;
  if (typeof output === "string" && output.trim()) return cap(output);
  const outputText = textFromContent(output);
  return outputText.trim() ? cap(outputText) : undefined;
}

function sumNumbers(rec: Record<string, unknown>, keys: string[]): number | undefined {
  let total = 0;
  let found = false;
  for (const key of keys) {
    const value = numberField(rec, key);
    if (value == null) continue;
    total += value;
    found = true;
  }
  return found ? total : undefined;
}

const ANTIGRAVITY_SCHEDULE_TITLES = new Set(["Run schedule", "Running schedule"]);
const TERMINAL_TOOL_STATUSES = new Set(["completed", "failed", "error", "cancelled", "canceled"]);

export function antigravityToolIsTerminal(status: string | undefined): boolean {
  return !!status && TERMINAL_TOOL_STATUSES.has(status.toLowerCase());
}

/**
 * Antigravity keeps a non-daemon command or a `schedule` wake running after
 * `session/prompt` resolves, then wakes on its own to stream the follow-up reply.
 */
export function antigravityCommandOutlivesPrompt(tool: {
  kind?: string;
  title?: string;
  isDaemon?: boolean;
}): boolean {
  if (tool.title && ANTIGRAVITY_SCHEDULE_TITLES.has(tool.title)) return false;
  return tool.kind === "execute" && tool.isDaemon !== true;
}

export function antigravityToolOutlivesPrompt(tool: {
  kind?: string;
  title?: string;
  isDaemon?: boolean;
}): boolean {
  if (tool.title && ANTIGRAVITY_SCHEDULE_TITLES.has(tool.title)) return true;
  return antigravityCommandOutlivesPrompt(tool);
}

/** True when an ACP tool update's rawInput explicitly marks it as a long-lived daemon. */
export function antigravityToolIsDaemon(params: unknown): boolean {
  const rec = asRecord(params);
  const update = asRecord(rec?.update) ?? rec;
  const tool = asRecord(update?.toolCall) ?? asRecord(update?.tool_call) ?? update;
  const input =
    asRecord(update?.rawInput) ??
    asRecord(tool?.rawInput) ??
    asRecord(update?.raw_input) ??
    asRecord(tool?.raw_input) ??
    asRecord(update?.input) ??
    asRecord(tool?.input);
  return input?.IsDaemon === true || input?.isDaemon === true || input?.is_daemon === true;
}

/** `agy acp` >= 1.5.0 steers a running turn with a second `session/prompt`; 1.4 queues it. */
export function antigravitySteersWithPrompt(initializeResult: unknown): boolean {
  const version = stringField(asRecord(asRecord(initializeResult)?.agentInfo) ?? {}, "version");
  if (!version) return true;
  const match = /^(?:v|agy_acp_server_)?(\d+)\.(\d+)\.(\d+)/.exec(version.trim());
  if (!match) return true;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  return major > 1 || (major === 1 && minor >= 5);
}

/** True when a `session/update` notification carries usage/token fields (marks end of a reply). */
export function isAntigravityUsageUpdate(params: unknown): boolean {
  const rec = asRecord(params);
  const update = asRecord(rec?.update) ?? rec;
  if (!update) return false;
  const kind = String(update.sessionUpdate ?? update.session_update ?? update.type ?? "");
  if (kind === "usage_update") return true;
  return usageFromUpdate(update).length > 0;
}

/** Native Antigravity questions share `session/request_permission` with `interaction_` ids. */
export function isAntigravityUserInputRequest(params: unknown): boolean {
  const request = permissionRequestFromAcp(params);
  return !!request.callId && request.callId.startsWith("interaction_");
}

export function antigravityUserInputQuestion(
  params: unknown,
): { title: string; callId: string; questions: UserQuestion[]; optionIds: string[] } | null {
  const rec = asRecord(params);
  const request = permissionRequestFromAcp(params);
  if (!request.callId || !request.callId.startsWith("interaction_")) return null;
  const rawOptions = Array.isArray(rec?.options) ? rec.options : [];
  if (rawOptions.length === 0) return null;
  const seen = new Set<string>();
  const options: UserQuestionOption[] = [];
  for (const item of rawOptions) {
    const option = asRecord(item);
    const id = stringField(option ?? {}, "optionId") ?? stringField(option ?? {}, "option_id");
    if (!id || seen.has(id)) return null;
    seen.add(id);
    const label = stringField(option ?? {}, "name") ?? stringField(option ?? {}, "label") ?? id;
    options.push({ id, label, literal: true });
  }
  const prompt = request.title.trim() || "Choose an option.";
  return {
    title: prompt,
    callId: request.callId,
    optionIds: [...seen],
    questions: [
      {
        id: request.callId,
        header: "Question",
        prompt,
        multiSelect: false,
        allowCustom: false,
        options,
      },
    ],
  };
}

export function antigravityUserInputResponse(
  question: { callId: string; optionIds: string[]; questions: UserQuestion[] },
  reply: UserQuestionReply,
): { outcome: { outcome: "selected"; optionId: string } | { outcome: "cancelled" } } {
  if (reply.kind !== "answered") return { outcome: { outcome: "cancelled" } };
  const selected = reply.answers[question.callId]?.[0];
  if (selected && question.optionIds.includes(selected)) {
    return { outcome: { outcome: "selected", optionId: selected } };
  }
  const match = selected
    ? question.questions[0].options.find((opt) => opt.label === selected)
    : undefined;
  return match
    ? { outcome: { outcome: "selected", optionId: match.id } }
    : { outcome: { outcome: "cancelled" } };
}

export type AntigravityElicitationForm = {
  title: string;
  questions: UserQuestion[];
  fields: { key: string; kind: "string" | "boolean" | "enum" | "multi" }[];
};

function enumChoicesFromSchema(schema: Record<string, unknown>): UserQuestionOption[] {
  const fromList = (values: unknown[], names?: unknown[]): UserQuestionOption[] =>
    values.flatMap((value, index) =>
      typeof value === "string"
        ? [
            {
              id: value,
              label: typeof names?.[index] === "string" && names[index] ? names[index] : value,
              literal: true,
            },
          ]
        : [],
    );
  if (Array.isArray(schema.enum)) {
    return fromList(schema.enum, Array.isArray(schema.enumNames) ? schema.enumNames : undefined);
  }
  const union = Array.isArray(schema.oneOf)
    ? schema.oneOf
    : Array.isArray(schema.anyOf)
      ? schema.anyOf
      : undefined;
  if (union) {
    return union.flatMap((entry) => {
      const rec = asRecord(entry);
      if (typeof rec?.const !== "string") return [];
      return [
        {
          id: rec.const,
          label: stringField(rec, "title") ?? rec.const,
          description: stringField(rec, "description"),
          literal: true,
        },
      ];
    });
  }
  return [];
}

/** Parses Antigravity `elicitation/create` (`mode: "form"`) requests such as `ask_question`. */
export function antigravityElicitationForm(params: unknown): AntigravityElicitationForm | null {
  const rec = asRecord(params);
  if (rec?.mode !== "form") return null;
  const schema = asRecord(rec.requestedSchema);
  const properties = asRecord(schema?.properties);
  if (!properties) return null;
  const entries = Object.entries(properties);
  if (entries.length === 0) return null;
  const questions: UserQuestion[] = [];
  const fields: AntigravityElicitationForm["fields"] = [];
  for (let index = 0; index < entries.length; index++) {
    const [key, rawField] = entries[index];
    const field = asRecord(rawField);
    if (!field) continue;
    const fieldTitle = stringField(field, "title");
    const fieldDescription = stringField(field, "description");
    // agy's ask_question puts each question in its field's title and a count in the message.
    const prompt = fieldDescription || fieldTitle || key;
    const header =
      entries.length > 1
        ? `Question ${index + 1}`
        : fieldTitle && fieldDescription
          ? fieldTitle
          : "Question";
    if (field.type === "boolean") {
      fields.push({ key, kind: "boolean" });
      questions.push({
        id: key,
        header,
        prompt,
        multiSelect: false,
        allowCustom: false,
        options: [
          { id: "true", label: "Yes", literal: true },
          { id: "false", label: "No", literal: true },
        ],
      });
      continue;
    }
    if (field.type === "array") {
      const items = asRecord(field.items);
      const options = items ? enumChoicesFromSchema(items) : [];
      if (options.length === 0) continue;
      fields.push({ key, kind: "multi" });
      questions.push({
        id: key,
        header,
        prompt,
        multiSelect: true,
        allowCustom: false,
        options,
      });
      continue;
    }
    const enumOptions = enumChoicesFromSchema(field);
    if (enumOptions.length > 0) {
      fields.push({ key, kind: "enum" });
      questions.push({
        id: key,
        header,
        prompt,
        multiSelect: false,
        allowCustom: true,
        options: enumOptions,
      });
      continue;
    }
    if (field.type === "string" || field.type === undefined) {
      fields.push({ key, kind: "string" });
      questions.push({
        id: key,
        header,
        prompt,
        multiSelect: false,
        allowCustom: true,
        preserveCustomWhitespace: true,
        options: [],
      });
    }
  }
  if (questions.length === 0) return null;
  const title = stringField(rec, "message") ?? questions[0].prompt;
  return { title, questions, fields };
}

export function antigravityElicitationResponse(
  form: AntigravityElicitationForm,
  reply: UserQuestionReply,
): { action: "accept"; content: Record<string, unknown> } | { action: "cancel" } {
  if (reply.kind !== "answered") return { action: "cancel" };
  const content: Record<string, unknown> = {};
  for (let index = 0; index < form.fields.length; index++) {
    const field = form.fields[index];
    const question = form.questions[index];
    const selected = reply.answers[field.key] ?? [];
    const custom = reply.custom?.[field.key];
    if (field.kind === "boolean") {
      if (selected[0] === "true") content[field.key] = true;
      else if (selected[0] === "false") content[field.key] = false;
    } else if (field.kind === "multi") {
      if (selected.length > 0) content[field.key] = selected;
    } else if (field.kind === "enum") {
      const value =
        selected.length > 0
          ? selected[0] === "__custom__"
            ? custom?.trim()
            : selected[0]
          : custom?.trim();
      if (value) content[field.key] = value;
    } else {
      const value =
        custom ??
        (selected[0]
          ? (question.options.find((opt) => opt.id === selected[0])?.label ?? selected[0])
          : undefined);
      if (value !== undefined && value !== "") content[field.key] = value;
    }
  }
  return Object.keys(content).length > 0 ? { action: "accept", content } : { action: "cancel" };
}

export { asRecord } from "../../../../shared/lib/records";

export { stringField } from "../../../../shared/lib/records";

/**
 * The session's auto-compact threshold in tokens, or undefined for the provider default. `agy acp`
 * reads it at launch (the Host sets `AGY_CLI_AUTO_COMPACT_OVERRIDE` for that child only), so a
 * change takes a new process.
 */
export function antigravityAutoCompactWindow(
  settings: Readonly<Record<string, string>> | undefined,
): number | undefined {
  const raw = settings?.autoCompactWindow;
  if (!raw || !/^\d+$/.test(raw)) return undefined;
  const tokens = Number(raw);
  if (!Number.isSafeInteger(tokens) || tokens < 50_000 || tokens > 1_000_000) return undefined;
  return tokens;
}
