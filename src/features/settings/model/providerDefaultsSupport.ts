import type { HarnessId } from "../../../shared/model/harnessIdentity";
import {
  defaultProviderAccountId,
  supportsProviderAccounts,
} from "../../providers/public/providerAccounts";
import {
  defaultModelId,
  loadDefaultModels,
  modelEffortSetting,
  modelsFor,
  resolveModel,
  type AgentModel,
} from "../../sessions/public/models";
import { menuSettings } from "../../sessions/public/modelPickerData";
import { RUNTIME_MODES, runtimeModeUnavailableReason } from "../../sessions/public/session";
import { loadOwnProjectProviderSettings } from "../../sessions/public/projectProviders";
import { loadGlobalSessionDefaults } from "../../sessions/public/providerSessionDefaults";
import { mapDefaultsToProviders, type MapDefaultsOptions } from "./providerDefaultsMapping";
import { targetStoreKey, type DefaultsDraft, type DefaultsTarget } from "./providerDefaultsDraft";
import { missingProviderWideSettings, providerWideSetting } from "./providerWideSetting";

export function prepareDefaultsDraft(
  draft: DefaultsDraft,
  source: HarnessId,
  providers: readonly HarnessId[],
  target: DefaultsTarget,
  options?: MapDefaultsOptions,
) {
  if (draft.providerScope !== "all") return { draft, skipped: [] };
  const key = targetStoreKey(target);
  const projectSettings = key ? loadOwnProjectProviderSettings(key) : undefined;
  const stored =
    (key ? projectSettings?.defaults?.[source] : loadGlobalSessionDefaults()[source]) ?? {};
  const defaultModels = loadDefaultModels();
  const sourceAccountId =
    options?.sourceAccountId ??
    (!key && supportsProviderAccounts(source)
      ? (draft.defaultAccounts?.[source] ?? defaultProviderAccountId(source))
      : undefined);
  return mapDefaultsToProviders(
    draft,
    source,
    providers.map((harness) => {
      const modelId =
        draft.providers[harness]?.model ??
        projectSettings?.models?.[harness] ??
        defaultModels[harness] ??
        defaultModelId(harness);
      const model = resolveModel(harness, modelId);
      const models = modelsFor(harness);
      const extrasFor = (current: AgentModel) =>
        menuSettings({
          current,
          harnesses: [...providers],
          source: { modelsFor },
          values: {},
          unavailable: (name) => name,
        });
      const ownExtras = extrasFor(model);
      const extras = [
        ...ownExtras,
        ...missingProviderWideSettings(ownExtras, models, extrasFor),
      ].map((setting) => providerWideSetting(setting, models));
      return {
        harness,
        permissions: RUNTIME_MODES.filter((mode) => !runtimeModeUnavailableReason(harness, mode)),
        effort: modelEffortSetting(model)?.options.map((option) => option.value) ?? [],
        extras,
      };
    }),
    stored,
    { ...options, sourceAccountId },
  );
}
