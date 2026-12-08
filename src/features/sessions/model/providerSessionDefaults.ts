import { IMAGE_MODELS_KEY } from "../../../shared/model/host-contracts/image-models";
import {
  carryCrossDelegation,
  CROSS_ADVISOR_KEY,
  CROSS_SUBAGENT_MAX_EFFORT_KEY,
  CROSS_SUBAGENTS_KEY,
  pruneDelegationAccounts,
} from "../../../shared/model/host-contracts/delegation";
import {
  hasAuthoritativeProviderAccounts,
  providerAccountExists,
  supportsProviderAccounts,
} from "../../providers/public/providerAccounts";
import {
  loadProjectProviderSettings,
  normalizeProviderDefaults,
  projectDefaultAccountId,
  type ProviderSessionDefaults,
} from "./projectProviders";
import { loadLastModelSettings, modelEffortSetting, modelsFor, type AgentModel } from "./models";
import {
  ACCOUNT_DEFAULTS_KEY,
  accountSessionDefaults,
  accountSessionDefaultsSnapshot,
  newSessionAccountId,
  SESSION_DEFAULTS_CHANGE,
} from "./accountSessionDefaults";
import { productProviderDefaults } from "../../../shared/model/productProviderDefaults";
import { mergeProviderExtras } from "../../../shared/model/machineProviderDefaults";
import type { HarnessId } from "./session";

const KEY = "bycoda.providerSessionDefaults.v1";
const CHANGE = SESSION_DEFAULTS_CHANGE;

function hostDelegationSynced(): boolean {
  try {
    return localStorage.getItem("bycoda.hostDelegationSynced.v1") === "true";
  } catch {
    return false;
  }
}

/** Effective product values for presentation; these are not saved overrides. */
export function productSessionDefaults(
  harness: HarnessId,
  accountId?: string,
): ProviderSessionDefaults {
  const { model: _model, ...defaults } = productProviderDefaults(
    harness,
    modelsFor(harness),
    newSessionAccountId(harness, accountId),
  );
  return defaults;
}

export { mergeProviderExtras };

/** Product defaults plus saved global values, without account or project overrides. */
export function globalProviderSessionDefaults(
  harness: HarnessId,
  accountId?: string,
): ProviderSessionDefaults {
  const product = productSessionDefaults(harness, accountId);
  const global = loadGlobalSessionDefaults()[harness];
  return normalizeProviderDefaults({
    ...product,
    ...global,
    extras: mergeProviderExtras(harness, product.extras, global?.extras),
  });
}

export function loadGlobalSessionDefaults(): Partial<Record<HarnessId, ProviderSessionDefaults>> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    const out: Partial<Record<HarnessId, ProviderSessionDefaults>> = {};
    for (const [harness, entry] of Object.entries(value)) {
      if (entry && typeof entry === "object" && !Array.isArray(entry)) {
        out[harness as HarnessId] = normalizeProviderDefaults(entry);
      }
    }
    return out;
  } catch {
    return {};
  }
}

/**
 * Defaults for a new conversation: the provider's global values, then the account's own, then
 * the project's. Without an explicit account the project's account applies, else the
 * provider's default account.
 */
export function providerSessionDefaults(
  harness: HarnessId,
  cwd?: string,
  explicitAccountId?: string,
): ProviderSessionDefaults {
  const accountId = explicitAccountId ?? projectDefaultAccountId(cwd, harness);
  const product = productSessionDefaults(harness, accountId);
  const global = loadGlobalSessionDefaults()[harness];
  const { model: _model, ...account } = accountSessionDefaults(harness, accountId);
  const project = loadProjectProviderSettings(cwd).defaults?.[harness];
  const recent = loadLastModelSettings();
  const recentImage: Record<string, string> =
    !hostDelegationSynced() && recent[IMAGE_MODELS_KEY] != null
      ? { [IMAGE_MODELS_KEY]: recent[IMAGE_MODELS_KEY] }
      : {};
  const extras = [recentImage, global?.extras, account.extras, project?.extras].reduce<
    Record<string, string>
  >((base, override) => mergeProviderExtras(harness, base, override), product.extras ?? {});
  const prunedExtras = pruneDelegationAccounts(
    extras,
    (refHarness, refAccountId) =>
      supportsProviderAccounts(refHarness) &&
      hasAuthoritativeProviderAccounts(refHarness) &&
      !providerAccountExists(refHarness, refAccountId),
  );
  return normalizeProviderDefaults({
    ...product,
    ...global,
    ...account,
    ...project,
    extras: prunedExtras,
  });
}

/**
 * Applies the provider's default effort and extras to a fresh model selection.
 * Values the model does not offer are skipped.
 */
export function applySessionDefaults(
  model: AgentModel,
  settings: Record<string, string>,
  defaults: ProviderSessionDefaults,
): Record<string, string> {
  const next = { ...settings };
  const wanted: Record<string, string> = { ...defaults.extras };
  const effort = modelEffortSetting(model);
  if (effort && defaults.effort) wanted[effort.id] = defaults.effort;
  for (const setting of model.settings ?? []) {
    const value = wanted[setting.id];
    if (value && setting.options.some((option) => option.value === value)) {
      next[setting.id] = value;
    }
  }
  // An explicit empty selection overrides both recent settings and global defaults.
  for (const key of [
    CROSS_SUBAGENTS_KEY,
    CROSS_ADVISOR_KEY,
    CROSS_SUBAGENT_MAX_EFFORT_KEY,
    IMAGE_MODELS_KEY,
  ]) {
    if (defaults.extras?.[key] != null) delete next[key];
  }
  return carryCrossDelegation(defaults.extras, next);
}

export function saveGlobalSessionDefaults(
  harness: HarnessId,
  defaults: ProviderSessionDefaults,
): void {
  try {
    localStorage.setItem(
      KEY,
      JSON.stringify({
        ...loadGlobalSessionDefaults(),
        [harness]: normalizeProviderDefaults(defaults),
      }),
    );
  } catch {
    // Private mode / quota.
  }
  window.dispatchEvent(new CustomEvent(CHANGE));
}

/** Replaces every provider's global defaults at once (machine defaults sync). */
export function replaceGlobalSessionDefaults(
  next: Partial<Record<HarnessId, ProviderSessionDefaults>>,
): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // Private mode / quota: the next sync compares and tries again.
  }
  window.dispatchEvent(new CustomEvent(CHANGE));
}

/** Strips references to removed provider accounts from global provider defaults. */
export function pruneGlobalSessionDefaults(
  isRemoved: (harness: HarnessId, accountId: string) => boolean,
): boolean {
  const all = loadGlobalSessionDefaults();
  let changed = false;
  const next: Partial<Record<HarnessId, ProviderSessionDefaults>> = {};
  for (const [rawHarness, entry] of Object.entries(all)) {
    const harness = rawHarness as HarnessId;
    if (!entry) continue;
    const extras = pruneDelegationAccounts(entry.extras, isRemoved);
    if (extras !== entry.extras) changed = true;
    const cleaned = normalizeProviderDefaults({
      ...entry,
      ...(extras && Object.keys(extras).length ? { extras } : { extras: undefined }),
    });
    if (Object.keys(cleaned).length) next[harness] = cleaned;
    else if (Object.keys(entry).length) changed = true;
  }
  if (!changed) return false;
  replaceGlobalSessionDefaults(next);
  return true;
}

export function subscribeProviderSessionDefaults(listener: () => void): () => void {
  const storage = (event: StorageEvent) => {
    if (event.key === KEY || event.key === ACCOUNT_DEFAULTS_KEY || event.key === null) listener();
  };
  window.addEventListener(CHANGE, listener);
  window.addEventListener("storage", storage);
  return () => {
    window.removeEventListener(CHANGE, listener);
    window.removeEventListener("storage", storage);
  };
}

/** Include recent global settings only when migrating the renderer's delegation profile. */
export function providerSessionDefaultsSnapshot(includeRecent = false): string {
  return JSON.stringify([
    loadGlobalSessionDefaults(),
    accountSessionDefaultsSnapshot(),
    ...(includeRecent ? [loadLastModelSettings()] : []),
  ]);
}
