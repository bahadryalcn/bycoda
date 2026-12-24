import { errorText } from "../../../../shared/lib/errors";
import { t } from "../../../../shared/i18n/core";
import {
  promptBlocks,
  type PromptContentBlock,
} from "../../../../features/sessions/model/attachmentPrompt";
import { humanizeModelId } from "../../../../shared/model/modelNameFromId";
import { effortLabel } from "../../../../shared/model/host-contracts/delegation";
import type { AgentModel, ModelSetting } from "../../../../features/sessions/model/models";
import type { Attachment, RuntimeMode } from "../../../../features/sessions/model/session";

export type HermesBackgroundDispatch = {
  callId: string;
  delegationId: string;
  transcripts: string[];
};

export function hermesAuthHelp(): string {
  return t("Configure Hermes with `hermes model`, then verify it with `hermes acp --check`.");
}

/**
 * Hermes writes ordinary provider-health warnings to stderr. Only promote
 * explicit authentication failures into the conversation; a broad match on
 * words such as `credential` also catches logger names like
 * `agent.credential_pool` and makes successful turns look broken.
 */
export function hermesStderrAuthError(line: string): string | null {
  const detail = line.trim();
  if (!detail || /\[(?:debug|info|warning)\]/i.test(detail)) return null;

  const message = detail.replace(
    /^\d{4}-\d{2}-\d{2}[^[]*\[(?:error|critical)\]\s*(?:[\w.]+:\s*)?/i,
    "",
  );
  if (
    !/(?:not authenticated|authentication (?:required|failed)|unauthorized|(?:missing|invalid|expired|revoked) (?:api key|credential|token)|no (?:llm )?provider (?:is )?configured|provider.+(?:not configured|requires authentication))/i.test(
      message,
    )
  ) {
    return null;
  }
  return `${message}\n\n${hermesAuthHelp()}`;
}

/** Hermes accepts the standard ACP text, image, and resource-link blocks. */
export function hermesPromptBlocks(
  text: string,
  attachments: Attachment[] = [],
): PromptContentBlock[] {
  return promptBlocks(text, attachments);
}

/** Map Bycoda access levels to Hermes' edit-approval modes. */
export function hermesModeId(
  runtimeMode: RuntimeMode,
  planning = false,
): "default" | "accept_edits" | "dont_ask" {
  if (planning || runtimeMode === "supervised") return "default";
  if (runtimeMode === "auto-accept-edits") return "accept_edits";
  return "dont_ask";
}

export function hermesStartupError(error: unknown): Error {
  const detail = errorText(error);
  if (/auth|credential|api key|provider|configure|setup/i.test(detail)) {
    return new Error(`${detail.trim()}\n\n${hermesAuthHelp()}`);
  }
  if (/timed out/i.test(detail)) {
    return new Error(t("Hermes Agent did not start. {p0}", { p0: hermesAuthHelp() }));
  }
  return new Error(t("Hermes Agent did not start. {p0}", { p0: detail }));
}

export function hermesSessionId(result: unknown): string | undefined {
  const rec = asRecord(result);
  const id = rec?.sessionId ?? rec?.session_id ?? rec?.id;
  return typeof id === "string" && id.trim() ? id.trim() : undefined;
}

export function hermesCurrentModelId(result: unknown): string | undefined {
  const rec = asRecord(result);
  const models = asRecord(rec?.models);
  const value = models?.currentModelId ?? models?.current_model_id;
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/**
 * Hermes' ACP adapter completes `delegate_task` as soon as detached children
 * are dispatched. The JSON handle is wrapped in the tool call's text content,
 * so recover it before the shared ACP parser caps the detail for display.
 */
export function hermesBackgroundDispatch(params: unknown): HermesBackgroundDispatch | null {
  const envelope = asRecord(params);
  const update = asRecord(envelope?.update) ?? envelope;
  if (!update) return null;
  const tool = asRecord(update.toolCall) ?? asRecord(update.tool_call) ?? update;
  const callId = String(
    tool.toolCallId ?? tool.tool_call_id ?? update.toolCallId ?? update.tool_call_id ?? "",
  ).trim();
  if (!callId) return null;

  const candidates: unknown[] = [
    update.rawOutput,
    update.raw_output,
    tool.rawOutput,
    tool.raw_output,
  ];
  collectContent(update.content, candidates);
  if (tool !== update) collectContent(tool.content, candidates);

  for (const candidate of candidates) {
    const dispatch = dispatchRecord(candidate);
    if (!dispatch) continue;
    const delegationId = String(dispatch.delegation_id ?? dispatch.delegationId ?? callId).trim();
    const rawTranscripts = dispatch.live_transcripts ?? dispatch.liveTranscripts;
    const transcripts = Array.isArray(rawTranscripts)
      ? rawTranscripts.filter(
          (value): value is string => typeof value === "string" && value.trim().length > 0,
        )
      : [];
    if (!delegationId || transcripts.length === 0) continue;
    return { callId, delegationId, transcripts };
  }
  return null;
}

/**
 * The session's reasoning selector. Hermes offers the same levels for every model and reports the
 * one in force; `configId` is what `session/set_config_option` takes.
 */
export function hermesEffort(
  result: unknown,
): { configId: string; setting: ModelSetting } | undefined {
  const options = asRecord(result)?.configOptions;
  if (!Array.isArray(options)) return undefined;
  const option = options.map(asRecord).find((item) => item?.category === "thought_level");
  const configId = option?.id;
  if (typeof configId !== "string" || !Array.isArray(option?.options)) return undefined;
  const values = option.options.flatMap((item) => {
    const value = asRecord(item)?.value;
    return typeof value === "string" && value ? [value] : [];
  });
  if (values.length < 2) return undefined;
  const current = String(option.currentValue ?? "");
  return {
    configId,
    setting: {
      id: "effort",
      label: "Reasoning",
      kind: "select",
      value: values.includes(current) ? current : values[0]!,
      options: values.map((value) => ({ value, label: effortLabel(value) })),
    },
  };
}

/** Hermes calls the everyday speed "normal"; every provider's setting stores it as "default". */
const HERMES_STANDARD_TIER = "normal";

/** The `session/set_config_option` parameters that select a stored service tier. */
export function hermesTierOption(tier: string): { configId: string; value: string } {
  return { configId: "service_tier", value: tier === "default" ? HERMES_STANDARD_TIER : tier };
}

/** The speeds Hermes offers for the session's current model; most models have none. */
export function hermesTier(result: unknown): ModelSetting | undefined {
  const raw = asRecord(result)?.configOptions;
  if (!Array.isArray(raw)) return undefined;
  const option = raw.map(asRecord).find((item) => item?.id === "service_tier");
  if (!Array.isArray(option?.options)) return undefined;
  const stored = (value: string) => (value === HERMES_STANDARD_TIER ? "default" : value);
  const options = option.options.flatMap((item) => {
    const row = asRecord(item);
    const value = row?.value;
    if (typeof value !== "string" || !value) return [];
    const label = typeof row?.name === "string" && row.name ? row.name : value;
    return [{ value: stored(value), label: stored(value) === "default" ? "Standard" : label }];
  });
  if (options.length < 2 || !options.some((item) => item.value === "default")) return undefined;
  const current = stored(String(option.currentValue ?? ""));
  return {
    id: "serviceTier",
    label: "Service tier",
    kind: "select",
    value: options.some((item) => item.value === current) ? current : "default",
    options,
  };
}

/** Read the standard ACP SessionModelState returned by Hermes session/new. */
export function modelsFromHermesSession(result: unknown): AgentModel[] {
  const rec = asRecord(result);
  const state = asRecord(rec?.models);
  const raw = state?.availableModels ?? state?.available_models;
  if (!Array.isArray(raw)) return [];

  const current = hermesCurrentModelId(result);
  const effort = hermesEffort(result);
  const tier = hermesTier(result);
  const seen = new Set<string>();
  const models: AgentModel[] = [];
  for (const item of raw) {
    const model = asRecord(item);
    if (!model) continue;
    const nativeId = String(
      model.modelId ?? model.model_id ?? model.value ?? model.id ?? "",
    ).trim();
    if (!nativeId || seen.has(nativeId)) continue;
    seen.add(nativeId);
    // Speeds are reported for the current model only, so no other model claims them.
    const settings = [
      ...(effort ? [effort.setting] : []),
      ...(tier && nativeId === current ? [tier] : []),
    ];
    const name = String(model.name ?? model.title ?? humanizeModelId(nativeId)).trim();
    models.push({
      id: `hermes:${nativeId}`,
      harness: "hermes",
      name: name || displayName(nativeId),
      nativeId,
      ...(settings.length ? { settings } : {}),
    });
  }

  // The model active in Hermes is the right default for a newly selected
  // provider. setHarnessModels chooses the first model for generic catalogs.
  if (current) {
    const index = models.findIndex((model) => model.nativeId === current);
    if (index > 0) models.unshift(...models.splice(index, 1));
  }
  return models;
}

function displayName(nativeId: string): string {
  const slug = nativeId.includes(":") ? nativeId.slice(nativeId.lastIndexOf(":") + 1) : nativeId;
  return slug.replace(/[-_]+/g, " ").replace(/\b\w/g, (char) => char.toUpperCase());
}

function collectContent(value: unknown, output: unknown[]): void {
  if (typeof value === "string") {
    output.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectContent(item, output);
    return;
  }
  const rec = asRecord(value);
  if (!rec) return;
  if (rec.text != null) collectContent(rec.text, output);
  if (rec.content != null) collectContent(rec.content, output);
}

function dispatchRecord(value: unknown): Record<string, unknown> | null {
  let rec = asRecord(value);
  if (!rec && typeof value === "string") {
    try {
      rec = asRecord(JSON.parse(value));
    } catch {
      return null;
    }
  }
  if (!rec) return null;
  return rec.status === "dispatched" && rec.mode === "background" ? rec : null;
}

export function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}
