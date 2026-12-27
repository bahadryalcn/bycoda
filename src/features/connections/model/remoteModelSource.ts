import type { ModelSource } from "../../sessions/public/modelSource";
import type { AgentModel } from "../../sessions/public/models";
import { modelDisplayName, modelNameBesideIcon } from "../../sessions/public/modelDisplayName";
import { t } from "../../../shared/i18n/core";
import type { HarnessId, Session } from "../../sessions";
import { usableHostAccounts } from "../../providers/public/providerAccountId";
import {
  DEFAULT_PROVIDER_ACCOUNT_ID,
  providerAccountColorValue,
  providerAccounts,
  supportsProviderAccounts,
} from "../../providers/public/providerAccounts";
import type { HostDescriptor, RemoteProvider } from "./protocol";
import { hostImplicitAccount } from "../../../shared/model/helperSettings";
import { remoteModelControls } from "./remoteModels";
import { remoteHostAccountUsage } from "./remoteAccountQuota";
import type { useRemoteModelCatalog } from "./useRemoteModelCatalog";

export type RemoteModelSourceInput = {
  catalog: ReturnType<typeof useRemoteModelCatalog>["catalog"];
  machineId?: string;
  environmentId: string;
  hostLabel?: string;
  /** True when this session targets this computer's local sync Host. */
  local?: boolean;
  hostSession: Session | undefined;
  descriptor: HostDescriptor | undefined;
  providers: RemoteProvider[];
  refreshCatalog: ModelSource["refresh"];
};

/** The model picker's view of one remote conversation: the host catalog, with the saved model kept visible. */
export function buildRemoteModelSource({
  catalog,
  machineId,
  environmentId,
  hostLabel,
  local = false,
  hostSession,
  descriptor,
  providers,
  refreshCatalog,
}: RemoteModelSourceInput): ModelSource {
  const models = (harness: HarnessId) => catalog?.models[harness as RemoteProvider] ?? [];
  const savedModel = hostSession?.model;
  const savedSettings = hostSession?.modelSettings ?? {};
  const activeAccountId = hostSession?.providerSessionId
    ? (hostSession.providerAccountId ?? DEFAULT_PROVIDER_ACCOUNT_ID)
    : undefined;
  const accounts = Object.fromEntries(
    Object.entries(catalog?.accounts ?? {}).map(([provider, profiles]) => {
      const usable = usableHostAccounts(
        profiles,
        provider === hostSession?.harness ? activeAccountId : undefined,
      );
      if (!local || !supportsProviderAccounts(provider as HarnessId)) return [provider, usable];
      const stored = new Map(
        providerAccounts(provider as "claude" | "codex" | "grok" | "antigravity").map((entry) => [
          entry.id,
          entry,
        ]),
      );
      return [
        provider,
        usable.map((account) => {
          const own = stored.get(account.id);
          if (!own) return account;
          const hasCustomLabel =
            own.label.trim().length > 0 &&
            (account.id !== DEFAULT_PROVIDER_ACCOUNT_ID || own.label !== "Default account");
          return {
            ...account,
            ...(hasCustomLabel ? { label: own.label } : {}),
            ...(own.color ? { color: providerAccountColorValue(own) } : {}),
            ...(own.kind ? { kind: own.kind } : {}),
          };
        }),
      ];
    }),
  );
  return {
    id: `remote:${environmentId}`,
    ...(local ? { local: true } : {}),
    label: hostLabel,
    // Only the Host's own lists; a provider it has not reported yet stays absent (unknown).
    accounts,
    accountsKnown: (harness) =>
      !!catalog?.accounts?.[harness as "claude" | "codex" | "grok" | "antigravity"],
    implicitAccount: (harness) =>
      hostImplicitAccount(
        catalog?.accounts?.[harness as "claude" | "codex" | "grok" | "antigravity"],
      ),
    modelsFor: models,
    resolve: (harness, id = "") => {
      const provider = harness as RemoteProvider;
      // Keep the saved model's effort visible even when the host catalog is
      // loading, failed, or no longer lists it.
      const controls = remoteModelControls(
        catalog,
        provider,
        id,
        id === savedModel ? savedSettings : {},
        savedModel,
      );
      const listed = controls.model;
      return {
        ...(listed ?? {
          id,
          harness,
          name: id ? modelNameBesideIcon(modelDisplayName(id, harness)) : t("Loading models…"),
          nativeId: id.replace(/^[a-z]+:/, ""),
        }),
        settings: controls.settings,
      } satisfies AgentModel;
    },
    find: (id) => providers.flatMap((harness) => models(harness)).find((m) => m.id === id),
    available: (harness) =>
      providers.includes(harness as RemoteProvider) &&
      (!hostSession ||
        descriptor?.capabilities.includes("sessions.harnessSwitch") === true ||
        hostSession.harness === harness),
    probed: () => !!descriptor,
    // The host re-probes when a provider CLI changes or its catalog ages,
    // so each picker opening asks again.
    refresh: refreshCatalog,
    ...(!local && machineId && descriptor?.capabilities.includes("usage.limits.read")
      ? { usage: remoteHostAccountUsage(machineId, environmentId) }
      : {}),
  };
}
