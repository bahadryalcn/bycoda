import { useState, useSyncExternalStore } from "react";
import { useQuery } from "@tanstack/react-query";
import { t, useLocale } from "../../../../shared/i18n";
import { ErrorDetails } from "../../../../shared/ui/ErrorDetails";
import { Skeleton } from "../../../../shared/ui/Skeleton";
import { errorText } from "../../../../shared/lib/errors";
import { HARNESSES, HARNESS_TITLE } from "../../../sessions";
import type { HarnessId } from "../../../sessions/public/session";
import { getGroupLockView } from "../../../group-lock/public/projectLock";
import type { RecentProject } from "../../../projects/public/recents";
import {
  isHarnessAvailable,
  probeHarnessAvailability,
  subscribeHarnessAvailability,
  getHarnessAvailabilitySnapshot,
} from "../../../../integrations/harness/core/availability";
import {
  loadHiddenPickerProviders,
  subscribeModels,
  subscribePickerVisibility,
  getPickerVisibilitySnapshot,
  getModelSnapshot,
} from "../../../sessions/public/models";
import {
  providerAccounts,
  providerAccountsStorageRevision,
  subscribeProviderAccounts,
  supportsProviderAccounts,
} from "../../../providers/public/providerAccounts";
import { getAllRateLimits, subscribeRateLimits } from "../../../providers/public/rateLimitsCache";
import { signedOutAccountKeys } from "../../../sessions/public/modelPickerData";
import {
  effectiveDefaultChoice,
  effectiveDefaultProvider,
  withDefaultAccount,
  withDefaultEffort,
  withDefaultModel,
  withDefaultProvider,
} from "../../model/defaultChoice";
import {
  inheritedProjectProviderKey,
  loadOwnProjectProviderSettings,
  projectProviderSettingsPersisted,
  resetProjectSessionPreferences,
  subscribeProjectProviders,
  projectProvidersRevision,
} from "../../../sessions/public/projectProviders";
import {
  subscribeProviderSessionDefaults,
  providerSessionDefaultsSnapshot,
} from "../../../sessions/public/providerSessionDefaults";
import { persistProviderPreference } from "../../../providers/public/providerPreferenceOutcome";
import {
  EMPTY_DRAFT,
  defaultsTargetLabel,
  isDefaultsTargetProtected,
  visibleDefaultsTargetsLabel,
  draftSize,
  parseAccountDraftKey,
  parseTargetValue,
  selectedTargets,
  selectionValue,
  targetStoreKey,
  targetValue,
  type DefaultsDraft,
  type DefaultsTarget,
} from "../../model/providerDefaultsDraft";
import { defaultsDraftChanges } from "./defaultsChanges";
import { parseRemotePath } from "../../../connections/public/remoteProjects";
import {
  mirrorRemoteProjectDefaults,
  publishRemoteProjectDefaults,
} from "../../../connections/public/remoteProjectDefaults";
import { saveDefaultsTargetsWithDelegation } from "../../model/providerDefaultsSave";
import { useDelegationProfile } from "../../../model-routing/public/delegation";
import { prepareDefaultsDraft } from "../../model/providerDefaultsSupport";
import { defaultsSource } from "../../model/providerDefaultsMapping";
import { DefaultChoiceGroup } from "../DefaultChoiceGroup";
import { ProviderDefaultsPanel } from "../ProviderDefaultsPanel";
import { BykitSettingsPage } from "../ToolSettings";
import { ProviderDefaultsScope, defaultsScopeInfo } from "../providerDefaultsTargetsPicker";
import { ProviderDefaultsSaveBar, type DefaultsSaveState } from "../ProviderDefaultsSaveBar";
import { hasProjectOverrides } from "../providerDefaultsScope";
import { SettingsGroupsSkeleton } from "../SettingsSkeleton";
import {
  useSettingsPageReset,
  SettingsFeedback,
  settingDomId,
  useLeaveGuard,
} from "../../../../shared/ui/settings";
import {
  ModelOrderSettings,
  useRetainedTransaction,
  retainedTransactionValue,
  type SetupDefaultsPlan,
} from "../../../model-routing/public/settings";
import { useModelRoutingHost } from "./modelRoutingHost";
import { HostModelSource } from "../../../connections/public/HostModelSource";
import {
  SettingsHostFailure,
  SettingsHostNotice,
  SettingsHostPicker,
  useSettingsHostScope,
} from "../../../connections/public/settingsHosts";

/** A provider this computer can run chats on: turned on, with an account that is not signed out. */
function usableProvider(
  harness: HarnessId,
  hidden: readonly HarnessId[],
  signedOut: ReadonlySet<string>,
): boolean {
  if (!isHarnessAvailable(harness) || hidden.includes(harness)) return false;
  const ids = supportsProviderAccounts(harness)
    ? providerAccounts(harness).map((account) => account.id)
    : ["default"];
  return ids.some((id) => !signedOut.has(`${harness}:${id}`));
}

/** What an unset value of a project or group follows. */
function inheritedFromLabel(target: DefaultsTarget): string | undefined {
  const key = targetStoreKey(target);
  if (!key) return undefined;
  const parent = inheritedProjectProviderKey(key);
  return defaultsTargetLabel(parent ? parseTargetValue(parent) : { kind: "global" });
}

const retained = {
  draft: EMPTY_DRAFT,
  target: "global",
  provider: undefined as HarnessId | undefined,
  accountScope: {} as Partial<Record<HarnessId, string>>,
};
function updateRetainedModelsPage(next: Partial<typeof retained>) {
  Object.assign(retained, next);
}
export function resetRetainedModelsPage() {
  Object.assign(retained, {
    draft: EMPTY_DRAFT,
    target: "global",
    provider: undefined,
    accountScope: {},
  });
}

/** The Models page views this component owns; the page's tab strip picks one. */
export type ModelsView = "work" | "defaults";

export function ModelsPage({
  cwd,
  recents,
  view,
}: {
  cwd?: string;
  recents?: RecentProject[];
  view: ModelsView;
}) {
  const tab = view;
  useLocale();
  useSyncExternalStore(subscribeModels, getModelSnapshot, getModelSnapshot);
  useSyncExternalStore(
    subscribeHarnessAvailability,
    getHarnessAvailabilitySnapshot,
    getHarnessAvailabilitySnapshot,
  );
  useSyncExternalStore(
    subscribeProjectProviders,
    projectProvidersRevision,
    projectProvidersRevision,
  );
  useSyncExternalStore(
    subscribeProviderSessionDefaults,
    providerSessionDefaultsSnapshot,
    providerSessionDefaultsSnapshot,
  );
  useSyncExternalStore(
    subscribeProviderAccounts,
    providerAccountsStorageRevision,
    providerAccountsStorageRevision,
  );
  useSyncExternalStore(
    subscribePickerVisibility,
    getPickerVisibilitySnapshot,
    getPickerVisibilitySnapshot,
  );
  const rateLimits = useSyncExternalStore(subscribeRateLimits, getAllRateLimits, getAllRateLimits);
  useQuery({
    queryKey: ["settings", "provider-availability"],
    queryFn: async () => {
      await probeHarnessAvailability();
      return true;
    },
    staleTime: 0,
  });
  // Background work follows the picked Host; Defaults and delegation stay on this computer.
  const scope = useSettingsHostScope();
  const localRouting = useModelRoutingHost(scope.local);
  const pickedRouting = useModelRoutingHost(scope.selected);
  const delegation = useDelegationProfile(
    localRouting.data?.machineId,
    localRouting.data?.supported === true,
  );
  const [targetChoice, setTargetChoice] = useState(retained.target);
  const leave = useLeaveGuard();
  const [accountScope, setAccountScope] = useState(retained.accountScope);
  const [chosenProvider, setProvider] = useState<HarnessId | undefined>(retained.provider);
  // One draft spans every provider and account, so switching them never hides an edit. Adding or
  // removing a group or project keeps it (the change set is applied to the targets at save time);
  // moving between All projects and chosen targets starts a new one.
  const targets = selectedTargets(targetChoice);
  const target = targets[0] ?? { kind: "global" as const };
  const transactionKey = `defaults:${JSON.stringify([scope.local?.id ?? "", cwd ?? "", target.kind === "global"])}`;
  const [draft, setDraftState] = useRetainedTransaction(transactionKey + ":draft", EMPTY_DRAFT);
  const [saving, setSaving] = useRetainedTransaction(transactionKey + ":saving", false);
  const [saveState, setSaveState] = useRetainedTransaction<DefaultsSaveState>(
    transactionKey + ":outcome",
    { state: "idle" },
  );
  // A project on another machine shows what that machine keeps now; it owns those defaults.
  // Skipped while a draft is open so the values under an edit do not move.
  const remoteProjects = targets.flatMap((entry) =>
    entry.kind === "project" && parseRemotePath(entry.path) ? [entry.path] : [],
  );
  useQuery({
    queryKey: ["settings", "remote-project-defaults", remoteProjects],
    queryFn: async () => {
      await mirrorRemoteProjectDefaults(remoteProjects);
      return true;
    },
    enabled: tab === "defaults" && remoteProjects.length > 0 && draftSize(draft) === 0,
    staleTime: 0,
  });
  const setDraft = (next: typeof draft) => {
    setDraftState(next);
    setSaveState({ state: "idle" });
  };
  const hiddenGlobally = loadHiddenPickerProviders();
  const orderedHarnesses = [...HARNESSES].sort(
    (left, right) => Number(isHarnessAvailable(right)) - Number(isHarnessAvailable(left)),
  );
  const visibleHarnesses = orderedHarnesses.filter((harness) => !hiddenGlobally.includes(harness));
  const changes = defaultsDraftChanges(draft, setDraft);
  const signedOut = signedOutAccountKeys(rateLimits);
  const usable = orderedHarnesses.filter((id) => usableProvider(id, hiddenGlobally, signedOut));
  const defaultProvider = effectiveDefaultProvider(target, draft);
  // The default leads the list, and stands in for a chosen provider that was turned off.
  const offered = [defaultProvider, ...usable.filter((id) => id !== defaultProvider)];
  const activeProvider =
    chosenProvider && offered.includes(chosenProvider) ? chosenProvider : defaultProvider;
  const editedProviders = new Set(
    Object.keys(draft.providers).concat(
      Object.keys(draft.accounts).map((key) => parseAccountDraftKey(key).harness),
    ),
  );
  const applySetupDefaults = (defaults: SetupDefaultsPlan) => {
    let next = retainedTransactionValue<DefaultsDraft>(`${transactionKey}:draft`) ?? draft;
    if (defaults.defaultProvider) {
      next = withDefaultProvider(next, targets, defaults.defaultProvider);
    }
    for (const [harness, accountId] of Object.entries(defaults.defaultAccounts ?? {}) as [
      HarnessId,
      string | undefined,
    ][]) {
      if (accountId) next = withDefaultAccount(next, targets, harness, accountId);
    }
    for (const [harness, settings] of Object.entries(defaults.providers ?? {}) as [
      HarnessId,
      { model?: string; effort?: string } | undefined,
    ][]) {
      if (!settings) continue;
      const choice = effectiveDefaultChoice(target, next, harness);
      if (settings.model) next = withDefaultModel(next, targets, choice, settings.model);
      if (settings.effort) next = withDefaultEffort(next, targets, choice, settings.effort);
    }
    setDraft(next);
  };
  const saveDraft = async () => {
    if (retainedTransactionValue<boolean>(`${transactionKey}:saving`)) return false;
    // Defaults are desktop-local: only a still-running probe holds the save back, so a failing
    // Host never blocks it (the Host routing sync is skipped then).
    if (scope.loading || localRouting.pending) {
      setSaveState({ state: "error", message: t("Checking Host capabilities. Try again.") });
      return false;
    }
    const destinations =
      saveState.state === "error" && saveState.failed
        ? saveState.failed.map(parseTargetValue)
        : targets;
    const prepared = activeProvider
      ? prepareDefaultsDraft(
          draft,
          defaultsSource(draft, activeProvider, defaultProvider),
          visibleHarnesses,
          target,
          { hostDelegation: delegation.supported },
        )
      : { draft };
    setSaving(true);
    const outcome = await saveDefaultsTargetsWithDelegation(
      prepared.draft,
      destinations.length ? destinations : [{ kind: "global" }],
      delegation.supported ? delegation : undefined,
    );
    setSaving(false);
    const { lock } = getGroupLockView();
    if (outcome.failed.length) {
      setSaveState({
        state: "error",
        failed: outcome.failed.map(({ target }) => targetValue(target)),
        message: outcome.failed
          .map(({ target, message }) =>
            isDefaultsTargetProtected(target, lock)
              ? message
              : `${defaultsTargetLabel(target)}: ${message}`,
          )
          .join("; "),
      });
      return false;
    }
    // An edit made while saving is not part of the acknowledged draft: keep it and do not
    // acknowledge, so "Save and leave" never drops it.
    const unchanged = retainedTransactionValue<typeof draft>(`${transactionKey}:draft`) === draft;
    if (unchanged) setDraft(EMPTY_DRAFT);
    setSaveState({ state: "saved", target: visibleDefaultsTargetsLabel(outcome.saved, lock) });
    return unchanged;
  };

  // The settings shell offers "Restore defaults" for one project or group; visibility and
  // accounts stay.
  const project = targets.length === 1 ? targetStoreKey(target) : undefined;
  useSettingsPageReset(
    project && tab === "defaults" && hasProjectOverrides(loadOwnProjectProviderSettings(project))
      ? () => {
          const outcome = persistProviderPreference(
            () => resetProjectSessionPreferences(project),
            projectProviderSettingsPersisted,
          );
          if (outcome.state !== "saved") {
            setSaveState({ state: "error", message: outcome.message });
            return;
          }
          // The machine that keeps a remote project forgets its overrides too.
          void publishRemoteProjectDefaults(project).then(
            () =>
              setSaveState({
                state: "saved",
                target: visibleDefaultsTargetsLabel([target], getGroupLockView().lock),
              }),
            (error: unknown) => setSaveState({ state: "error", message: errorText(error) }),
          );
        }
      : null,
  );

  return (
    <div className="settings-topics">
      {/* One failing Host shows one error here; nothing derived from it is shown below. */}
      {tab === "work" && scope.selected && pickedRouting.message ? (
        <SettingsHostFailure
          scope={scope}
          message={pickedRouting.message}
          revoked={pickedRouting.revoked}
          onRetry={pickedRouting.retry}
        />
      ) : null}
      {tab === "defaults" && delegation.error ? (
        <SettingsFeedback
          state="error"
          extra={<ErrorDetails detail={errorText(delegation.error)} />}
        >
          {t("Could not read the delegation settings.")}
        </SettingsFeedback>
      ) : null}
      {/* Background work reads top-down: models, groups, who uses what, limits; one Save. */}
      <div id={settingDomId("models-roles")} data-setting-id="models-roles" hidden={tab !== "work"}>
        <div className="settings-topics">
          <SettingsHostPicker scope={scope} />
          <div id={settingDomId("models-order")} data-setting-id="models-order" className="min-w-0">
            {/* Only a connected machine reaches the editor; any other state is reported instead. */}
            {!scope.selected ? (
              <SettingsHostNotice scope={scope} />
            ) : pickedRouting.pending ? (
              <Skeleton label={t("Loading…")} placeholder={<SettingsGroupsSkeleton rows={6} />} />
            ) : pickedRouting.data ? (
              <HostModelSource
                machine={scope.selected}
                local={scope.entry?.isLocal}
                cwd=""
                model=""
                values={{}}
              >
                <ModelOrderSettings
                  machineId={pickedRouting.data.machineId}
                  supported={pickedRouting.data.supported}
                  onApplyDefaults={scope.entry?.isLocal ? applySetupDefaults : undefined}
                />
              </HostModelSource>
            ) : null}
          </div>
        </div>
      </div>
      <div
        id={settingDomId("models-chat")}
        data-setting-id="models-chat"
        hidden={tab !== "defaults"}
      >
        <DefaultChoiceGroup
          targets={targets}
          draft={draft}
          onDraftChange={setDraft}
          providers={usable}
          info={defaultsScopeInfo(target.kind !== "global", delegation.supported)}
          inheritedFrom={inheritedFromLabel(target)}
          scope={
            <ProviderDefaultsScope
              targets={targets}
              cwd={cwd}
              recents={recents}
              onTargetsChange={(next) => {
                const value = selectionValue(next);
                if (value === targetChoice) return;
                const apply = () => {
                  updateRetainedModelsPage({ target: value });
                  setTargetChoice(value);
                };
                // Only leaving All projects, or returning to it, asks about unsaved edits.
                const scopeChanges = (value === "global") !== (target.kind === "global");
                if (scopeChanges) leave.guard(apply);
                else apply();
              }}
            />
          }
        />
        <ProviderDefaultsPanel
          harness={activeProvider}
          accountScope={accountScope}
          onAccountScopeChange={(harness, accountId) => {
            const next = { ...accountScope, [harness]: accountId };
            updateRetainedModelsPage({ accountScope: next });
            setAccountScope(next);
          }}
          target={target}
          targets={targets}
          draft={draft}
          onDraftChange={setDraft}
          hostDelegation={delegation.supported ? delegation.state?.delegation : undefined}
          providerControl={{
            // A provider with unsaved edits says so in the picker.
            options: offered.map((id) => ({
              value: id,
              label: HARNESS_TITLE[id],
              edited: editedProviders.has(id),
            })),
            onChange: (id) => {
              updateRetainedModelsPage({ provider: id });
              setProvider(id);
            },
          }}
        />
        {tab === "defaults" ? <BykitSettingsPage /> : null}
        {tab === "defaults" ? (
          <ProviderDefaultsSaveBar
            draft={draft}
            onDraftChange={setDraft}
            activeProvider={defaultsSource(draft, activeProvider, defaultProvider)}
            target={target}
            providers={visibleHarnesses}
            changes={changes}
            saveState={saveState}
            saving={saving}
            onSave={saveDraft}
            onDiscard={() => setDraft(EMPTY_DRAFT)}
          />
        ) : null}
      </div>

      {leave.dialog}
    </div>
  );
}
