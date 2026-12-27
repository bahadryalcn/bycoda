import type { HarnessId } from "../../../shared/model/harnessIdentity";
import type { AgentModel, ModelSetting } from "../../../shared/model/agentModel";
import { attachProbedCatalogConsumer } from "../../../integrations/harness/core/probedCatalogStore";
import { readCachedCatalogs, writeCachedCatalog } from "./modelCatalogCache";
import { productProviderDefaults } from "../../../shared/model/productProviderDefaults";
import { withClaudeAdvisor } from "./claudeAdvisor";
import { withAutoCompactSettings } from "./autoCompact";
export { knownCompactSetting, withAutoCompactSettings, withAutoCompactToggle } from "./autoCompact";
import * as delegation from "../../../shared/model/host-contracts/delegation";
import { HARNESSES } from "../../../shared/model/harnessIdentity";
import { humanizeModelId } from "../../../shared/model/modelNameFromId";
import { loadProjectProviderSettings, projectDefaultAccountId } from "./projectProviders";
import { accountSessionDefaults } from "./accountSessionDefaults";
import { EFFORT_SETTING_IDS } from "../../../shared/model/machineProviderDefaults";
import {
  hasProbedHarnessAvailability,
  isHarnessAvailable,
} from "../../../integrations/harness/core/availabilityState";

export type {
  AgentModel,
  ModelSetting,
  ModelSettingChoice,
} from "../../../shared/model/agentModel";

export const MODELS: AgentModel[] = [
  {
    id: "claude:sonnet-5",
    harness: "claude",
    name: "Claude Sonnet 5",
    nativeId: "claude-sonnet-5",
  },
  {
    id: "claude:opus-5",
    harness: "claude",
    name: "Claude Opus 5",
    nativeId: "claude-opus-5",
  },
  {
    id: "claude:opus-5-5",
    harness: "claude",
    name: "Claude Opus 5.5",
    nativeId: "claude-opus-5-5",
  },
  {
    id: "claude:fable-5",
    harness: "claude",
    name: "Claude Fable 5",
    nativeId: "claude-fable-5",
  },
  {
    id: "claude:opus-4.6",
    harness: "claude",
    name: "Opus 4.6",
    nativeId: "claude-opus-4-6",
  },
  {
    id: "claude:sonnet-4.6",
    harness: "claude",
    name: "Sonnet 4.6",
    nativeId: "claude-sonnet-4-6",
  },
  {
    id: "claude:haiku-4.5",
    harness: "claude",
    name: "Haiku 4.5",
    nativeId: "claude-haiku-4-5",
  },
  {
    id: "claude:opus-4.5",
    harness: "claude",
    name: "Opus 4.5",
    nativeId: "claude-opus-4-5",
  },
  {
    id: "cursor:composer-2.5",
    harness: "cursor",
    name: "Composer 2.5",
    nativeId: "composer-2.5",
  },
  {
    id: "cursor:gpt-5.4",
    harness: "cursor",
    name: "GPT-5.4",
    nativeId: "gpt-5.4",
  },
  {
    id: "cursor:claude-sonnet-4-6",
    harness: "cursor",
    name: "Sonnet 4.6",
    nativeId: "claude-sonnet-4-6",
  },
  {
    id: "cursor:grok-4.6",
    harness: "cursor",
    name: "Cursor Grok 4.6",
    nativeId: "grok-4.6",
  },
  {
    id: "grok:grok-4.7",
    harness: "grok",
    name: "Grok 4.7",
    nativeId: "grok-4.7",
    contextWindow: 500_000,
    settings: [
      {
        id: "effort",
        label: "Reasoning",
        kind: "select",
        value: "high",
        options: [
          { value: "xhigh", label: "Extra High" },
          { value: "high", label: "High" },
          { value: "medium", label: "Medium" },
          { value: "low", label: "Low" },
        ],
      },
    ],
  },
  {
    id: "grok:grok-4.6",
    harness: "grok",
    name: "Grok 4.6",
    nativeId: "grok-4.6",
    contextWindow: 500_000,
    settings: [
      {
        id: "effort",
        label: "Reasoning",
        kind: "select",
        value: "high",
        options: [
          { value: "xhigh", label: "Extra High" },
          { value: "high", label: "High" },
          { value: "medium", label: "Medium" },
          { value: "low", label: "Low" },
        ],
      },
    ],
  },
  {
    id: "grok:grok-4.5",
    harness: "grok",
    name: "Grok 4.5",
    nativeId: "grok-4.5",
    contextWindow: 500_000,
    settings: [
      {
        id: "effort",
        label: "Reasoning",
        kind: "select",
        value: "high",
        options: [
          { value: "high", label: "High" },
          { value: "medium", label: "Medium" },
          { value: "low", label: "Low" },
        ],
      },
    ],
  },
  { id: "opencode:glm-5", harness: "opencode", name: "GLM 5" },
  { id: "opencode:minimax-m2.5", harness: "opencode", name: "MiniMax M2.5" },
  { id: "opencode:kimi-k2.5", harness: "opencode", name: "Kimi K2.5" },
  {
    id: "opencode:deepseek-v4-flash",
    harness: "opencode",
    name: "DeepSeek V4 Flash",
  },
  { id: "opencode:qwen-3.5", harness: "opencode", name: "Qwen 3.5" },
  { id: "opencode:grok-4.5", harness: "opencode", name: "Grok 4.5" },
  {
    id: "opencode:claude-sonnet-4.6",
    harness: "opencode",
    name: "Claude Sonnet 4.6",
  },
  { id: "opencode:gpt-5.4", harness: "opencode", name: "GPT-5.4" },
  {
    id: "pi:default",
    harness: "pi",
    name: "Default",
    nativeId: "",
  },
  {
    id: "omp:default",
    harness: "omp",
    name: "Default",
    nativeId: "",
  },
  {
    id: "fx:zai/glm-5.2-fast",
    harness: "fx",
    name: "GLM 5.2 Fast",
    nativeId: "zai/glm-5.2-fast",
  },
  {
    id: "hermes:default",
    harness: "hermes",
    name: "Configured model",
    nativeId: "",
  },
  {
    id: "antigravity:gemini-4-neon",
    harness: "antigravity",
    name: "Gemini 4 Neon",
    nativeId: "gemini-4-neon",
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
          { value: "xhigh", label: "Extra High" },
        ],
      },
    ],
  },
];

export const DEFAULT_MODEL_ID: Record<HarnessId, string> = {
  claude: "claude:sonnet-5",
  codex: "",
  cursor: "cursor:composer-2.5",
  grok: "grok:grok-4.7",
  opencode: "opencode:glm-5",
  pi: "pi:default",
  omp: "omp:default",
  fx: "fx:zai/glm-5.2-fast",
  hermes: "hermes:default",
  antigravity: "antigravity:gemini-4-neon",
  acp: "",
};

const FAVORITES_KEY = "bycoda.favoriteModels";
const MODEL_PICKER_TAB_KEY = "bycoda.modelPickerTab";
const HIDDEN_PICKER_PROVIDERS_KEY = "bycoda.hiddenPickerProviders";
const LAST_MODEL_KEY = "bycoda.lastModel";
const LAST_MODEL_SETTINGS_KEY = "bycoda.lastModelSettings";
const DEFAULT_MODELS_KEY = "bycoda.defaultModels";
const RECENT_MODELS_KEY = "bycoda.recentModels";
const DISABLED_MODELS_KEY = "bycoda.disabledModels";
const RECENT_MODEL_LIMIT = 6;

export type ModelPickerTab = "favorites" | HarnessId;

export type LastModelChoice = {
  harness: HarnessId;
  model: string;
};

export const HARNESS_ORDER: HarnessId[] = [
  "claude",
  "codex",
  "cursor",
  "grok",
  "opencode",
  "pi",
  "omp",
  "fx",
  "hermes",
  "antigravity",
  "acp",
];

const EMPTY_MODELS: AgentModel[] = [];

let overlays: Partial<Record<HarnessId, AgentModel[]>> = {};
let overlayDefaults: Partial<Record<HarnessId, string>> = {};
const provisional = new Set<HarnessId>();
let catalogVersion = 0;
const listeners = new Set<() => void>();

function emit() {
  catalogVersion += 1;
  baseByHarness = null;
  enabledByHarness = {};
  indexById = null;
  indexByIdentity = null;
  allCache = null;
  for (const listener of listeners) listener();
}

/** Subscribe to catalog changes (the `useSyncExternalStore` subscribe for model hooks). */
export function subscribeModels(onStoreChange: () => void): () => void {
  listeners.add(onStoreChange);
  return () => {
    listeners.delete(onStoreChange);
  };
}

/** Catalog version, the snapshot paired with `subscribeModels`. */
export function getModelSnapshot(): number {
  return catalogVersion;
}

export function setHarnessModels(harness: HarnessId, models: AgentModel[], live = true) {
  if (models.length === 0 && harness !== "acp") return;
  provisional[live ? "delete" : "add"](harness);
  const listed = models;
  models = foldFastVariants(models);
  models = models.map((model) => withAutoCompactSettings(withClaudeAdvisor(model, models)));
  const defaultId = pickDefaultId(harness, models);
  // Workspace windows re-broadcast unchanged catalogs on every request. An
  // identical live catalog is a no-op, so open pickers keep their keyboard row
  // and subscribers do not re-render for nothing.
  const current = overlays[harness];
  if (current && overlayDefaults[harness] === defaultId && sameModelCatalog(current, models)) {
    return;
  }
  overlays = { ...overlays, [harness]: models };
  overlayDefaults = { ...overlayDefaults, [harness]: defaultId };
  if (live) writeCachedCatalog(harness, listed);
  emit();
}

/** Grok reports speed as model ids; fold only an unambiguous same-provider pair. */
function foldFastVariants(models: AgentModel[]): AgentModel[] {
  const pairs = new Map<AgentModel, AgentModel>();
  for (const variant of models) {
    if (variant.harness !== "grok") continue;
    if (!/[-_ ]fast$/i.test(variant.nativeId ?? variant.id) || !/ fast$/i.test(variant.name))
      continue;
    const name = variant.name.replace(/ fast$/i, "").toLowerCase();
    const candidates = models.filter(
      (base) =>
        base !== variant &&
        base.harness === variant.harness &&
        base.provider?.id === variant.provider?.id &&
        base.name.toLowerCase() === name &&
        !base.settings?.some((setting) => setting.id === "fast"),
    );
    if (candidates.length === 1 && !pairs.has(candidates[0])) pairs.set(candidates[0], variant);
  }
  const variants = new Set(pairs.values());
  return models
    .filter((model) => !variants.has(model))
    .map((model) => {
      const variant = pairs.get(model);
      if (!variant) return model;
      return {
        ...model,
        fastVariant: { id: variant.id, nativeId: variant.nativeId ?? nativeIdFrom(variant.id) },
        settings: [
          ...(model.settings ?? []),
          {
            id: "fast",
            label: "Fast",
            kind: "toggle" as const,
            value: "false",
            options: [
              { value: "true", label: "On" },
              { value: "false", label: "Off" },
            ],
          },
        ],
      };
    });
}

/** A historical fast id retains its launch identity and resolves to base + Fast. */
function savedFastVariant(id: string, catalog: AgentModel[]): AgentModel | undefined {
  const base = catalog.find(
    (model) => model.fastVariant?.id === id || model.fastVariant?.nativeId === id,
  );
  return base
    ? {
        ...base,
        nativeId: base.fastVariant!.nativeId,
        settings: base.settings?.map((setting) =>
          setting.id === "fast" ? { ...setting, value: "true" } : setting,
        ),
      }
    : undefined;
}
/** Resolve a catalog Fast toggle to the actual CLI model identity. */
export function nativeModelIdWithSettings(
  modelId: string,
  settings?: Record<string, string>,
): string {
  const model = lookupModel(modelId) ?? findModelIdentity(modelId);
  if (!model?.fastVariant) return nativeModelId(model ?? modelId);
  const fast = settings?.fast ?? model.settings?.find((setting) => setting.id === "fast")?.value;
  if (fast === "true") return model.fastVariant.nativeId;
  // A historical fast selection may have been explicitly switched off.
  const base = allModels().find((item) => item.id === model.id);
  return nativeModelId(base ?? model);
}
function sameModelCatalog(a: AgentModel[], b: AgentModel[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
}
/** True after a live CLI catalog (not a `live = false` stand-in) replaced the bundled list. */
export function hasLiveCatalog(harness: HarnessId): boolean {
  return overlays[harness] != null && !provisional.has(harness);
}
/** Test seam. */
export function resetHarnessModelOverlays() {
  overlays = {};
  overlayDefaults = {};
  emit();
}
export function defaultModelId(harness: HarnessId): string {
  const product = productProviderDefaults(harness, modelsFor(harness)).model;
  if (product) return product;
  const id = overlayDefaults[harness] ?? DEFAULT_MODEL_ID[harness];
  if (!id || isModelEnabled(id)) return id;
  return pickDefaultId(harness, modelsFor(harness));
}
// Cache model indexes until emit invalidates them.
let baseByHarness: Partial<Record<HarnessId, AgentModel[]>> | null = null;
let allCache: AgentModel[] | null = null;
let indexById: Map<string, AgentModel> | null = null;
let indexByIdentity: Map<string, AgentModel> | null = null;
function baseModelsFor(harness: HarnessId): AgentModel[] {
  if (!baseByHarness) {
    const grouped: Partial<Record<HarnessId, AgentModel[]>> = {};
    for (const model of MODELS) {
      (grouped[model.harness] ??= []).push(
        withAutoCompactSettings(withClaudeAdvisor(model, MODELS)),
      );
    }
    baseByHarness = grouped;
  }
  return baseByHarness[harness] ?? EMPTY_MODELS;
}
/** Every model the harness reports, including ones the user turned off. */
export function catalogModelsFor(harness: HarnessId): AgentModel[] {
  return overlays[harness] ?? baseModelsFor(harness);
}
let enabledByHarness: Partial<Record<HarnessId, AgentModel[]>> = {};
/**
 * Models offered for new work: the catalog minus the ones turned off in
 * Settings. A harness with everything turned off keeps its full list, since an
 * empty list means "no catalog yet" to callers.
 */
export function modelsFor(harness: HarnessId): AgentModel[] {
  const cached = enabledByHarness[harness];
  if (cached) return cached;
  const catalog = catalogModelsFor(harness);
  const disabled = disabledModels();
  const enabled =
    disabled.size === 0 ? catalog : catalog.filter((model) => isModelEnabled(model.id));
  return (enabledByHarness[harness] = enabled.length > 0 ? enabled : catalog);
}
// Native host helpers also use this module without browser storage.
// Access stays inside each owner catch so browser SecurityError is reported.
function modelPreferenceStorage(): Storage | undefined {
  return "localStorage" in globalThis ? globalThis.localStorage : undefined;
}
let disabledCache: Set<string> | null = null;
function disabledModels(): Set<string> {
  if (disabledCache) return disabledCache;
  let ids: string[] = [];
  try {
    const parsed: unknown = JSON.parse(
      modelPreferenceStorage()?.getItem(DISABLED_MODELS_KEY) ?? "[]",
    );
    if (Array.isArray(parsed)) {
      ids = parsed.filter((id): id is string => typeof id === "string");
    }
  } catch (error) {
    console.warn("Model preferences storage failed", error);
    // private mode / malformed value
  }
  return (disabledCache = new Set(ids));
}
/** Ids turned off in Settings, for publishing to the Host. */
export function disabledModelIds(): string[] {
  return [...disabledModels()].sort();
}
function modelPreferenceKey(value: string): string {
  return value.startsWith("claude:")
    ? value.replace(/^claude:claude-/, "claude:").replace(/\./g, "-")
    : value;
}
export function isModelEnabled(id: string): boolean {
  const disabled = disabledModels();
  if (disabled.has(id)) return false;
  // Historic and host Claude catalogs use both dotted and CLI-style versions.
  return (
    !id.startsWith("claude:") ||
    ![...disabled].some((value) => modelPreferenceKey(value) === modelPreferenceKey(id))
  );
}
export function saveModelEnabled(id: string, enabled: boolean) {
  const next = new Set(disabledModels());
  if (enabled) {
    for (const saved of next) {
      if (modelPreferenceKey(saved) === modelPreferenceKey(id)) next.delete(saved);
    }
  } else next.add(id);
  try {
    modelPreferenceStorage()?.setItem(DISABLED_MODELS_KEY, JSON.stringify([...next]));
  } catch (error) {
    console.warn("Model preferences storage failed", error);
  }
  disabledCache = next;
  emit();
}
/** Test seam. */
export function resetDisabledModels() {
  disabledCache = null;
  emit();
}
// Another window (Settings, quick composer) may change the list. React Native's window has no DOM events.
if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
  window.addEventListener("storage", (event) => {
    if (event.key !== DISABLED_MODELS_KEY) return;
    disabledCache = null;
    emit();
  });
}
/** Includes turned-off models so existing conversations still resolve theirs. */
export function allModels(): AgentModel[] {
  return (allCache ??= HARNESS_ORDER.flatMap(catalogModelsFor));
}
export function findModel(id: string): AgentModel | undefined {
  if (!indexById) {
    const index = new Map<string, AgentModel>();
    // First writer wins, matching the previous `allModels().find(...)` order.
    for (const model of allModels()) {
      if (!index.has(model.id)) index.set(model.id, model);
    }
    indexById = index;
  }
  return indexById.get(id) ?? savedFastVariant(id, allModels());
}
/** Match id OR nativeId in catalog order, preserving the old linear-find collision precedence. */
export function findModelIdentity(id: string): AgentModel | undefined {
  if (!indexByIdentity) {
    const index = new Map<string, AgentModel>();
    for (const model of allModels()) {
      for (const key of [model.id, model.nativeId]) {
        if (key && !index.has(key)) index.set(key, model);
      }
    }
    indexByIdentity = index;
  }
  return indexByIdentity.get(id) ?? savedFastVariant(id, allModels());
}
/** The bundled list never changes, so index it once for `lookupModel`. */
const bundledById = new Map(MODELS.map((model) => [model.id, model]));
/**
 * Catalog entry for a saved model id, live list first and bundled list second.
 *
 * A live overlay replaces the bundled list rather than adding to it, so a
 * model the CLI stops advertising misses `findModel` entirely. Falling back to
 * the bundle keeps the full native id (`claude:opus-5-5` → `claude-opus-5-5`)
 * instead of re-deriving one from the key, which strips the provider prefix
 * and hands the CLI an id it rejects.
 */
function lookupModel(id: string): AgentModel | undefined {
  return findModel(id) ?? bundledById.get(id);
}
function withAliasSettings(model: AgentModel, available: AgentModel[]): AgentModel {
  if (model.settings) return model;
  const native = comparableNativeId(model.harness, model.nativeId ?? nativeIdFrom(model.id));
  const alias = available.find(
    (item) =>
      item.harness === model.harness &&
      item.settings &&
      item.aliasTarget != null &&
      comparableNativeId(item.harness, item.aliasTarget) === native,
  );
  return alias ? { ...model, settings: alias.settings } : model;
}

export type ModelResolutionCatalog = {
  all: AgentModel[];
  available: AgentModel[];
  fallback: AgentModel;
};
/** Snapshot of the inputs for one harness's saved model identity. */
export function modelResolutionCatalog(harness: HarnessId): ModelResolutionCatalog {
  const fallbackId = defaultModelId(harness);
  return {
    all: allModels(),
    available: catalogModelsFor(harness),
    fallback: (fallbackId ? findModel(fallbackId) : undefined) ?? modelsFor(harness)[0],
  };
}

export function resolveModel(harness: HarnessId, id?: string): AgentModel {
  return resolveModelFromCatalog(modelResolutionCatalog(harness), harness, id);
}

/** Pure resolver; retains saved identities and the catalog's enabled default. */
export function resolveModelFromCatalog(
  catalog: ModelResolutionCatalog,
  harness: HarnessId,
  id?: string,
): AgentModel {
  const { available } = catalog;
  if (id) {
    const exact = catalog.all.find((model) => model.id === id) ?? savedFastVariant(id, catalog.all);
    if (exact && exact.harness === harness) return exact;
    const slug = nativeIdFrom(harness === "claude" ? id.trim().replace(/\[1m\]$/i, "") : id);
    const byNative = available.find((model) => (model.nativeId ?? nativeIdFrom(model.id)) === slug);
    if (byNative) return byNative;
    const byEffortFamily = effortFamilyOf(available, slug);
    if (byEffortFamily) return byEffortFamily;
    // Keep moving Claude aliases as aliases until the CLI advertises them.
    if (harness === "claude" && /^(opus|sonnet|haiku)$/.test(slug)) {
      return {
        id: `claude:${slug}`,
        harness,
        name: `Claude ${slug.charAt(0).toUpperCase()}${slug.slice(1)}`,
        nativeId: slug,
      };
    }
    // A versioned id may differ only by Claude's provider prefix. Do not
    // resolve it to a moving alias or another version via a prefix match.
    const comparableSlug = comparableNativeId(harness, slug);
    const hits = available.filter((model) => {
      const native = model.nativeId ?? nativeIdFrom(model.id);
      const comparableNative = comparableNativeId(harness, native);
      return (
        comparableNative.startsWith(comparableSlug) || comparableSlug.startsWith(comparableNative)
      );
    });
    if (/\d/.test(comparableSlug)) {
      const same = hits.find(
        (model) =>
          comparableNativeId(harness, model.nativeId ?? nativeIdFrom(model.id)) === comparableSlug,
      );
      if (same) return same;
      if (
        harness !== "claude" &&
        hits.length === 1 &&
        !/\d/.test(comparableNativeId(harness, hits[0].nativeId ?? nativeIdFrom(hits[0].id)))
      )
        return hits[0];
    } else if (hits.length === 1) {
      return hits[0];
    } else if (hits.length > 0) {
      return hits[0];
    }
    const bundled = bundledById.get(id);
    if (bundled && bundled.harness === harness) return withAliasSettings(bundled, available);

    // A saved concrete Claude version may be absent from both catalogs.
    // Keep the requested id so a new session does not silently switch models.
    const requested = id.trim();
    if (harness === "claude" && /^claude:[a-z][a-z0-9-]*-\d/.test(requested)) {
      const nativeId = nativeIdForUnknownKey(requested);
      return withAliasSettings(
        { id: requested, harness, name: humanizeModelId(nativeId), nativeId },
        available,
      );
    }
  }
  // Codex has no built-in catalog. During startup, retain the saved model
  // until discovery finishes instead of borrowing another provider's model.
  if (available.length === 0) {
    const requested = id?.trim() ?? "";
    const modelId = requested && modelBelongsToHarness(harness, requested) ? requested : "";
    const nativeId = nativeIdFrom(modelId);
    return {
      id: modelId,
      harness,
      name: nativeId
        ? humanizeModelId(nativeId)
        : harness.charAt(0).toUpperCase() + harness.slice(1),
      nativeId,
    };
  }
  return catalog.fallback;
}

/**
 * A saved per-level id (`gemini-3.8-flash-low`) from before a catalog grouped its
 * levels into one model with a Reasoning setting offering that level.
 */
function effortFamilyOf(available: AgentModel[], slug: string): AgentModel | undefined {
  const cut = slug.lastIndexOf("-");
  if (cut <= 0) return undefined;
  const family = slug.slice(0, cut);
  const level = slug.slice(cut + 1);
  return available.find(
    (model) =>
      (model.nativeId ?? nativeIdFrom(model.id)) === family &&
      model.settings?.some(
        (setting) =>
          setting.id === "effort" && setting.options.some((option) => option.value === level),
      ),
  );
}

/** Budget fallback, not a provider limit: modern Codex/Claude get 128k; other
 * harnesses (including custom ACP endpoints) get 32k until discovery reports one.
 * A genuine oversized request is always left to the provider to reject. */
export function defaultHandoffContextWindow(harness: HarnessId): number {
  return harness === "codex" || harness === "claude" ? 128_000 : 32_000;
}

/** Exact discovered identity, then bundled identity, then a harness fallback.
 * Do not use resolveModel's picker fallback: an unrelated model's capacity may
 * be larger than the requested custom model's actual window. */
export function modelContextWindow(id: string): number | undefined;
export function modelContextWindow(id: string, harness: HarnessId): number;
export function modelContextWindow(id: string, harness?: HarnessId): number | undefined {
  const owner =
    harness ??
    findModelIdentity(id)?.harness ??
    (HARNESSES.includes(id.split(":")[0] as HarnessId) ? (id.split(":")[0] as HarnessId) : "acp");
  const nativeIdentity = (value: string) =>
    comparableNativeId(
      owner,
      owner === "claude" ? value.trim().replace(/\[1m\]$/i, "") : value.trim(),
    );
  // Only bycoda's owning-harness prefix is structural. Colons inside native
  // ids (provider:model, URLs, custom endpoints) distinguish different models.
  const keyIdentity = (value: string) =>
    nativeIdentity(
      value.trim().startsWith(`${owner}:`) ? value.trim().slice(owner.length + 1) : value,
    );
  const requested = keyIdentity(id);
  const matches = (model: AgentModel, alias = false) =>
    model.harness === owner &&
    (alias
      ? model.aliasTarget != null && nativeIdentity(model.aliasTarget) === requested
      : keyIdentity(model.id) === requested ||
        (model.nativeId != null && nativeIdentity(model.nativeId) === requested));
  const capacity = (models: AgentModel[], alias = false) =>
    models.find(
      (model) =>
        matches(model, alias) &&
        Number.isFinite(model.contextWindow) &&
        (model.contextWindow ?? 0) > 0,
    )?.contextWindow;
  return (
    capacity(overlays[owner] ?? []) ??
    capacity(overlays[owner] ?? [], true) ??
    capacity(MODELS) ??
    (harness ? defaultHandoffContextWindow(owner) : undefined)
  );
}

/** Explicit bycoda provider keys cannot cross adapters. Native/custom model ids
 * remain valid even when discovery has not advertised them yet. */
export function modelBelongsToHarness(harness: HarnessId, modelId: string): boolean {
  const requested = modelId.trim();
  const colon = requested.indexOf(":");
  if (colon < 0) return true;
  const owner = requested.slice(0, colon).toLowerCase() as HarnessId;
  return !HARNESSES.includes(owner) || owner === harness;
}

export function nativeModelId(model: AgentModel | string): string {
  if (typeof model !== "string") {
    return claudeNativeId(model.harness, model.nativeId ?? nativeIdFrom(model.id));
  }
  const found = lookupModel(model);
  if (found) {
    return claudeNativeId(found.harness, found.nativeId ?? nativeIdFrom(found.id));
  }
  return nativeIdForUnknownKey(model);
}

/**
 * Last-resort native id for a saved key no catalog knows.
 *
 * Every concrete Claude model is `claude-` plus a digit-bearing slug
 * (`claude:opus-5-5` → `claude-opus-5-5`); only family aliases (`opus`,
 * `sonnet`) reach the CLI bare. Reconstructing from that convention keeps the
 * provider prefix instead of emitting `opus-5-5`, which the CLI rejects.
 */
function nativeIdForUnknownKey(id: string): string {
  const trimmed = id.trim();
  const slug = nativeIdFrom(trimmed);
  if (!trimmed.toLowerCase().startsWith("claude:")) return slug;
  // Picker keys can use dotted versions (`opus-4.8`), while Claude's CLI
  // expects hyphenated native ids (`claude-opus-4-8`).
  return claudeNativeId("claude", slug.replace(/\.(?=\d)/g, "-"));
}

/**
 * Claude's CLI rejects digit-bearing slugs without the `claude-` prefix
 * (`opus-5-5` is invalid; `claude-opus-5-5` and the alias `opus` both work).
 * Live `list_models` can still advertise the short form as `value`.
 */
function claudeNativeId(harness: HarnessId, native: string): string {
  if (harness !== "claude" || !native || native.startsWith("claude-")) {
    return native;
  }
  return /\d/.test(native) ? `claude-${native}` : native;
}

export function defaultModelSettings(model: AgentModel): Record<string, string> {
  const settings: Record<string, string> = {};
  for (const setting of model.settings ?? []) settings[setting.id] = setting.value;
  return settings;
}

export function mergeModelSettings(
  model: AgentModel,
  current?: Record<string, string>,
): Record<string, string> {
  if (catalogModelsFor(model.harness).length === 0) return { ...current };
  const next = defaultModelSettings(model);
  if (!current) return next;
  for (const setting of model.settings ?? []) {
    const value = compatibleSettingValue(setting, current[setting.id]);
    if (value != null) next[setting.id] = value;
  }
  return delegation.carryCrossDelegation(current, next);
}

/** True for the select setting ids that control reasoning effort. */
export function isEffortSettingId(id: string): boolean {
  return EFFORT_SETTING_IDS.has(id);
}

/** The select setting that controls reasoning effort for this model, if any. */
export function modelEffortSetting(model: AgentModel): ModelSetting | undefined {
  return model.settings?.find(
    (setting) => setting.kind === "select" && EFFORT_SETTING_IDS.has(setting.id),
  );
}

export function modelEffortLabel(
  model: AgentModel,
  values?: Record<string, string>,
): string | undefined {
  const setting = modelEffortSetting(model);
  if (!setting) return undefined;
  const value = values?.[setting.id] ?? setting.value;
  return setting.options.find((option) => option.value === value)?.label ?? value;
}

/** Last chosen effort/fast/etc., applied to any model that supports those values. */
export function preferredModelSettings(
  model: AgentModel,
  current?: Record<string, string>,
): Record<string, string> {
  if (catalogModelsFor(model.harness).length === 0) return { ...current };
  return mergeModelSettings(model, {
    ...current,
    ...loadLastModelSettings(),
  });
}

export function loadLastModelSettings(): Record<string, string> {
  try {
    const raw = modelPreferenceStorage()?.getItem(LAST_MODEL_SETTINGS_KEY);
    if (!raw) return {};
    const settings = parseStringRecord(JSON.parse(raw));
    for (const key of [
      ...delegation.CROSS_DELEGATION_KEYS,
      "advisor",
      "subagentModel",
      delegation.DELEGATION_PARENT_KEY,
      delegation.BACKGROUND_OWNER_KEY,
      delegation.STARTED_BY_KEY,
    ])
      delete settings[key];
    return settings;
  } catch (error) {
    console.warn("Model preferences storage failed", error);
    return {};
  }
}

export function saveLastModelSettings(
  settings: Record<string, string>,
  mode: "overwrite" | "fill" = "overwrite",
) {
  const prev = loadLastModelSettings();
  const {
    [delegation.DELEGATION_PARENT_KEY]: _parent,
    [delegation.BACKGROUND_OWNER_KEY]: _owner,
    [delegation.STARTED_BY_KEY]: _starter,
    ...incoming
  } = parseStringRecord(settings);
  for (const key of [...delegation.CROSS_DELEGATION_KEYS, "advisor", "subagentModel"])
    delete incoming[key];
  const next = mode === "fill" ? { ...incoming, ...prev } : { ...prev, ...incoming };
  try {
    modelPreferenceStorage()?.setItem(LAST_MODEL_SETTINGS_KEY, JSON.stringify(next));
  } catch (error) {
    console.warn("Model preferences storage failed", error);
    // private mode / quota
  }
}

/** Compound launch id, e.g. `claude-opus-4-8[effort=high,fast=false]`. */
export function encodeModelLaunchId(modelId: string, settings?: Record<string, string>): string {
  const model = lookupModel(modelId);
  const native = nativeModelId(model ?? modelId);
  const defs = model?.settings ?? [];
  if (!native || defs.length === 0) return native;
  const parts = defs.map((setting) => `${setting.id}=${settings?.[setting.id] ?? setting.value}`);
  return `${native}[${parts.join(",")}]`;
}

export function loadFavoriteModels(): string[] {
  try {
    const raw = modelPreferenceStorage()?.getItem(FAVORITES_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((id): id is string => typeof id === "string");
  } catch (error) {
    console.warn("Model preferences storage failed", error);
    return [];
  }
}

export function saveFavoriteModels(ids: string[]) {
  try {
    modelPreferenceStorage()?.setItem(FAVORITES_KEY, JSON.stringify(ids));
  } catch (error) {
    console.warn("Model preferences storage failed", error);
    // private mode / quota
  }
}

function isHarnessId(value: string): value is HarnessId {
  return HARNESS_ORDER.includes(value as HarnessId);
}

export function loadModelPickerTab(): ModelPickerTab {
  try {
    const raw = modelPreferenceStorage()?.getItem(MODEL_PICKER_TAB_KEY);
    if (!raw) return "favorites";
    if (raw === "favorites") return "favorites";
    if (isHarnessId(raw)) return raw;
    return "favorites";
  } catch (error) {
    console.warn("Model preferences storage failed", error);
    return "favorites";
  }
}

export function saveModelPickerTab(tab: ModelPickerTab) {
  try {
    modelPreferenceStorage()?.setItem(MODEL_PICKER_TAB_KEY, tab);
  } catch (error) {
    console.warn("Model preferences storage failed", error);
    // private mode / quota
  }
}

let pickerVisibilityVersion = 0;
const pickerVisibilityListeners = new Set<() => void>();

function emitPickerVisibility() {
  pickerVisibilityVersion += 1;
  for (const listener of pickerVisibilityListeners) listener();
}

function pickerVisibilityStorageChanged(event: StorageEvent) {
  if (event.storageArea && event.storageArea !== localStorage) return;
  if (event.key === null || event.key === HIDDEN_PICKER_PROVIDERS_KEY) emitPickerVisibility();
}

export function subscribePickerVisibility(onStoreChange: () => void): () => void {
  pickerVisibilityListeners.add(onStoreChange);
  if (pickerVisibilityListeners.size === 1 && typeof window !== "undefined")
    window.addEventListener("storage", pickerVisibilityStorageChanged);
  return () => {
    pickerVisibilityListeners.delete(onStoreChange);
    if (!pickerVisibilityListeners.size && typeof window !== "undefined")
      window.removeEventListener("storage", pickerVisibilityStorageChanged);
  };
}

export function getPickerVisibilitySnapshot(): number {
  return pickerVisibilityVersion;
}

export function loadHiddenPickerProviders(): HarnessId[] {
  try {
    const raw = modelPreferenceStorage()?.getItem(HIDDEN_PICKER_PROVIDERS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((id): id is HarnessId => typeof id === "string" && isHarnessId(id));
  } catch (error) {
    console.warn("Model preferences storage failed", error);
    return [];
  }
}

export function isPickerProviderVisible(id: HarnessId): boolean {
  return !loadHiddenPickerProviders().includes(id);
}

export function savePickerProviderVisible(id: HarnessId, visible: boolean) {
  const hidden = new Set(loadHiddenPickerProviders());
  if (visible) hidden.delete(id);
  else hidden.add(id);
  try {
    modelPreferenceStorage()?.setItem(HIDDEN_PICKER_PROVIDERS_KEY, JSON.stringify([...hidden]));
  } catch (error) {
    console.warn("Model preferences storage failed", error);
    // private mode / quota
  }
  emitPickerVisibility();
}

/**
 * Installed providers the user has not hidden appear as picker tabs.
 * Before the first probe we keep them visible so the tab strip does not
 * collapse to Favorites and then jump once CLIs are found.
 */
export function showProviderInModelPicker(
  id: HarnessId,
  installed: boolean,
  probed: boolean,
): boolean {
  if (!isPickerProviderVisible(id)) return false;
  return !probed || installed;
}

export function modelPickerTabs(available: (id: HarnessId) => boolean): ModelPickerTab[] {
  return ["favorites", ...HARNESSES.filter(available)];
}

export function coerceModelPickerTab(
  tab: ModelPickerTab,
  available: (id: HarnessId) => boolean,
): ModelPickerTab {
  const tabs = modelPickerTabs(available);
  return tabs.includes(tab) ? tab : "favorites";
}

export function stepModelPickerTab(
  tab: ModelPickerTab,
  delta: -1 | 1,
  available: (id: HarnessId) => boolean,
): ModelPickerTab {
  const tabs = modelPickerTabs(available);
  if (tabs.length === 0) return tab;
  const index = tabs.indexOf(tab);
  const from = index < 0 ? 0 : index;
  return tabs[(from + delta + tabs.length) % tabs.length] ?? tab;
}

export function loadDefaultModels(): Partial<Record<HarnessId, string>> {
  try {
    const raw = modelPreferenceStorage()?.getItem(DEFAULT_MODELS_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    const out: Partial<Record<HarnessId, string>> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (isHarnessId(key) && typeof value === "string" && value) {
        out[key] = value;
      }
    }
    return out;
  } catch (error) {
    console.warn("Model preferences storage failed", error);
    return {};
  }
}

export function saveDefaultModel(harness: HarnessId, model: string) {
  const next = { ...loadDefaultModels(), [harness]: model };
  try {
    modelPreferenceStorage()?.setItem(DEFAULT_MODELS_KEY, JSON.stringify(next));
  } catch (error) {
    console.warn("Model preferences storage failed", error);
    // private mode / quota
  }
}

/** Replaces every provider's default model at once (machine defaults sync). */
export function replaceDefaultModels(next: Partial<Record<HarnessId, string>>): void {
  try {
    modelPreferenceStorage()?.setItem(DEFAULT_MODELS_KEY, JSON.stringify(next));
  } catch (error) {
    console.warn("Model preferences storage failed", error);
  }
}

export function preferredModelId(harness: HarnessId, accountId?: string): string {
  const saved = accountSessionDefaults(harness, accountId).model ?? loadDefaultModels()[harness];
  if (saved && isEnabledChoice(harness, saved)) return saved;
  const last = loadLastModelChoice();
  if (last?.harness === harness && isEnabledChoice(harness, last.model)) {
    return last.model;
  }
  return defaultModelId(harness);
}

/** False when a saved model id points at a model turned off in Settings. */
export function isEnabledChoice(harness: HarnessId, model: string): boolean {
  return isModelEnabled(resolveModel(harness, model).id);
}

/**
 * `preferred` unless the project hides it, in which case the first provider the
 * project still allows. Falls back to `preferred` when a project has hidden
 * everything, so a conversation always has a provider.
 */
export function firstEnabledHarness(cwd: string | undefined, preferred: HarnessId): HarnessId {
  const hidden = new Set(loadProjectProviderSettings(cwd).hidden ?? []);
  const enabled = (id: HarnessId) =>
    !hidden.has(id) &&
    showProviderInModelPicker(id, isHarnessAvailable(id), hasProbedHarnessAvailability());
  if (enabled(preferred)) return preferred;
  return HARNESSES.find(enabled) ?? preferred;
}

/** Provider + model new conversations should start with. */
export function defaultSessionChoice(cwd?: string): LastModelChoice {
  const project = loadProjectProviderSettings(cwd);
  const last = loadLastModelChoice();
  const harness = firstEnabledHarness(cwd, project.defaultHarness ?? last?.harness ?? "cursor");
  const model =
    [
      project.models?.[harness],
      project.defaultHarness === harness ? project.defaultModel : undefined,
    ].find((id) => id && isEnabledChoice(harness, id)) ??
    preferredModelId(harness, projectDefaultAccountId(cwd, harness));
  return { harness, model };
}

export function loadLastModelChoice(): LastModelChoice | null {
  try {
    const raw = modelPreferenceStorage()?.getItem(LAST_MODEL_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed === "object" &&
      parsed != null &&
      "harness" in parsed &&
      "model" in parsed &&
      typeof (parsed as LastModelChoice).harness === "string" &&
      typeof (parsed as LastModelChoice).model === "string" &&
      isHarnessId((parsed as LastModelChoice).harness)
    ) {
      return parsed as LastModelChoice;
    }
    return null;
  } catch (error) {
    console.warn("Model preferences storage failed", error);
    return null;
  }
}

export function saveLastModelChoice(harness: HarnessId, model: string) {
  saveDefaultModel(harness, model);
  try {
    modelPreferenceStorage()?.setItem(LAST_MODEL_KEY, JSON.stringify({ harness, model }));
  } catch (error) {
    console.warn("Model preferences storage failed", error);
    // private mode / quota
  }
}

/** Ids of the recently used models, newest first, whether or not they are still offered. */
export function loadRecentModelIds(): string[] {
  try {
    const parsed: unknown = JSON.parse(
      modelPreferenceStorage()?.getItem(RECENT_MODELS_KEY) ?? "[]",
    );
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((item: Partial<LastModelChoice> | null) =>
      typeof item?.model === "string" ? [item.model] : [],
    );
  } catch (error) {
    console.warn("Model preferences storage failed", error);
    return [];
  }
}

export function loadRecentModelChoices(): LastModelChoice[] {
  try {
    const raw = modelPreferenceStorage()?.getItem(RECENT_MODELS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const choices: LastModelChoice[] = [];
    for (const item of parsed) {
      if (
        typeof item !== "object" ||
        item == null ||
        !("harness" in item) ||
        !("model" in item) ||
        typeof (item as LastModelChoice).harness !== "string" ||
        typeof (item as LastModelChoice).model !== "string" ||
        !isHarnessId((item as LastModelChoice).harness)
      ) {
        continue;
      }
      const choice = item as LastModelChoice;
      if (!isEnabledChoice(choice.harness, choice.model)) continue;
      const key = `${choice.harness}\0${choice.model}`;
      if (seen.has(key)) continue;
      seen.add(key);
      choices.push(choice);
      if (choices.length === RECENT_MODEL_LIMIT) break;
    }
    return choices;
  } catch (error) {
    console.warn("Model preferences storage failed", error);
    return [];
  }
}

export function saveRecentModelChoice(harness: HarnessId, model: string): LastModelChoice[] {
  const next = [
    { harness, model },
    ...loadRecentModelChoices().filter(
      (choice) => choice.harness !== harness || choice.model !== model,
    ),
  ].slice(0, RECENT_MODEL_LIMIT);
  try {
    modelPreferenceStorage()?.setItem(RECENT_MODELS_KEY, JSON.stringify(next));
  } catch (error) {
    console.warn("Model preferences storage failed", error);
    // private mode / quota
  }
  return next;
}

function parseStringRecord(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === "string") out[key] = entry;
  }
  return out;
}

/** Cursor CLI uses `extra-high`; Claude uses `xhigh`. */
const SETTING_VALUE_ALIASES: Record<string, string> = {
  "extra-high": "xhigh",
  xhigh: "extra-high",
};

function compatibleSettingValue(
  setting: ModelSetting,
  value: string | undefined,
): string | undefined {
  if (value == null) return undefined;
  if (setting.options.some((option) => option.value === value)) return value;
  const alias = SETTING_VALUE_ALIASES[value];
  if (alias && setting.options.some((option) => option.value === alias)) {
    return alias;
  }
  return undefined;
}

function nativeIdFrom(id: string): string {
  const trimmed = id.trim();
  const colon = trimmed.indexOf(":");
  if (colon < 0) return trimmed;
  const owner = trimmed.slice(0, colon).toLowerCase() as HarnessId;
  if (!HARNESSES.includes(owner)) return trimmed;
  const slug = trimmed.slice(colon + 1);
  return owner === "claude" ? slug.replace(/\[1m\]$/i, "") : slug;
}

/** Match Claude ids with and without the provider prefix. */
function comparableNativeId(harness: HarnessId, id: string): string {
  return harness === "claude" ? id.replace(/^claude-/, "") : id;
}

function pickDefaultId(harness: HarnessId, models: AgentModel[]): string {
  if (harness === "claude") {
    return (
      models.find((model) => model.nativeId === "claude-sonnet-5")?.id ??
      models.find((model) => model.nativeId === "sonnet")?.id ??
      models.find((model) => model.id === DEFAULT_MODEL_ID.claude)?.id ??
      models[0]?.id ??
      DEFAULT_MODEL_ID.claude
    );
  }
  if (harness === "cursor") {
    return (
      models.find((model) => model.nativeId === "composer-2.5")?.id ??
      models.find((model) => model.nativeId === "default" || model.nativeId === "auto")?.id ??
      models[0]?.id ??
      DEFAULT_MODEL_ID.cursor
    );
  }
  if (harness === "codex") {
    return models[0]?.id ?? "";
  }
  if (harness === "grok") {
    return (
      models.find((model) => model.id === DEFAULT_MODEL_ID.grok)?.id ??
      models.find((model) => model.nativeId === "grok-4.6")?.id ??
      models[0]?.id ??
      DEFAULT_MODEL_ID.grok
    );
  }
  if (harness === "fx") {
    const preferred = [
      "zai/glm-5.2-fast",
      "zai/glm-5.2",
      "zai/glm-4.7-flash",
      "zai/glm-4.7",
      "openai/gpt-5.2",
    ];
    for (const nativeId of preferred) {
      const hit = models.find((model) => model.nativeId === nativeId);
      if (hit) return hit.id;
    }
    return (
      models.find((model) => model.id === DEFAULT_MODEL_ID.fx)?.id ??
      models[0]?.id ??
      DEFAULT_MODEL_ID.fx
    );
  }
  if (harness === "antigravity") {
    const preferred = [
      "gemini-4-neon",
      "gemini-4-carbon",
      "gemini-4-hydrogen",
      "gemini-3.8-flash",
      "gemini-3.8-flash-high",
    ];
    for (const nativeId of preferred) {
      const hit = models.find((model) => model.nativeId === nativeId);
      if (hit) return hit.id;
    }
    return (
      models.find((model) => model.id === DEFAULT_MODEL_ID.antigravity)?.id ??
      models[0]?.id ??
      DEFAULT_MODEL_ID.antigravity
    );
  }
  return (
    models.find((model) => model.id === DEFAULT_MODEL_ID[harness])?.id ??
    models[0]?.id ??
    DEFAULT_MODEL_ID[harness]
  );
}

// Last session's lists stand in until this run probes; probes already finished replay over them.
for (const [harness, models] of Object.entries(readCachedCatalogs()))
  setHarnessModels(harness as HarnessId, models, false);
attachProbedCatalogConsumer(setHarnessModels);
