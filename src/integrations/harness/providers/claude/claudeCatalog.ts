import { killChild } from "../../core/child";
import {
  assertOptionalProviderProbeError,
  createProviderRetirementLedger,
  withProviderRetirement,
} from "../../core/providerRetirement";
import { applyProbedCatalog } from "../../core/catalogProbe";
import { homeDir } from "../../../../platform/tauri/fs";
import { defaultHarnessAccount } from "../../core/auth";
import { withClaudeAdvisor } from "../../../../features/sessions/model/claudeAdvisor";
import { effortLabel } from "../../../../shared/model/host-contracts/delegation";
import {
  hasLiveCatalog,
  type AgentModel,
  type ModelSetting,
} from "../../../../features/sessions/model/models";
import {
  createChildProcessHandle,
  execChild,
  resolveClaudeBinary,
  spawnChild,
  watchChild,
  writeChild,
} from "../../core/child";
import {
  asRecord,
  buildClaudeSpawnArgs,
  buildControlRequest,
  compareSemver,
  isClaudeInitMessage,
  listModelsFromControlResponse,
  MINIMUM_CLAUDE_FABLE_5_1_VERSION,
  MINIMUM_CLAUDE_FABLE_5_2_VERSION,
  MINIMUM_CLAUDE_FABLE_5_VERSION,
  MINIMUM_CLAUDE_OPUS_4_7_VERSION,
  MINIMUM_CLAUDE_OPUS_4_8_VERSION,
  MINIMUM_CLAUDE_OPUS_5_5_VERSION,
  MINIMUM_CLAUDE_OPUS_5_VERSION,
  MINIMUM_CLAUDE_SONNET_5_VERSION,
  parseClaudeVersion,
  parseControlResponse,
  parseJsonLine,
  stringField,
} from "./claudeProtocol";

const retirements = createProviderRetirementLedger("claude.catalog", killChild);

const EFFORT_LOW_TO_ULTRATHINK: ModelSetting = {
  id: "effort",
  label: "Reasoning",
  kind: "select",
  value: "high",
  options: [
    { value: "low", label: "Low" },
    { value: "medium", label: "Medium" },
    { value: "high", label: "High" },
    { value: "max", label: "Max" },
    { value: "ultrathink", label: "Ultrathink" },
  ],
};

const EFFORT_WITH_XHIGH: ModelSetting = {
  id: "effort",
  label: "Reasoning",
  kind: "select",
  value: "high",
  options: [
    { value: "low", label: "Low" },
    { value: "medium", label: "Medium" },
    { value: "high", label: "High" },
    { value: "xhigh", label: "Extra High" },
    { value: "max", label: "Max" },
    {
      value: "ultracode",
      label: "Ultracode",
    },
    { value: "ultrathink", label: "Ultrathink" },
  ],
};

const EFFORT_OPUS_47: ModelSetting = {
  id: "effort",
  label: "Reasoning",
  kind: "select",
  value: "xhigh",
  options: [
    { value: "low", label: "Low" },
    { value: "medium", label: "Medium" },
    { value: "high", label: "High" },
    { value: "xhigh", label: "Extra High" },
    { value: "max", label: "Max" },
    { value: "ultrathink", label: "Ultrathink" },
  ],
};

const FAST_MODE: ModelSetting = {
  id: "fast",
  label: "Fast",
  kind: "toggle",
  value: "false",
  options: [
    { value: "true", label: "On" },
    { value: "false", label: "Off" },
  ],
};

/** Claude Code thinks unless told not to, so On is what a model without this choice already does. */
const THINKING: ModelSetting = {
  id: "thinking",
  label: "Thinking",
  kind: "toggle",
  value: "true",
  options: [
    { value: "true", label: "On" },
    { value: "false", label: "Off" },
  ],
};

function contextWindow(defaultValue: "200k" | "1m"): ModelSetting {
  return {
    id: "context",
    label: "Context",
    kind: "select",
    value: defaultValue,
    options: [
      { value: "200k", label: "200k" },
      { value: "1m", label: "1M" },
    ],
  };
}

/** Fallback catalog when `list_models` is unavailable. */
export const CLAUDE_MODEL_CATALOG: AgentModel[] = [
  {
    id: "claude:fable-5-2",
    harness: "claude",
    name: "Claude Fable 5.2",
    nativeId: "claude-fable-5-2",
    settings: [EFFORT_WITH_XHIGH, contextWindow("1m")],
  },
  {
    id: "claude:fable-5-1",
    harness: "claude",
    name: "Claude Fable 5.1",
    nativeId: "claude-fable-5-1",
    settings: [EFFORT_WITH_XHIGH, contextWindow("1m")],
  },
  {
    id: "claude:fable-5",
    harness: "claude",
    name: "Claude Fable 5",
    nativeId: "claude-fable-5",
    settings: [EFFORT_WITH_XHIGH, contextWindow("1m")],
  },
  {
    id: "claude:opus-5",
    harness: "claude",
    name: "Claude Opus 5",
    nativeId: "claude-opus-5",
    settings: [EFFORT_WITH_XHIGH, FAST_MODE, contextWindow("1m")],
  },
  {
    id: "claude:opus-5-5",
    harness: "claude",
    name: "Claude Opus 5.5",
    nativeId: "claude-opus-5-5",
    settings: [EFFORT_WITH_XHIGH, FAST_MODE, contextWindow("1m")],
  },
  {
    id: "claude:sonnet-5",
    harness: "claude",
    name: "Claude Sonnet 5",
    nativeId: "claude-sonnet-5",
    settings: [EFFORT_WITH_XHIGH, contextWindow("200k")],
  },
  {
    id: "claude:opus-4.8",
    harness: "claude",
    name: "Claude Opus 4.8",
    nativeId: "claude-opus-4-8",
    settings: [EFFORT_WITH_XHIGH, FAST_MODE],
  },
  {
    id: "claude:opus-4.7",
    harness: "claude",
    name: "Claude Opus 4.7",
    nativeId: "claude-opus-4-7",
    settings: [EFFORT_OPUS_47, FAST_MODE],
  },
  {
    id: "claude:opus-4.6",
    harness: "claude",
    name: "Claude Opus 4.6",
    nativeId: "claude-opus-4-6",
    settings: [EFFORT_LOW_TO_ULTRATHINK, FAST_MODE, contextWindow("1m")],
  },
  {
    id: "claude:sonnet-4.6",
    harness: "claude",
    name: "Claude Sonnet 4.6",
    nativeId: "claude-sonnet-4-6",
    settings: [EFFORT_LOW_TO_ULTRATHINK, contextWindow("200k")],
  },
  {
    id: "claude:opus-4.5",
    harness: "claude",
    name: "Claude Opus 4.5",
    nativeId: "claude-opus-4-5",
    settings: [
      {
        id: "effort",
        label: "Reasoning",
        kind: "select",
        value: "high",
        options: [
          { value: "low", label: "Low" },
          { value: "medium", label: "Medium" },
          { value: "high", label: "High" },
          { value: "max", label: "Max" },
        ],
      },
      FAST_MODE,
    ],
  },
  {
    id: "claude:haiku-4.5",
    harness: "claude",
    name: "Claude Haiku 4.5",
    nativeId: "claude-haiku-4-5",
    settings: [THINKING],
  },
];

const PROBE_ID = "bycoda-claude-probe";
const LIST_MODELS_REQUEST_ID = "bycoda_list_models";
const INIT_REQUEST_ID = "bycoda_init";
const DISCOVERY_TIMEOUT_MS = 15_000;

let inflight: Promise<void> | null = null;
const probeRetryAt = new Map<string, number>();

/** `accountId` is the default account the window named; the Host cannot read the window's list. */
export function refreshClaudeCatalog(accountId?: string): Promise<void> {
  if (inflight) return inflight;
  inflight = discoverClaudeCatalog(undefined, accountId)
    .then(({ models, live }) => {
      // A timed-out probe must not replace a live list with the static fallback, and
      // it is not a refresh: reject so the earlier list is reported as retained.
      if (!live && hasLiveCatalog("claude")) {
        throw new Error("Claude live model discovery did not answer in time.");
      }
      applyProbedCatalog("claude", models, live);
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

export async function discoverClaudeModels(workingDirectory?: string): Promise<AgentModel[]> {
  return (await discoverClaudeCatalog(workingDirectory)).models;
}

/** `live` is false when the version-gated fallback stands in for `list_models`. */
export async function discoverClaudeCatalog(
  workingDirectory?: string,
  accountId?: string,
): Promise<{ models: AgentModel[]; live: boolean }> {
  const fallback = async () => ({
    models: await discoverViaVersion(workingDirectory),
    live: false,
  });
  const { path } = await resolveClaudeBinary();
  if ((probeRetryAt.get(path) ?? 0) > Date.now()) return fallback();
  const listed = await discoverViaListModels(workingDirectory, path, accountId).catch(
    (error: unknown) => {
      assertOptionalProviderProbeError(error);
      console.debug("[bycoda] claude list_models catalog failed", error);
      // A hung CLI probe should not cost another 15 seconds for every project.
      // Authentication errors remain immediately retryable after signing in.
      if (error instanceof Error && /timed out/.test(error.message)) {
        if (probeRetryAt.size >= 32) probeRetryAt.delete(probeRetryAt.keys().next().value!);
        probeRetryAt.set(path, Date.now() + 5 * 60_000);
      }
      return [];
    },
  );
  if (listed.length > 0) return { models: listed, live: true };
  return fallback();
}

async function discoverViaListModels(
  workingDirectory?: string,
  binaryPath?: string,
  accountId?: string,
): Promise<AgentModel[]> {
  const path = binaryPath ?? (await resolveClaudeBinary()).path;
  const cwd = workingDirectory ?? (await homeDir());
  const sessionId = crypto.randomUUID();
  const probeId = `${PROBE_ID}-${sessionId}`;
  const child = retirements.admit(
    createChildProcessHandle(probeId, undefined, "management"),
    "claude.catalog",
  );

  let listed: ((models: AgentModel[]) => void) | null = null;
  let failed: ((error: Error) => void) | null = null;
  const pending = new Promise<AgentModel[]>((resolve, reject) => {
    listed = resolve;
    failed = reject;
  });

  let asked = false;
  const ask = () => {
    if (asked) return;
    asked = true;
    void writeChild(
      child,
      JSON.stringify(buildControlRequest(LIST_MODELS_REQUEST_ID, { subtype: "list_models" })),
    ).catch((error: unknown) => {
      assertOptionalProviderProbeError(error);
      failed?.(error instanceof Error ? error : new Error(String(error)));
    });
  };

  const stop = () => {
    return retirements.retire([child]);
  };

  watchChild(
    child,
    (line) => {
      const rec = parseJsonLine(line);
      if (!rec) return;
      if (isClaudeInitMessage(rec)) ask();
      const init = parseControlResponse(rec);
      if (init?.ok && init.requestId === INIT_REQUEST_ID) ask();
      const rows = listModelsFromControlResponse(rec, LIST_MODELS_REQUEST_ID);
      if (rows) listed?.(modelsFromClaudeListModels(rows));
    },
    () => failed?.(new Error("Claude Code catalog probe exited")),
  );

  return withProviderRetirement(
    async () => {
      await spawnChild(
        child,
        path,
        buildClaudeSpawnArgs({ isolated: true, sessionId }),
        cwd,
        // A signed-out profile lists only generic aliases; probe the session account.
        accountId
          ? { provider: "claude" as const, id: accountId }
          : defaultHarnessAccount("claude"),
        "claude",
      );
      pending.catch(() => undefined);
      return await withTimeout(
        DISCOVERY_TIMEOUT_MS,
        (async () => {
          await writeChild(
            child,
            JSON.stringify(buildControlRequest(INIT_REQUEST_ID, { subtype: "initialize" })),
          );
          return pending;
        })(),
        () => {
          void stop();
        },
      );
    },
    async () => {
      await stop();
    },
  );
}

async function discoverViaVersion(workingDirectory?: string): Promise<AgentModel[]> {
  const { path } = await resolveClaudeBinary();
  const cwd = workingDirectory ?? (await homeDir());
  const versionOut = await execChild(path, ["--version"], cwd, "claude", undefined, "management");
  const version = parseClaudeVersion(versionOut);
  return modelsForClaudeVersion(version);
}

function withTimeout<T>(ms: number, promise: Promise<T>, onTimeout: () => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      onTimeout();
      reject(new Error("Claude Code catalog probe timed out"));
    }, ms);
    promise.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

/** Map a `list_models` payload into the picker catalog. */
export function modelsFromClaudeListModels(raw: unknown): AgentModel[] {
  const rows = Array.isArray(raw)
    ? raw
    : Array.isArray(asRecord(raw)?.models)
      ? (asRecord(raw)?.models as unknown[])
      : [];
  const models: AgentModel[] = [];
  const seen = new Set<string>();
  for (const item of rows) {
    const model = modelFromListRow(item);
    if (!model) continue;
    const key = model.nativeId ?? model.id;
    if (seen.has(key)) continue;
    seen.add(key);
    models.push(withClaudeAdvisor(model));
  }
  return models.map((model) => withClaudeAdvisor(model, models));
}

function modelFromListRow(raw: unknown): AgentModel | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  if (rec.disabled === true) return null;
  const value = stringField(rec, "value") ?? "";
  if (!value || value === "default" || value.startsWith("cc-update-required")) {
    return null;
  }
  const resolved = stringField(rec, "resolvedModel") ?? "";
  const fromValue = splitClaudeModelValue(value);
  const fromResolved = splitClaudeModelValue(resolved);
  const nativeId = claudeLaunchId(fromValue.id, fromResolved.id);
  if (!nativeId) return null;

  const displayName = stringField(rec, "displayName") ?? "";
  const description = stringField(rec, "description") ?? "";
  const name = pickerName(displayName, description, nativeId, fromResolved.id);
  const settings = settingsFromListRow(rec, fromValue.context1m || fromResolved.context1m);
  const capacity = [rec.contextWindow, rec.context_window].find(
    (value): value is number => typeof value === "number" && Number.isFinite(value) && value > 0,
  );

  return {
    id: claudeCatalogId(nativeId),
    harness: "claude",
    name,
    nativeId,
    ...(capacity ? { contextWindow: capacity } : {}),
    ...(fromResolved.id && fromResolved.id !== nativeId ? { aliasTarget: fromResolved.id } : {}),
    ...(settings.length > 0 ? { settings } : {}),
  };
}

function settingsFromListRow(rec: Record<string, unknown>, context1m: boolean): ModelSetting[] {
  const settings: ModelSetting[] = [];
  const levels = advertisedEffortLevels(rec);
  if (rec.supportsEffort === true || levels.length > 0) {
    settings.push(effortSetting(levels));
  } else if (rec.supportsAdaptiveThinking === true || rec.supportsThinkingOff === true) {
    settings.push(THINKING);
  }
  if (rec.supportsFastMode === true) settings.push(FAST_MODE);
  if (context1m) settings.push(contextWindow("1m"));
  return settings;
}

function advertisedEffortLevels(rec: Record<string, unknown>): string[] {
  const raw = rec.supportedEffortLevels;
  if (!Array.isArray(raw)) return [];
  return raw.filter((level): level is string => typeof level === "string" && level.trim() !== "");
}

function effortSetting(levels: string[]): ModelSetting {
  const options = (levels.length > 0 ? levels : ["low", "medium", "high", "max"]).map((value) => ({
    value,
    label: effortLabel(value),
  }));
  if (options.some((option) => option.value === "xhigh")) {
    options.push({ value: "ultracode", label: "Ultracode" });
  }
  options.push({ value: "ultrathink", label: "Ultrathink" });
  const defaultValue = options.some((option) => option.value === "high")
    ? "high"
    : (options[0]?.value ?? "high");
  return {
    id: "effort",
    label: "Reasoning",
    kind: "select",
    value: defaultValue,
    options,
  };
}

function pickerName(
  displayName: string,
  description: string,
  fallback: string,
  resolvedModel: string,
): string {
  const name = displayName.trim();
  const head = description.split("·")[0]?.trim() ?? "";
  let picked = name || head || fallback;
  if (
    head &&
    name &&
    head.toLowerCase().startsWith(name.toLowerCase()) &&
    head.length > name.length
  ) {
    picked = head;
  }
  return qualifyClaudeAliasName(picked, resolvedModel);
}

/**
 * Claude's live catalog can name a moving alias only as "Opus" while also
 * reporting its concrete target as `claude-opus-5-5`. Keep the alias for CLI
 * launches, but include the resolved version in the label so model releases do
 * not silently look like the previous generation.
 */
function qualifyClaudeAliasName(name: string, resolvedModel: string): string {
  const resolved = resolvedClaudeModelName(resolvedModel);
  if (!resolved) return name;

  const family = escapeRegExp(resolved.family);
  const match = new RegExp(`^(Claude\\s+)?(${family})(.*)$`, "i").exec(name);
  if (!match) return name;

  const suffix = match[3] ?? "";
  // A catalog-supplied version is more authoritative than our interpretation
  // of the concrete id. Otherwise, enrich any generic alias variation.
  if (/^\s+v?\d+(?:[.-]\d+)*/i.test(suffix)) return name;
  return `${match[1] ?? ""}${match[2]} ${resolved.version}${suffix}`;
}

function resolvedClaudeModelName(model: string): { family: string; version: string } | null {
  const { id } = splitClaudeModelValue(model);
  if (!id.toLowerCase().startsWith("claude-")) return null;
  const parts = id.slice("claude-".length).split("-");
  const versionStart = parts.findIndex(
    (part) => /^\d+(?:\.\d+)*$/.test(part) && !/^\d{8}$/.test(part),
  );
  if (versionStart <= 0) return null;

  const version: string[] = [];
  for (const part of parts.slice(versionStart)) {
    if (!/^\d+(?:\.\d+)*$/.test(part) || /^\d{8}$/.test(part)) break;
    version.push(...part.split("."));
  }
  if (version.length === 0) return null;

  const family = parts
    .slice(0, versionStart)
    .map((part) => `${part[0]?.toUpperCase() ?? ""}${part.slice(1).toLowerCase()}`)
    .join(" ");
  return { family, version: version.join(".") };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function splitClaudeModelValue(value: string): {
  id: string;
  context1m: boolean;
} {
  const match = /^(.*)\[1m\]$/i.exec(value.trim());
  if (match?.[1]?.trim()) return { id: match[1].trim(), context1m: true };
  return { id: value.trim(), context1m: false };
}

function claudeCatalogId(nativeId: string): string {
  const slug = nativeId.startsWith("claude-") ? nativeId.slice("claude-".length) : nativeId;
  return `claude:${slug}`;
}

/**
 * `--model` argument for a `list_models` row.
 *
 * Claude advertises family aliases (`opus`) that must stay bare, and concrete
 * ids that need the `claude-` prefix. A versioned `value` of `opus-5-5` is
 * not a valid CLI model name; prefer `resolvedModel` when it is the full id,
 * otherwise restore the prefix.
 */
function claudeLaunchId(valueId: string, resolvedId: string): string {
  const nativeId = valueId || resolvedId;
  if (!nativeId) return "";
  if (nativeId.startsWith("claude-") || !/\d/.test(nativeId)) return nativeId;
  return resolvedId.startsWith("claude-") ? resolvedId : `claude-${nativeId}`;
}

export function modelsForClaudeVersion(version: string | null | undefined): AgentModel[] {
  const models = CLAUDE_MODEL_CATALOG.filter((model) => {
    const slug = model.nativeId ?? "";
    if (slug === "claude-fable-5-2") {
      return version ? compareSemver(version, MINIMUM_CLAUDE_FABLE_5_2_VERSION) >= 0 : false;
    }
    if (slug === "claude-fable-5-1") {
      return version ? compareSemver(version, MINIMUM_CLAUDE_FABLE_5_1_VERSION) >= 0 : false;
    }
    if (slug === "claude-opus-5-5") {
      return version ? compareSemver(version, MINIMUM_CLAUDE_OPUS_5_5_VERSION) >= 0 : false;
    }
    if (slug === "claude-opus-5") {
      return version ? compareSemver(version, MINIMUM_CLAUDE_OPUS_5_VERSION) >= 0 : false;
    }
    if (slug === "claude-sonnet-5") {
      return version ? compareSemver(version, MINIMUM_CLAUDE_SONNET_5_VERSION) >= 0 : false;
    }
    if (slug === "claude-fable-5") {
      return version ? compareSemver(version, MINIMUM_CLAUDE_FABLE_5_VERSION) >= 0 : false;
    }
    if (slug === "claude-opus-4-8") {
      return version ? compareSemver(version, MINIMUM_CLAUDE_OPUS_4_8_VERSION) >= 0 : false;
    }
    if (slug === "claude-opus-4-7") {
      return version ? compareSemver(version, MINIMUM_CLAUDE_OPUS_4_7_VERSION) >= 0 : false;
    }
    return true;
  });
  return models.map((model) => withClaudeAdvisor(model, models));
}
