import type { RemoteProvider } from "../../src/features/connections/model/protocol";
import { DEFAULT_RUNTIME_MODE } from "../../src/features/sessions/model/session";
import type { ModelsListResultSchema } from "../../src/shared/model/host-contracts/models";
import type { ProviderDefaultsState } from "../../src/shared/model/host-contracts/provider-defaults";
import {
  EFFORT_SETTING_IDS,
  machineChoiceSettings,
  resolveMachineSessionChoice,
  type MachineModel,
} from "../../src/shared/model/machineProviderDefaults";
import type { SessionClient } from "./client";
import type { CliProject } from "./project";

type Catalog = ReturnType<typeof ModelsListResultSchema.parse>;

/**
 * Provider, model, access mode and account for a new conversation: the same resolution a paired
 * device uses, from the machine's own defaults and catalog. The workspace follows the project's
 * policy because the create command names none.
 */
export async function newConversationConfiguration(
  client: SessionClient,
  project: CliProject,
  wanted: { harness?: string; model?: string; effort?: string },
) {
  const environment = await client.call<{ providers: RemoteProvider[] }>("environment.describe");
  const { state } = await client.call<{ state: ProviderDefaultsState }>("providerDefaults.get");
  const catalog = await client.call<Catalog>("models.list", { projectId: project.id }, 90_000);
  const models = (harness: string): MachineModel[] =>
    (catalog.models[harness] ?? []).map((model) => ({
      ...model,
      harness: harness as RemoteProvider,
    }));
  const available = environment.providers.filter((harness) => models(harness).length);
  if (wanted.harness && !available.includes(wanted.harness as RemoteProvider))
    throw new Error(
      `Provider "${wanted.harness}" is not available. Available: ${available.join(", ")}`,
    );
  const choice = resolveMachineSessionChoice({
    document: state.document,
    hostPath: project.cwd,
    available: wanted.harness ? [wanted.harness as RemoteProvider] : available,
    models,
  });
  if (!choice) throw new Error("No provider is available for this project.");
  const harness = choice.harness as RemoteProvider;
  const id = wanted.model ?? choice.model;
  const model = (catalog.models[harness] ?? []).find(
    (entry) => entry.id === id || entry.nativeId === id,
  );
  if (!model) throw new Error(`Model "${id ?? ""}" is not offered by ${harness}.`);
  const modelSettings = machineChoiceSettings(model.settings, choice.defaults);
  if (wanted.effort) {
    const effort = model.settings?.find((setting) => EFFORT_SETTING_IDS.has(setting.id));
    if (!effort?.options.some((option) => option.value === wanted.effort))
      throw new Error(
        `${model.name} does not offer effort "${wanted.effort}".` +
          (effort ? ` Offered: ${effort.options.map((option) => option.value).join(", ")}` : ""),
      );
    modelSettings[effort.id] = wanted.effort;
  }
  // Only some providers have accounts.
  const accounts = catalog.accounts as Partial<Record<string, { id: string }[]>> | undefined;
  const account = accounts?.[harness]?.find((entry) => entry.id === choice.accountId);
  return {
    harness,
    model: model.id,
    modelSettings,
    runtimeMode: choice.defaults.runtimeMode ?? DEFAULT_RUNTIME_MODE,
    ...(account ? { providerAccountId: account.id } : {}),
  };
}
