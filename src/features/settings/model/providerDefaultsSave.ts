import { errorText } from "../../../shared/lib/errors";
import type { HarnessId } from "../../../shared/model/harnessIdentity";
import {
  MODEL_ROUTING_DELEGATION_KEYS,
  type ModelRoutingState,
} from "../../../shared/model/host-contracts/model-routing";
import { refreshRendererDelegation } from "../../model-routing/public/delegation";
import { publishRemoteProjectDefaults } from "../../connections/public/remoteProjectDefaults";
import {
  persistProviderPreference,
  type ProviderPreferenceOutcome,
} from "../../providers/public/providerPreferenceOutcome";
import {
  defaultModelId,
  loadDefaultModels,
  loadHiddenPickerProviders,
  loadLastModelChoice,
  saveDefaultModel,
  saveLastModelChoice,
  savePickerProviderVisible,
} from "../../sessions/public/models";
import {
  clearProjectDefault,
  clearProjectModelChoice,
  loadOwnProjectProviderSettings,
  normalizeProviderDefaults,
  projectProviderSettingsPersisted,
  setProjectDefaultModel,
  setProjectDefaultProvider,
  setProjectProviderAccount,
  setProjectProviderHidden,
  setProjectSessionDefaults,
} from "../../sessions/public/projectProviders";
import {
  defaultProviderAccountId,
  providerAccounts,
  setDefaultProviderAccount,
  supportsProviderAccounts,
} from "../../providers/public/providerAccounts";
import {
  accountSessionDefaults,
  loadGlobalSessionDefaults,
  normalizeAccountDefaults,
  providerSessionDefaultsSnapshot,
  saveAccountSessionDefaults,
  saveGlobalSessionDefaults,
  type AccountSessionDefaults,
} from "../../sessions/public/providerSessionDefaults";
import {
  overlaySessionDefaults,
  parseAccountDraftKey,
  targetStoreKey,
  type DefaultsDraft,
  type DefaultsTarget,
  type ProviderDefaultsChange,
} from "./providerDefaultsDraft";

/** The model new conversations use for a provider when no project overrides it. */
export function globalModelFor(harness: HarnessId): string {
  const choice = loadLastModelChoice();
  return (
    loadDefaultModels()[harness] ??
    (choice?.harness === harness ? choice.model : defaultModelId(harness))
  );
}

/** The model a project stores for a provider; undefined when it follows Global. */
export function storedProjectModel(project: string, harness: HarnessId): string | undefined {
  const settings = loadOwnProjectProviderSettings(project);
  return (
    settings.models?.[harness] ??
    (settings.defaultHarness === harness ? settings.defaultModel : undefined)
  );
}

const sessionChanged = (change: ProviderDefaultsChange) =>
  change.effort !== undefined || change.runtimeMode !== undefined || change.extras !== undefined;

const json = (value: unknown) => JSON.stringify(value ?? {});

function storedAccountIds(harness: HarnessId): string[] {
  const ids = new Set<string>();
  if (supportsProviderAccounts(harness)) {
    for (const account of providerAccounts(harness)) ids.add(account.id);
    ids.add(defaultProviderAccountId(harness));
  }
  try {
    const [, accountsJson] = JSON.parse(providerSessionDefaultsSnapshot()) as [unknown, string];
    const all = JSON.parse(accountsJson) as Record<string, Record<string, unknown> | undefined>;
    for (const id of Object.keys(all[harness] ?? {})) ids.add(id);
  } catch {
    // Malformed snapshot: registered providerAccounts are still covered above.
  }
  return [...ids];
}

/** Drops portable account fields that a Global "All providers" save explicitly overwrote. */
function withoutOverriddenAccountFields(
  defaults: AccountSessionDefaults,
  providerChange: ProviderDefaultsChange | undefined,
): AccountSessionDefaults {
  if (!providerChange) return defaults;
  const next: AccountSessionDefaults = { ...defaults };
  if (providerChange.effort !== undefined) delete next.effort;
  if (providerChange.runtimeMode !== undefined) delete next.runtimeMode;
  if (providerChange.extras && next.extras) {
    const extras = { ...next.extras };
    for (const [id, value] of Object.entries(providerChange.extras)) {
      if (value !== undefined) delete extras[id];
    }
    if (Object.keys(extras).length) next.extras = extras;
    else delete next.extras;
  }
  return normalizeAccountDefaults(next);
}

function writeGlobal(draft: DefaultsDraft, checks: (() => boolean)[]) {
  for (const [harness, accountId] of Object.entries(draft.defaultAccounts ?? {})) {
    if (!supportsProviderAccounts(harness as HarnessId)) continue;
    const provider = harness as Parameters<typeof setDefaultProviderAccount>[0];
    setDefaultProviderAccount(provider, accountId);
    checks.push(() => defaultProviderAccountId(provider) === accountId);
  }
  for (const [harness, change] of Object.entries(draft.providers) as [
    HarnessId,
    ProviderDefaultsChange,
  ][]) {
    const model = change.model;
    if (typeof model === "string") {
      const follows = loadLastModelChoice()?.harness === harness;
      saveDefaultModel(harness, model);
      if (follows) saveLastModelChoice(harness, model);
      checks.push(() => loadDefaultModels()[harness] === model);
    }
    if (sessionChanged(change)) {
      const next = normalizeProviderDefaults(
        overlaySessionDefaults(loadGlobalSessionDefaults()[harness] ?? {}, change),
      );
      saveGlobalSessionDefaults(harness, next);
      checks.push(() => json(loadGlobalSessionDefaults()[harness]) === json(next));
      if (draft.providerScope === "all") {
        for (const accountId of storedAccountIds(harness)) {
          const current = accountSessionDefaults(harness, accountId);
          const cleared = withoutOverriddenAccountFields(current, change);
          if (json(current) === json(cleared)) continue;
          saveAccountSessionDefaults(harness, accountId, cleared);
          checks.push(() => json(accountSessionDefaults(harness, accountId)) === json(cleared));
        }
      }
    }
    if (change.hidden !== undefined) {
      const hidden = change.hidden;
      savePickerProviderVisible(harness, !hidden);
      checks.push(() => loadHiddenPickerProviders().includes(harness) === hidden);
    }
  }
  const provider = draft.defaultProvider;
  if (provider) {
    const model = globalModelFor(provider);
    saveLastModelChoice(provider, model);
    checks.push(() => loadLastModelChoice()?.harness === provider);
  }
}

function writeProject(project: string, draft: DefaultsDraft) {
  if (draft.defaultProvider === null) clearProjectDefault(project);
  for (const [harness, change] of Object.entries(draft.providers) as [
    HarnessId,
    ProviderDefaultsChange,
  ][]) {
    if (typeof change.model === "string") setProjectDefaultModel(project, harness, change.model);
    else if (change.model === null) clearProjectModelChoice(project, harness);
    if (sessionChanged(change)) {
      const stored = loadOwnProjectProviderSettings(project).defaults?.[harness] ?? {};
      setProjectSessionDefaults(project, harness, overlaySessionDefaults(stored, change));
    }
    if (change.hidden !== undefined) setProjectProviderHidden(project, harness, change.hidden);
    if (change.account !== undefined)
      setProjectProviderAccount(project, harness, change.account ?? undefined);
  }
  const provider = draft.defaultProvider;
  if (provider) {
    const model = storedProjectModel(project, provider) ?? globalModelFor(provider);
    setProjectDefaultProvider(project, provider, model);
  }
}

function writeAccounts(draft: DefaultsDraft, checks: (() => boolean)[], clearOverridden = false) {
  for (const [key, change] of Object.entries(draft.accounts)) {
    const { harness, accountId } = parseAccountDraftKey(key);
    const { model, ...own } = accountSessionDefaults(harness, accountId);
    const merged = normalizeAccountDefaults({
      ...overlaySessionDefaults(own, change),
      model: change.model === undefined ? model : (change.model ?? undefined),
    });
    const next = clearOverridden
      ? withoutOverriddenAccountFields(merged, draft.providers[harness])
      : merged;
    saveAccountSessionDefaults(harness, accountId, next);
    checks.push(() => json(accountSessionDefaults(harness, accountId)) === json(next));
  }
}

/**
 * Writes the change set to the target, then reads it back. Storage that refuses the write
 * reports "unsaved" so the page keeps the draft and offers a retry.
 */
export function saveDefaultsDraft(
  draft: DefaultsDraft,
  target: DefaultsTarget,
): ProviderPreferenceOutcome {
  const checks: (() => boolean)[] = [];
  return persistProviderPreference(
    () => {
      const key = targetStoreKey(target);
      if (!key) {
        writeAccounts(draft, checks, draft.providerScope === "all");
        writeGlobal(draft, checks);
        return;
      }
      writeAccounts(draft, checks, false);
      // A group writes its own layer once; its projects resolve through it.
      writeProject(key, draft);
      checks.push(projectProviderSettingsPersisted);
    },
    () => checks.every((check) => check()),
  );
}

/** Attempts every target and keeps refused writes available for a targeted retry. */
export function saveDefaultsTargets(
  draft: DefaultsDraft,
  targets: readonly DefaultsTarget[],
  save = saveDefaultsDraft,
) {
  const saved: DefaultsTarget[] = [];
  const failed: { target: DefaultsTarget; message: string }[] = [];
  for (const target of targets) {
    try {
      const outcome = save(draft, target);
      if (outcome.state === "saved") saved.push(target);
      else failed.push({ target, message: outcome.message });
    } catch (error) {
      failed.push({ target, message: errorText(error) });
    }
  }
  return { saved, failed };
}

/** Global delegation commits to the Host first; each refused destination remains retryable. */
export async function saveDefaultsTargetsWithDelegation(
  draft: DefaultsDraft,
  targets: readonly DefaultsTarget[],
  host?: { saveChanges: (draft: DefaultsDraft) => Promise<ModelRoutingState> },
  save = saveDefaultsDraft,
) {
  const saved: DefaultsTarget[] = [];
  const failed: { target: DefaultsTarget; message: string }[] = [];
  const editsDelegation =
    Object.keys(draft.delegation ?? {}).length > 0 ||
    [...Object.values(draft.providers), ...Object.values(draft.accounts)].some((change) =>
      MODEL_ROUTING_DELEGATION_KEYS.some((key) => change?.extras?.[key] !== undefined),
    );
  for (const target of targets) {
    try {
      const state =
        host && target.kind === "global" && editsDelegation
          ? await host.saveChanges(draft)
          : undefined;
      const outcome = save(draft, target);
      // writeGlobal applies resets against renderer values; restore authoritative inheritance afterwards.
      if (state) refreshRendererDelegation(state.delegation);
      // A project on another machine is kept by that machine; a refused publish stays retryable.
      if (outcome.state === "saved" && target.kind === "project")
        await publishRemoteProjectDefaults(target.path);
      if (outcome.state === "saved") saved.push(target);
      else failed.push({ target, message: outcome.message });
    } catch (error) {
      failed.push({ target, message: errorText(error) });
    }
  }
  return { saved, failed };
}
