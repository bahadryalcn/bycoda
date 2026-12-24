import { Text } from "../../../shared/ui/Text";
import { LiveText } from "../../../shared/ui/LiveText";
import { humanizeModelId } from "../../../shared/model/modelNameFromId";
import { runSetting, runSettingValue } from "../model/runSettingChoices";
import { withCodexWindow } from "../model/autoCompact";
import { TogglePill } from "./ModelExtras";
import { distinctProviderAccounts } from "../../providers/public/providerAccountId";
import { SearchableSelect } from "../../../shared/ui/SearchableSelect";
import { Button } from "../../../shared/ui/Button";
import { SelectTrigger } from "../../../shared/ui/Select";
import { Tooltip } from "../../../shared/ui/Tooltip";
import { formatShortcutWith, usePlatform } from "../../../shared/ui/shortcut";
import { useStableCallback } from "../../../shared/hooks/useStableCallback";
import { useLocale, useT } from "../../../shared/i18n";
import { Check, Gauge, Zap } from "../../../shared/ui/icons";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  coerceModelPickerTab,
  getModelSnapshot,
  getPickerVisibilitySnapshot,
  loadFavoriteModels,
  loadRecentModelChoices,
  loadRecentModelIds,
  saveFavoriteModels,
  subscribeModels,
  subscribePickerVisibility,
  type AgentModel,
  type ModelPickerTab,
  type ModelSetting,
} from "../model/models";

import { projectProvidersRevision, subscribeProjectProviders } from "../model/projectProviders";

import {
  subscribeHarnessAvailability,
  getHarnessAvailabilitySnapshot,
} from "../../../integrations/harness/core/availability";
import { useModelSource } from "./modelSource";
import {
  visibleModelsAtSnapshot,
  olderLast,
  modelAccountIdentityIn,
  menuSettingsAtRevision,
  modelEnabledAtRevision,
  pickerProviderAtRevision,
  providerAccountsAtSnapshot,
} from "./modelStoreReaders";
import { catalogText } from "../model/catalogText";
import { offeredDelegationSetting } from "../model/claudeAdvisor";
import { delegationNextValue, isDelegationSetting } from "../model/crossDelegation";
import {
  HARNESSES,
  HARNESS_TITLE,
  unavailableRuntimeModes,
  type HarnessId,
  type RuntimeMode,
} from "../model/session";
import { AccessPicker } from "./AccessPicker";
import { HarnessIcon } from "./HarnessIcon";
import { ModelPanel } from "./ModelPanel";
import { usePickerAccountUsage } from "./ModelAccountSwitcher";
import { DropdownMenu } from "../../../shared/ui/DropdownMenu";
import type { DropdownMenuItem } from "../../../shared/ui/dropdownMenuModel";
import { COMPOSER_PICKER_SELECTOR } from "../model/composerPickerSelector";
import { keybindingPressed } from "../../settings/public/settings";
import { useKeybindingShortcut } from "../../settings/public/useKeybindingShortcut";
import { lazySurface } from "../../../shared/ui/lazySurface";
import {
  accountChoicesSnapshot,
  signedOutAccountKeys,
  accountModelChoices,
  accountDisplayLabel,
  modelAccountLabel,
  modelChoiceKey,
  type AccountModelChoice,
  type ModelAccountCatalog,
} from "../model/accountModelChoices";
import {
  DEFAULT_PROVIDER_ACCOUNT_ID,
  defaultProviderAccountId,
  providerAccountColorValue,
  providerAccountLabel,
  supportsProviderAccounts,
  subscribeProviderAccounts,
} from "../../providers/public/providerAccounts";
import { ModelTriggerBadges, type ModelTriggerBadgeData } from "./ModelTriggerBadges";
import { speedTierIcon } from "./RunSettingControls";
import { LimitAlertIcon, ModelAccountNumber } from "./ModelAccountIdentity";
import { selectionLimitIssues } from "../model/modelPanelData";
import {
  effortSetting,
  fastSetting,
  fastToggleValues,
  isEffortSetting,
  pillSettings,
  recentMenuModels,
  settingGroupId,
  settingLabel,
  settingLock,
  settingValue,
  settingValueLabel,
} from "../model/modelPickerData";
const ModelFlyout = lazySurface(async () => ({
  default: (await import("./ModelFlyout")).ModelFlyout,
}));

/** Warm the optional flyout when the user shows intent to choose a model. */
export const preloadModelPicker = () => ModelFlyout.preload();

type Props = {
  harness: HarnessId;
  model: string;
  contextWindow?: number;
  values: Record<string, string>;
  /** Project whose disabled providers are hidden from the picker. */
  project?: string;
  /** Hide option rows from the menu when they render as pills beside the picker. */
  hideSettings?: boolean;
  /** Keep the current effort beside the model when options live in Extras. */
  showEffortSummary?: boolean;
  /** Limit provider tabs for surfaces that only support one harness. */
  allowedHarnesses?: readonly HarnessId[];
  hotkeys?: boolean;
  /** Bump to open the picker from outside, e.g. a usage-limit notice. */
  openRequest?: number;
  /** Bump when a send was blocked by an exhausted main model or advisor. */
  sendBlockedRequest?: number;
  /** Triggered from the send-guard footer once blocking limit issues are resolved. */
  onSendWhenReady?: () => void;
  /** Close the panel after a model pick so the caller's next action is visible. */
  closeOnPick?: boolean;
  /** An existing button owns opening and anchors the model panel. */
  externalTrigger?: {
    anchor: React.RefObject<HTMLButtonElement | null>;
    onDismiss: () => void;
  };
  /**
   * `inline` (default) is the compact toolbar trigger. `field` renders the trigger as a
   * full-width, left-aligned form field, for forms where the picker answers a labelled question.
   */
  presentation?: "inline" | "field" | "chip";
  /** In the composer, shorten the model label and hide the account name when space is tight. */
  compactIdentity?: boolean;
  /**
   * Optional labelled "no explicit model" choice, e.g. "Use the global agent". It leads the menu;
   * `selected` mirrors the owner's empty value and `onSelect` stores it. While it is selected the
   * trigger shows the label and the model options stay hidden. Menu presentation only: it is
   * ignored with `hideSettings`, which opens the model list directly.
   */
  inheritChoice?: { label: string; selected: boolean; onSelect: () => void };
  accountId?: string;
  accountChoices?: boolean;
  /** Conversation-owned choices shown in Settings when the chat toolbar is narrow. */
  accessMode?: RuntimeMode;
  accessBusy?: boolean;
  onAccessModeChange?: (mode: RuntimeMode) => void;
  modeControl?: ReactNode;
  /**
   * Removes the Agents tab (advisor, subagents, subagent effort, image models) from the panel,
   * for callers that discard those changes, e.g. model-routing rows. Panel presentation only.
   */
  hideAgentSettings?: boolean;
  /** Limit the panel and trigger summary to the settings this action uses. */
  settingsScope?: "reasoning-and-speed" | "speed";
  /** Let a setting change turn the currently inherited choice into an override. */
  editInheritedSettings?: boolean;
  /** Offer the current selection's extras inside the picker; only where changes are kept. */
  showExtras?: boolean;
  /** Model settings stay readable but locked, e.g. while a turn runs. */
  extrasDisabled?: boolean;
  /** English reason the extras are locked, shown on each locked row; absent when none is known. */
  extrasDisabledReason?: string;
  /** Optional session/draft context for cost-aware model suggestions. */
  assistContext?: {
    draftText?: string;
    getDraftText?: () => string;
    contextUsage?: { used: number; window?: number };
    sessionUsage?: { costUsd: number };
  };
  onChange: (harness: HarnessId, model: string, accountId?: string) => void;
  /** `repicked` is set when the owner picked the value that setting already has. */
  onSettingsChange: (settings: Record<string, string>, repicked?: string) => void;
  onClose?: () => void;
};
type RecentMenu = { models: AccountModelChoice[]; initialId?: string };
/** Keyboard chord on the model button that opens the recent-models quick switch. */
const RECENT_MODELS_SHORTCUT = "alt+down";
function resolvedDefaultAccountId(
  profiles: readonly { id: string; isDefault?: boolean }[] | undefined,
): string {
  if (!profiles || profiles.length === 0) return DEFAULT_PROVIDER_ACCOUNT_ID;
  return (
    profiles.find((account) => account.isDefault)?.id ??
    profiles.find((account) => account.id === DEFAULT_PROVIDER_ACCOUNT_ID)?.id ??
    profiles[0]!.id
  );
}
/** Account the provider tab `target` runs on: the one picked while browsing, else the current one, else its default. */
function accountForTab(
  target: HarnessId,
  tabAccounts: Partial<Record<HarnessId, string>>,
  currentHarness: HarnessId,
  currentAccountId: string | undefined,
  accounts: ModelAccountCatalog,
): string {
  const profiles = supportsProviderAccounts(target) ? accounts[target] : undefined;
  return (
    tabAccounts[target] ??
    (target === currentHarness && currentAccountId
      ? currentAccountId
      : resolvedDefaultAccountId(profiles))
  );
}
/**
 * @use Provider/account/model selection with settings and recent-model shortcuts; shared triggers own presentation.
 * @avoid A single flat model value without these controls: SearchableSelect.
 * @replaces Domain model selection, not the shared field or popup row primitives.
 */
export function ModelPicker({
  harness,
  model,
  contextWindow,
  values,
  project,
  hideSettings = false,
  showEffortSummary = !hideSettings,
  allowedHarnesses,
  hotkeys = false,
  openRequest = 0,
  sendBlockedRequest = 0,
  onSendWhenReady,
  closeOnPick = false,
  externalTrigger,
  presentation = "inline",
  compactIdentity = false,
  inheritChoice,
  accountId,
  accountChoices = false,
  accessMode,
  accessBusy,
  onAccessModeChange,
  modeControl,
  hideAgentSettings = false,
  settingsScope,
  editInheritedSettings = false,
  showExtras = false,
  extrasDisabled = false,
  extrasDisabledReason,
  assistContext,
  onChange,
  onSettingsChange,
  onClose,
}: Props) {
  const t = useT();
  const source = useModelSource();
  const switchShortcut = useKeybindingShortcut("App: Switch Model");
  const refreshSource = useStableCallback(source.refresh);
  const accountsSnapshot = useSyncExternalStore(
    subscribeProviderAccounts,
    () =>
      source.accounts === undefined ? accountChoicesSnapshot() : JSON.stringify(source.accounts),
    () =>
      source.accounts === undefined ? accountChoicesSnapshot() : JSON.stringify(source.accounts),
  );
  const catalogVersion = useSyncExternalStore(subscribeModels, getModelSnapshot, getModelSnapshot);
  const availabilityVersion = useSyncExternalStore(
    subscribeHarnessAvailability,
    getHarnessAvailabilitySnapshot,
    getHarnessAvailabilitySnapshot,
  );
  const visibilityVersion = useSyncExternalStore(
    subscribePickerVisibility,
    getPickerVisibilitySnapshot,
    getPickerVisibilitySnapshot,
  );
  const projectVersion = useSyncExternalStore(
    subscribeProjectProviders,
    projectProvidersRevision,
    projectProvidersRevision,
  );
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<ModelPickerTab>(harness);
  // The highlighted row is kept by identity, so a catalog refresh cannot move it to another model.
  const [activeModelKey, setActiveModelKey] = useState<string | null>(null);
  const [seenOpenRequest, setSeenOpenRequest] = useState(0);
  const [seenSendBlocked, setSeenSendBlocked] = useState(0);
  const [sendGuardActive, setSendGuardActive] = useState(false);
  const [initialSettingsTab, setInitialSettingsTab] = useState<"settings" | "agents" | undefined>(
    undefined,
  );
  const [recentMenu, setRecentMenu] = useState<RecentMenu | null>(null);
  const accountUsage = usePickerAccountUsage(accountsSnapshot, open || recentMenu != null);
  const { limitReason } = accountUsage;
  const usage = open && !hideSettings && accountUsage.hasUsageSource ? accountUsage.usage : null;
  // Account picked per provider tab while browsing; the current provider starts on its account.
  const [tabAccounts, setTabAccounts] = useState<Partial<Record<HarnessId, string>>>({});
  const [accountListOpen, setAccountListOpen] = useState(false);
  const accountListOpenRef = useRef(false);
  const [query, setQuery] = useState("");
  const [favorites, setFavorites] = useState(loadFavoriteModels);
  // Read once per open, so a pick does not reorder the list under the pointer.
  const [recents, setRecents] = useState<string[]>([]);
  // Superseded models stay folded until the owner opens them, unless one of them is in use.
  const [olderToggled, setOlderToggled] = useState<Partial<Record<ModelPickerTab, boolean>>>({});
  const favoritesRef = useRef(favorites);
  useLayoutEffect(() => {
    favoritesRef.current = favorites;
  }, [favorites]);
  const ownButton = useRef<HTMLButtonElement>(null);
  const button = externalTrigger?.anchor ?? ownButton;
  const search = useRef<HTMLInputElement>(null);
  const onCloseRef = useRef(onClose);
  const openRef = useRef(open);
  const currentRef = useRef<AgentModel | null>(null);
  const lastHotkey = useRef(-Infinity);

  const resolved = source.resolve(harness, model);
  const current = resolved && withCodexWindow(resolved, contextWindow);
  const field = presentation === "field";
  const inherit = hideSettings ? undefined : inheritChoice;
  const inheritSelected = inherit?.selected === true;
  const settingsEnabled = !inheritSelected || editInheritedSettings;
  // The local default account lives in browser storage, so React reads it through its store.
  const localDefaultAccountId = useSyncExternalStore(
    subscribeProviderAccounts,
    () => (supportsProviderAccounts(harness) ? defaultProviderAccountId(harness) : undefined),
    () => (supportsProviderAccounts(harness) ? defaultProviderAccountId(harness) : undefined),
  );
  const explicitAccountId = accountId || undefined;
  const implicitHostAccount = source.accounts !== undefined && explicitAccountId === undefined;
  const currentAccountId = supportsProviderAccounts(harness)
    ? (explicitAccountId ??
      (source.accounts === undefined
        ? localDefaultAccountId
        : resolvedDefaultAccountId(distinctProviderAccounts(source.accounts[harness] ?? []))))
    : undefined;
  const currentChoiceKey = modelChoiceKey({
    ...current,
    accountId: accountChoices ? currentAccountId : undefined,
  });
  // Whether the Host has reported this provider's accounts yet (unknown until it does).
  const accountsKnown = source.accountsKnown?.(harness) !== false;
  // Local account names live in browser storage, so React reads the label through their store.
  const currentLabel = useSyncExternalStore(
    subscribeProviderAccounts,
    () =>
      accountChoices && accountsKnown
        ? modelAccountLabel(current, currentAccountId, source.accounts)
        : current.name,
    () =>
      accountChoices && accountsKnown
        ? modelAccountLabel(current, currentAccountId, source.accounts)
        : current.name,
  );
  // The account is part of the identity only while there is a choice between
  // accounts; a lone default account stays out of the trigger.
  const triggerAccountLabel = useMemo(() => {
    if (!accountChoices || !currentAccountId || !supportsProviderAccounts(harness))
      return undefined;
    // A saved account that no longer exists is shown honestly instead of a blank label.
    if (source.accounts !== undefined) {
      // Not yet reported by the Host: keep the saved account unlabeled rather than "Unavailable".
      if (!accountsKnown) return undefined;
      const accounts = distinctProviderAccounts(source.accounts[harness] ?? [], currentAccountId);
      const saved = accounts.find((account) => account.id === currentAccountId);
      if (!saved)
        return currentAccountId !== "default" || (!implicitHostAccount && accounts.length > 0)
          ? t("Unavailable Host account")
          : undefined;
      return accounts.length > 1 || saved.id !== "default"
        ? accountDisplayLabel(accounts, saved)
        : undefined;
    }
    const accounts = distinctProviderAccounts(
      providerAccountsAtSnapshot(harness, accountsSnapshot),
      currentAccountId,
    );
    const saved = accounts.find((account) => account.id === currentAccountId);
    if (!saved)
      return currentAccountId !== "default" || accounts.length > 0
        ? t("Removed account")
        : undefined;
    return accounts.length > 1 ? accountDisplayLabel(accounts, saved) : undefined;
  }, [
    accountChoices,
    accountsKnown,
    accountsSnapshot,
    currentAccountId,
    harness,
    implicitHostAccount,
    source.accounts,
    t,
  ]);
  // Explicit field accounts can be shown without accountChoices. Missing accounts keep their warning.
  // oxlint-disable-next-line bycoda/compiler-owns-memo -- Reads the account store snapshot like triggerAccountLabel above; the compiler cannot prove that read pure, so the memo keeps the trigger from recomputing it each render.
  const fieldAccount = useMemo((): ModelTriggerBadgeData["account"] => {
    const selectedAccountId = explicitAccountId ?? (accountChoices ? currentAccountId : undefined);
    if (!field || inheritSelected || !selectedAccountId || !supportsProviderAccounts(harness))
      return undefined;
    if (source.accounts !== undefined) {
      if (!accountsKnown) return undefined;
      const accounts = distinctProviderAccounts(source.accounts[harness] ?? [], selectedAccountId);
      const saved = accounts.find((account) => account.id === selectedAccountId);
      if (!saved)
        return selectedAccountId !== "default" || (!implicitHostAccount && accounts.length > 0)
          ? { label: t("Unavailable Host account") }
          : undefined;
      return accounts.length > 1
        ? {
            label: accountDisplayLabel(accounts, saved),
            color: providerAccountColorValue({ id: saved.id, provider: harness }),
            number: accounts.indexOf(saved) + 1,
          }
        : undefined;
    }
    const accounts = distinctProviderAccounts(
      providerAccountsAtSnapshot(harness, accountsSnapshot),
      selectedAccountId,
    );
    const saved = accounts.find((account) => account.id === selectedAccountId);
    if (saved)
      return accounts.length > 1
        ? {
            label: accountDisplayLabel(accounts, saved),
            color: providerAccountColorValue({ ...saved, provider: harness }),
            number: accounts.indexOf(saved) + 1,
          }
        : undefined;
    if (selectedAccountId !== defaultProviderAccountId(harness) && selectedAccountId !== "default")
      return { label: t("Removed account") };
    return explicitAccountId
      ? { label: providerAccountLabel(harness, explicitAccountId) }
      : undefined;
  }, [
    explicitAccountId,
    accountChoices,
    accountsKnown,
    accountsSnapshot,
    currentAccountId,
    field,
    harness,
    implicitHostAccount,
    inheritSelected,
    source,
    t,
  ]);
  useLayoutEffect(() => {
    onCloseRef.current = onClose;
    currentRef.current = current;
  }, [onClose, current]);
  useLayoutEffect(() => {
    openRef.current = open;
    accountListOpenRef.current = accountListOpen;
  }, [open, accountListOpen]);
  const pickerHarnesses = useMemo(() => {
    return HARNESSES.filter(
      (id) =>
        (!allowedHarnesses || allowedHarnesses.includes(id)) &&
        pickerProviderAtRevision(
          id,
          project,
          source,
          availabilityVersion,
          visibilityVersion,
          projectVersion,
        ),
    );
  }, [source, allowedHarnesses, availabilityVersion, visibilityVersion, projectVersion, project]);
  const settings = useMemo(() => {
    // In beside-picker mode every option row renders as a toolbar pill, so the
    // menu lists models only.
    if (!open || hideSettings || !settingsEnabled) return [];
    if (settingsScope)
      return [
        settingsScope === "reasoning-and-speed" ? effortSetting(current) : undefined,
        fastSetting(current),
      ].filter((setting): setting is ModelSetting => setting !== undefined);
    // Delegation and Context lead; Fast and Reasoning stay near Model.
    const all = menuSettingsAtRevision(
      {
        current,
        harnesses: pickerHarnesses,
        source,
        accountChoices: true,
        currentAccountId,
        signedOutAccounts: usage ? signedOutAccountKeys(usage) : undefined,
        signedOutLabel: t("Not signed in"),
        savedAccountLabel: t("Saved account"),
        values,
        unavailable: (name) => t("Unavailable: {p0}", { p0: name }),
      },
      catalogVersion,
      accountsSnapshot,
    );
    return hideAgentSettings
      ? all.filter((setting) => settingGroupId(setting) !== "delegation")
      : all;
  }, [
    catalogVersion,
    accountsSnapshot,
    current,
    currentAccountId,
    hideAgentSettings,
    hideSettings,
    open,
    pickerHarnesses,
    settingsEnabled,
    settingsScope,
    source,
    t,
    usage,
    values,
  ]);
  // Moving option rows into Extras must not hide the current effort next to
  // the model name. Menu placement and the selection summary are independent.
  const triggerEffortSetting =
    showEffortSummary && !inheritSelected && settingsScope !== "speed"
      ? effortSetting(current)
      : undefined;
  const triggerEffortLabel = triggerEffortSetting
    ? settingValueLabel(triggerEffortSetting, values)
    : undefined;
  const triggerFastSetting =
    showEffortSummary && !inheritSelected ? fastSetting(current) : undefined;
  const triggerFastOn =
    triggerFastSetting?.kind === "toggle" && settingValue(triggerFastSetting, values) === "true";
  const triggerSpeedLabel =
    settingsScope === "speed" &&
    triggerFastSetting &&
    settingValue(triggerFastSetting, values) !== triggerFastSetting.value
      ? runSetting(triggerFastSetting).options.find(
          (option) => option.value === values[triggerFastSetting.id],
        )?.label
      : undefined;
  // Field trigger: Fast is on, off or (without the setting) not offered at all.
  const fastValues = fastToggleValues(triggerFastSetting);
  const triggerFastState: "on" | "off" | undefined = !triggerFastSetting
    ? undefined
    : triggerFastSetting.kind === "toggle"
      ? triggerFastOn
        ? "on"
        : "off"
      : fastValues
        ? settingValue(triggerFastSetting, values) === fastValues.on
          ? "on"
          : "off"
        : undefined;
  const triggerExtras =
    field && showEffortSummary && !inheritSelected
      ? pillSettings(current)
          .filter(
            (setting) =>
              (!settingsScope || setting === triggerFastSetting) &&
              setting !== triggerEffortSetting &&
              (setting !== triggerFastSetting || triggerFastState === undefined) &&
              !isDelegationSetting(setting) &&
              values[setting.id] !== undefined &&
              values[setting.id] !== setting.value,
          )
          .map((setting) => ({
            name: catalogText(t, settingLabel(setting)),
            label: catalogText(t, settingValueLabel(setting, values)),
            icon: speedTierIcon(setting, values[setting.id]!, "icon-xs"),
          }))
      : [];
  const triggerTitle = inheritSelected
    ? inherit.label
    : [HARNESS_TITLE[current.harness], current.provider?.name].filter(Boolean).join(" · ");
  const triggerAccountName = fieldAccount?.label ?? triggerAccountLabel;
  // In Settings fields, a retired/unknown model id keeps its own readable name instead of
  // silently displaying the provider's fallback default (which makes stale rows look duplicated).
  const resolvedModelName =
    field && model && !source.find(model) && current.id !== model && current.nativeId !== model
      ? humanizeModelId(model)
      : current.name;
  const triggerModelName = compactIdentity
    ? resolvedModelName.replace(/^(?:Claude(?: Code)?|Codex|Grok)(?:\s*[·:]\s*|\s+)(?=\S)/i, "")
    : resolvedModelName;
  const providerKey = pickerHarnesses.join(",");
  const visibleTab = coerceModelPickerTab(tab, (id) => pickerHarnesses.includes(id));
  const accountCatalog = JSON.parse(accountsSnapshot) as ModelAccountCatalog;
  const accountFor = (target: HarnessId) =>
    accountForTab(target, tabAccounts, current.harness, currentAccountId, accountCatalog);
  const railAccounts =
    accountChoices && open
      ? Object.fromEntries(
          pickerHarnesses.map((id) => [
            id,
            modelAccountIdentityIn(id, accountFor(id), accountCatalog),
          ]),
        )
      : undefined;
  const railLimitReasons: Partial<Record<HarnessId, string>> | undefined = open
    ? Object.fromEntries(
        pickerHarnesses.flatMap((id) => {
          const reason = limitReason(id, accountFor(id));
          return reason ? [[id, reason] as const] : [];
        }),
      )
    : undefined;
  const limitIssues =
    !inheritSelected && !settingsScope
      ? selectionLimitIssues({
          harness: current.harness,
          accountId: currentAccountId,
          values,
          limitReason,
        })
      : { limitedSubagentCount: 0, blocking: false };
  const agentsAlert = Boolean(limitIssues.advisorReason || limitIssues.limitedSubagentCount > 0);
  const triggerLimitTooltip = limitIssues.mainReason
    ? limitIssues.advisorReason
      ? t("Main model and Advisor reached their limit")
      : limitIssues.mainReason
    : limitIssues.advisorReason
      ? t("Advisor: {p0}", { p0: limitIssues.advisorReason })
      : limitIssues.limitedSubagentCount > 0
        ? t("{p0} subagent model at usage limit", { p0: limitIssues.limitedSubagentCount })
        : undefined;
  const activeAccount = triggerAccountLabel
    ? modelAccountIdentityIn(harness, currentAccountId, accountCatalog)
    : undefined;
  const browsedAccountId = visibleTab === "favorites" ? "" : accountFor(visibleTab);
  // Recent models that stopped being offered drop out of the open menu.
  const recentModels = useMemo(() => {
    return (recentMenu?.models ?? []).filter(
      (item) =>
        pickerHarnesses.includes(item.harness) &&
        modelEnabledAtRevision(source, item.id, catalogVersion),
    );
  }, [recentMenu, pickerHarnesses, source, catalogVersion]);
  const recentOpen = recentMenu != null && recentModels.length > 0;

  const searching = query.trim().length > 0;
  const listedModels = useMemo(
    () =>
      visibleModelsAtSnapshot(
        {
          source,
          tab: visibleTab,
          favorites,
          recents,
          harnesses: pickerHarnesses,
          query,
          hideSettings,
          accountChoices,
          accountFor: (target) =>
            accountForTab(target, tabAccounts, current.harness, currentAccountId, accountCatalog),
        },
        catalogVersion,
        accountsSnapshot,
      ),
    [
      source,
      catalogVersion,
      favorites,
      recents,
      pickerHarnesses,
      query,
      visibleTab,
      accountChoices,
      accountsSnapshot,
      tabAccounts,
      accountCatalog,
      current.harness,
      currentAccountId,
      hideSettings,
    ],
  );

  // An inherited (empty) choice has no current model to mark or start on.
  const markedChoiceKey = inheritSelected
    ? ""
    : hideSettings ||
        ((visibleTab === "favorites" || searching) &&
          listedModels.some((item) => modelChoiceKey(item) === currentChoiceKey))
      ? currentChoiceKey
      : modelChoiceKey({ ...current, accountId: undefined });
  const folding =
    hideSettings || searching || visibleTab === "favorites" ? undefined : olderLast(listedModels);
  const olderCount = folding ? folding.models.length - folding.olderFrom : 0;
  const olderOpen =
    folding !== undefined &&
    (olderToggled[visibleTab] ??
      folding.models
        .slice(folding.olderFrom)
        .some((item) => modelChoiceKey(item) === markedChoiceKey));
  const visibleModels = !folding
    ? listedModels
    : olderOpen
      ? folding.models
      : folding.models.slice(0, folding.olderFrom);
  const currentModelIndex = visibleModels.findIndex(
    (item) => modelChoiceKey(item) === markedChoiceKey,
  );
  const chosenModelIndex =
    activeModelKey == null
      ? -1
      : visibleModels.findIndex((item) => modelChoiceKey(item) === activeModelKey);
  // The selected model stays marked without scrolling the account rows out of view on open.
  const activeModel =
    chosenModelIndex >= 0
      ? chosenModelIndex
      : accountListOpen
        ? -1
        : Math.max(0, currentModelIndex);
  const setActiveModel = (next: number | ((index: number) => number)) => {
    const item = visibleModels[typeof next === "function" ? next(activeModel) : next];
    if (item) setActiveModelKey(modelChoiceKey(item));
  };
  const changeQuery = (next: string) => {
    setQuery(next);
    setActiveModelKey(null);
  };

  const dismiss = (restore: boolean) => {
    setOpen(false);
    setRecentMenu(null);
    setAccountListOpen(false);
    setSendGuardActive(false);
    setInitialSettingsTab(undefined);
    if (restore) {
      button.current?.focus({ preventScroll: true });
      onCloseRef.current?.();
    }
    externalTrigger?.onDismiss();
  };

  // Every open starts from the current provider with a fresh list, search and favorites.
  const beginOpen = (options?: { sendGuard?: boolean; settingsTab?: "settings" | "agents" }) => {
    setRecentMenu(null);
    setOpen(true);
    setTab(coerceModelPickerTab(current.harness, (id) => pickerHarnesses.includes(id)));
    setTabAccounts({});
    setAccountListOpen(false);
    setQuery("");
    setActiveModelKey(null);
    setFavorites(loadFavoriteModels());
    setRecents(loadRecentModelIds());
    setOlderToggled({});
    setSendGuardActive(Boolean(options?.sendGuard));
    setInitialSettingsTab(options?.settingsTab);
  };

  const togglePicker = () => {
    if (openRef.current) dismiss(true);
    else beginOpen();
  };

  const openRecentMenu = () => {
    const selected = currentRef.current;
    if (!selected) return;
    const models = accountModelChoices(
      recentMenuModels(selected, source, loadRecentModelChoices()).filter(
        (item) =>
          pickerHarnesses.includes(item.harness) &&
          modelEnabledAtRevision(source, item.id, catalogVersion),
      ),
      accountChoices,
      source.accounts,
      (item) => (item.harness === current.harness ? currentAccountId : undefined),
    );
    if (!models.length) return;
    const selectedIndex = models.findIndex((item) => modelChoiceKey(item) === currentChoiceKey);
    setOpen(false);
    setRecentMenu({
      models,
      initialId: selectedIndex >= 0 ? modelChoiceKey(models[selectedIndex]!) : undefined,
    });
  };

  // A bumped request opens the picker from outside (also on mount).
  if (openRequest !== seenOpenRequest) {
    setSeenOpenRequest(openRequest);
    if (openRequest !== 0) {
      if (open) setRecentMenu(null);
      else beginOpen();
    }
  }
  if (sendBlockedRequest !== seenSendBlocked) {
    setSeenSendBlocked(sendBlockedRequest);
    if (sendBlockedRequest !== 0) {
      const targetTab =
        !limitIssues.mainReason && limitIssues.advisorReason ? ("agents" as const) : "settings";
      if (open) {
        setRecentMenu(null);
        setSendGuardActive(true);
        setInitialSettingsTab(targetTab);
      } else {
        beginOpen({ sendGuard: true, settingsTab: targetTab });
      }
    }
  }

  const toggleFromHotkey = () => {
    // Native menu accelerators can arrive alongside the webview key event.
    const now = performance.now();
    if (now - lastHotkey.current < 80) return;
    lastHotkey.current = now;
    togglePicker();
  };

  // Source object/catalog updates must not reset a live menu or refresh the remote catalog in a loop.
  useEffect(() => {
    if (!open) return;
    refreshSource([current.harness]);
  }, [open, current.harness, source.id, refreshSource]);

  useEffect(() => {
    if (!open || visibleTab === "favorites") return;
    refreshSource([visibleTab]);
  }, [open, visibleTab, source.id, refreshSource]);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Attach window shortcut listeners only while this picker owns hotkeys or is open.
  useEffect(() => {
    if (!hotkeys && !open) return;
    const inBlockingUi = (target: EventTarget | null) => {
      if (!(target instanceof Element)) return false;
      if (target.closest(".bycoda-terminal")) return true;
      return Boolean(
        target.closest(
          `${COMPOSER_PICKER_SELECTOR}, [data-file-picker], [data-branch-picker], [data-access-picker], [data-model-control]`,
        ),
      );
    };

    const onKey = (event: KeyboardEvent) => {
      if (event.isComposing || event.repeat) return;
      if (!openRef.current && !event.metaKey && !event.ctrlKey && !event.altKey) return;
      const mod = event.metaKey || event.ctrlKey;
      const defaultSwitch = mod && !event.altKey && event.shiftKey && event.code === "Period";
      if (hotkeys && keybindingPressed("App: Switch Model", event, defaultSwitch)) {
        if (!openRef.current && inBlockingUi(event.target)) return;
        event.preventDefault();
        event.stopPropagation();
        toggleFromHotkey();
        return;
      }
      if (!openRef.current || event.key !== "Escape") return;
      // An open Access or Mode menu owns Escape, even before its list takes focus a frame later.
      if (document.querySelector("[data-access-picker], [data-composer-mode-menu]")) return;
      if (event.target instanceof Element) {
        if (
          event.target.closest(
            '[data-access-picker], [data-access-picker-trigger][aria-expanded="true"], [data-composer-mode-menu], [data-composer-mode-trigger][aria-expanded="true"]',
          )
        )
          return;
        const editor = document.querySelector("[data-model-subagent-editor]");
        const filterList = editor?.querySelector('[aria-haspopup="listbox"][aria-expanded="true"]');
        if (
          editor?.contains(event.target) ||
          (filterList &&
            event.target.closest('[role="listbox"]')?.id ===
              filterList.getAttribute("aria-controls"))
        )
          return;
      }
      event.preventDefault();
      event.stopPropagation();
      // Escape steps back from the account list before it closes the panel.
      if (accountListOpenRef.current) setAccountListOpen(false);
      else dismiss(true);
    };

    const onMenu = () => {
      if (!hotkeys) return;
      if (inBlockingUi(document.activeElement)) return;
      toggleFromHotkey();
    };

    window.addEventListener("keydown", onKey, true);
    window.addEventListener("open_model_picker", onMenu);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("open_model_picker", onMenu);
    };
  }, [hotkeys, open, source, providerKey, catalogVersion, visibilityVersion, projectVersion]);

  const settingLockOf = (setting: ModelSetting) =>
    settingLock(setting, current, values, extrasDisabled, extrasDisabledReason);
  const settingDisabled = (setting: ModelSetting) => settingLockOf(setting) !== undefined;

  const setSetting = (setting: ModelSetting, value: string) => {
    if (settingDisabled(setting)) return;
    const next = {
      ...values,
      [setting.id]:
        value ||
        (setting.id === "crossSubagents" ? "[]" : setting.id === "crossAdvisor" ? "null" : value),
    };
    if (setting.id === "crossSubagents") delete next.subagentModel;
    if (setting.id === "crossAdvisor" && value) delete next.advisor;
    if (setting.id === "crossAdvisor" && !value) next.advisor = "off";
    if (next[setting.id] === values[setting.id]) onSettingsChange(next, setting.id);
    else onSettingsChange(next);
  };

  const modelAccountId = (item: AccountModelChoice) =>
    hideSettings || recentOpen
      ? item.accountId
      : accountChoices && supportsProviderAccounts(item.harness)
        ? accountFor(item.harness)
        : undefined;
  const modelLimitReason = (item: AccountModelChoice) =>
    limitReason(
      item.harness,
      modelAccountId(item) ??
        accountForTab(item.harness, {}, current.harness, currentAccountId, accountCatalog),
    );

  const pickModel = (item: AccountModelChoice) => {
    if (
      !pickerHarnesses.includes(item.harness) ||
      !modelEnabledAtRevision(source, item.id, catalogVersion) ||
      !source.available(item.harness) ||
      modelLimitReason(item)
    )
      return;
    const accountId = modelAccountId(item);
    if (accountId) onChange(item.harness, item.id, accountId);
    else onChange(item.harness, item.id);
    if (hideSettings || recentOpen || closeOnPick) {
      dismiss(true);
    } else {
      setQuery("");
      setActiveModelKey(null);
    }
  };

  // Choosing an account on the current provider switches the current model to it; on another
  // provider it waits for the model picked there. Scoped settings can pin the current default.
  const selectAccount = (target: HarnessId, id: string) => {
    if (limitReason(target, id)) return;
    setTabAccounts((previous) => ({ ...previous, [target]: id }));
    if (target === current.harness && settingsEnabled && id !== currentAccountId)
      onChange(current.harness, current.id, id);
  };

  const pickInherit = () => {
    if (!inherit) return;
    inherit.onSelect();
    dismiss(true);
  };

  // Subagents toggle in place; every choice keeps the panel open.
  const pickSetting = (setting: ModelSetting, value: string) => {
    if (settingDisabled(setting)) return;
    setSetting(setting, delegationNextValue(setting, values, value));
  };

  const toggleFavorite = (id: string) => {
    // Persist once from the event, not from inside a state updater.
    const previous = favoritesRef.current;
    const next = previous.includes(id) ? previous.filter((item) => item !== id) : [...previous, id];
    favoritesRef.current = next;
    setFavorites(next);
    saveFavoriteModels(next);
  };

  const selectTab = (next: ModelPickerTab) => {
    setTab(next);
    setAccountListOpen(false);
    setQuery("");
    setActiveModelKey(null);
  };

  const Trigger = field ? SelectTrigger : Button;
  const platform = usePlatform();
  const recentShortcut = formatShortcutWith(RECENT_MODELS_SHORTCUT, platform, t);

  // The quick switch opens from the keyboard too: Alt+Down (the usual "open the list" chord)
  // and the context-menu keys, which also stand in for right-click on touch and keyboard.
  const onTriggerKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (event.nativeEvent.isComposing) return;
    const opensRecent =
      event.key === "ContextMenu" ||
      (event.key === "F10" &&
        event.shiftKey &&
        !event.altKey &&
        !event.ctrlKey &&
        !event.metaKey) ||
      (event.key === "ArrowDown" &&
        event.altKey &&
        !event.shiftKey &&
        !event.ctrlKey &&
        !event.metaKey);
    if (!opensRecent) return;
    event.preventDefault();
    event.stopPropagation();
    openRecentMenu();
  };

  return (
    <>
      {!externalTrigger && (
        <Tooltip
          asChild

          shortcut={hotkeys ? switchShortcut : null}

          label={triggerTitle}
          details={[
            ...(triggerLimitTooltip ? [triggerLimitTooltip] : []),
            ...(triggerAccountName ? [t("Account: {p0}", { p0: triggerAccountName })] : []),
            t("Recent models: right-click or {p0}", { p0: recentShortcut.text }),
          ]}
        >
          <Trigger
            {...(field
              ? { "data-field-size": "md", "data-state": open || recentOpen ? "open" : "closed" }
              : {
                  size: "sm" as const,
                  variant: presentation === "chip" ? ("chip" as const) : ("ghost" as const),
                })}
            className={field ? "bycoda-arc-select" : "w-auto max-w-full min-w-0 shrink-0"}
            data-model-picker-presentation={presentation}
            ref={button}
            motion="none"
            type="button"
            aria-label={
              inheritSelected
                ? inherit.label
                : `${HARNESS_TITLE[current.harness]}${
                    current.provider ? `, ${current.provider.name},` : ""
                  } ${triggerAccountName ? current.name : currentLabel}${triggerEffortLabel ? `, ${t("effort {p0}", { p0: triggerEffortLabel })}` : ""}${triggerFastOn ? `, ${t("Fast")}` : triggerFastState === "off" && field ? `, ${t("Fast off")}` : ""}${triggerAccountName ? `, ${t("Account: {p0}", { p0: triggerAccountName })}` : ""}${triggerExtras.map((extra) => `, ${extra.name}: ${extra.label}`).join("")}`
            }
            expanded={open || recentOpen}
            aria-haspopup="dialog"
            aria-keyshortcuts="Alt+ArrowDown Shift+F10"
            onKeyDown={onTriggerKeyDown}
            onPointerEnter={() => void preloadModelPicker().catch(() => {})}
            onFocus={() => void preloadModelPicker().catch(() => {})}
            onMouseDown={(event) => event.preventDefault()}
            onContextMenu={(event) => {
              event.preventDefault();

              event.stopPropagation();

              openRecentMenu();
            }}

            onClick={() => togglePicker()}
          >
            <span
              className={`flex min-w-0 flex-1 items-center gap-1.5${field ? " @container/model-trigger" : ""}`}
            >
              {inheritSelected ? (
                <Text
                  data-model-inherit
                  size="inherit"
                  tone="inherit"
                  truncate
                  className="min-w-0 flex-1 text-start"
                >
                  {inherit.label}
                </Text>
              ) : (
                <>
                  <span
                    data-model-provider-icon
                    className={`relative inline-flex shrink-0${!field && activeAccount?.accountNumber !== undefined ? " me-1.5" : ""}`}
                  >
                    <HarnessIcon harness={current.harness} className="size-4 shrink-0" />
                    {!field ? (
                      <ModelAccountNumber
                        compact
                        account={activeAccount}
                        className="absolute -end-2 -inset-bs-1.5"
                      />
                    ) : null}
                  </span>

                  <Text
                    data-model-trigger-name
                    size="inherit"
                    tone="inherit"
                    truncate
                    className="min-w-0"
                  >
                    {triggerModelName}
                  </Text>
                </>
              )}

              {field ? (
                <ModelTriggerBadges
                  account={fieldAccount}
                  effort={showEffortSummary && !inheritSelected ? triggerEffortLabel : undefined}
                  fast={triggerFastState}
                  extras={triggerExtras}
                />
              ) : (
                <>
                  {triggerAccountLabel && !inheritSelected ? (
                    <span
                      className={`flex min-w-0 max-w-24 shrink-[2] items-center gap-1${compactIdentity ? " @max-[31rem]/chat-composer:hidden" : ""}`}
                    >
                      {compactIdentity ? <span aria-hidden="true">·</span> : null}
                      <Text
                        data-model-account
                        size="inherit"
                        tone="secondary"
                        truncate
                        className="min-w-0"
                      >
                        {triggerAccountLabel}
                      </Text>
                    </span>
                  ) : null}

                  {triggerEffortLabel ? (
                    <Text
                      data-model-effort
                      size="inherit"
                      tone="secondary"
                      className={
                        compactIdentity
                          ? "shrink-0 before:me-1 before:content-['·'] @max-[31rem]/chat-composer:before:hidden"
                          : "shrink-0"
                      }
                    >
                      {triggerEffortLabel}
                    </Text>
                  ) : null}

                  {triggerSpeedLabel ? (
                    <Text data-model-fast size="inherit" tone="secondary" className="shrink-0">
                      {catalogText(t, triggerSpeedLabel)}
                    </Text>
                  ) : null}

                  {triggerFastOn && !triggerSpeedLabel ? (
                    <Zap
                      data-model-fast
                      className="icon-xs shrink-0"
                      tone="secondary"
                      fill="currentColor"
                      strokeWidth={1.5}
                      aria-hidden
                    />
                  ) : null}

                  {limitIssues.blocking || limitIssues.limitedSubagentCount > 0 ? (
                    <LimitAlertIcon size="sm" data-model-trigger-limit-alert="warning" />
                  ) : null}
                </>
              )}
            </span>
          </Trigger>
        </Tooltip>
      )}

      {open && hideSettings ? (
        <ModelFlyout
          anchor={button}
          side="top"
          autoFocusSearch
          onDismiss={(reason) => dismiss(reason === "escape")}
          harnesses={pickerHarnesses}
          tab={visibleTab}
          models={visibleModels}
          currentId={markedChoiceKey}
          active={activeModel}
          query={query}
          favorites={favorites}
          searchRef={search}
          onQuery={changeQuery}
          onSelectTab={selectTab}
          onActive={setActiveModel}
          onPick={pickModel}
          modelLimitReason={modelLimitReason}
          onToggleFavorite={toggleFavorite}
          extras={
            showExtras
              ? {
                  harness,
                  model,
                  accountId: currentAccountId,
                  values,
                  onSettingsChange,
                  disabled: extrasDisabled,
                  disabledReason: extrasDisabledReason
                    ? catalogText(t, extrasDisabledReason)
                    : undefined,
                }
              : undefined
          }
        />
      ) : null}

      {open && !hideSettings ? (
        <ModelPanel
          anchor={button}
          side={field ? "bottom" : "top"}
          project={settingsScope ? undefined : project}
          showProviderSettings={!settingsScope}
          modelAssist={
            assistContext && !settingsScope
              ? {
                  harness,
                  model,
                  draftText: assistContext.draftText,
                  getDraftText: assistContext.getDraftText,
                  contextUsage: assistContext.contextUsage,
                  sessionUsage: assistContext.sessionUsage,
                }
              : undefined
          }
          onDismiss={(reason) => dismiss(reason === "escape")}
          agentsAlert={agentsAlert}
          initialSettingsTab={initialSettingsTab}
          sendGuard={
            sendGuardActive
              ? {
                  mainBlocked: Boolean(limitIssues.mainReason),
                  advisorBlocked: Boolean(limitIssues.advisorReason),
                  onSendReady: onSendWhenReady,
                }
              : undefined
          }
          browser={{
            harnesses: pickerHarnesses,
            tab: visibleTab,
            models: visibleModels,
            currentId: markedChoiceKey,
            active: activeModel,
            query,
            favorites,
            searchRef: search,
            autoFocusSearch: true,
            onQuery: changeQuery,
            onSelectTab: selectTab,
            onActive: setActiveModel,
            onPick: pickModel,
            modelLimitReason,
            railLimitReasons,
            onToggleFavorite: toggleFavorite,
            railAccounts,
            showFacts: true,
            older:
              folding && olderCount > 0
                ? {
                    count: olderCount,
                    from: folding.olderFrom,
                    open: olderOpen,
                    onToggle: () =>
                      setOlderToggled((previous) => ({ ...previous, [visibleTab]: !olderOpen })),
                  }
                : undefined,
          }}

          // Inherit resets model authority; it is a separate action above the value list.

          leading={
            inherit ? (
              <Button
                className="w-full text-start"
                fullWidth
                variant="item"
                type="button"
                aria-pressed={inheritSelected}
                data-model-inherit-choice
                tooltip={inherit.label}
                tooltipWhen="overflow"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => pickInherit()}
              >
                <Text
                  as="span"
                  size="inherit"
                  tone="inherit"
                  weight={inheritSelected ? "medium" : undefined}
                  truncate
                  className="min-w-0 flex-1"
                >
                  {inherit.label}
                </Text>
                {inheritSelected ? <Check className="icon-sm shrink-0" tone="neutral" /> : null}
              </Button>
            ) : undefined
          }
          accountHarness={accountChoices && visibleTab !== "favorites" ? visibleTab : undefined}
          accountId={browsedAccountId}
          currentAccountId={accountChoices ? currentAccountId : undefined}
          accountUsage={accountUsage}
          accountListOpen={accountListOpen}
          onAccountListOpen={setAccountListOpen}
          onSelectAccount={selectAccount}
          conversationSettings={
            (accessMode && onAccessModeChange) || modeControl ? (
              <div className="flex flex-col gap-2.5">
                {accessMode && onAccessModeChange ? (
                  <div className="flex items-center justify-between gap-2">
                    <Text size="caption" tone="inherit" weight="medium">
                      {t("Access")}
                    </Text>
                    <AccessPicker
                      value={accessMode}
                      busy={accessBusy}
                      unavailable={unavailableRuntimeModes(harness)}
                      onChange={onAccessModeChange}
                    />
                  </div>
                ) : null}
                {modeControl ? (
                  <div className="flex items-center justify-between gap-2">
                    <Text size="caption" tone="inherit" weight="medium">
                      {t("Mode")}
                    </Text>
                    {modeControl}
                  </div>
                ) : null}
              </div>
            ) : undefined
          }
          settings={
            !settingsEnabled || ((settingsScope || hideAgentSettings) && settings.length === 0)
              ? undefined
              : {
                  current,
                  settings,
                  values,
                  locked: settingDisabled,
                  lockReason: (setting) => settingLockOf(setting)?.reason,
                  onChoose: pickSetting,
                  onSet: setSetting,
                }
          }
        />
      ) : null}

      {recentOpen ? (
        <DropdownMenu
          anchor={button}
          label={t("Recently used models")}
          side="top"
          align="start"
          size="sm"
          highlight="state"
          initialActiveId={recentMenu?.initialId}
          items={[
            ...(recentModels.some((item) => source.available(item.harness))
              ? []
              : [
                  {
                    kind: "content",
                    id: "empty",
                    node: (
                      <LiveText
                        className="px-2 py-1"
                        size="caption"
                        tone="secondary"
                        text={t(
                          "No available provider models found. Check Providers and try again.",
                        )}
                      />
                    ),
                  } satisfies DropdownMenuItem,
                ]),
            ...recentModels.map((item): DropdownMenuItem => ({
              kind: "item",
              id: modelChoiceKey(item),
              label: item.name,
              icon: <HarnessIcon harness={item.harness} className="icon-sm shrink-0" />,
              trailing: recentModels.some((other) => other !== item && other.name === item.name) ? (
                <Text size="caption" tone="secondary">
                  {HARNESS_TITLE[item.harness]}
                  {item.provider ? ` · ${item.provider.name}` : ""}
                </Text>
              ) : undefined,
              checked: modelChoiceKey(item) === currentChoiceKey,
              selectionRole: "radio",
              disabled: !source.available(item.harness) || !!modelLimitReason(item),
              description: modelLimitReason(item),
            })),
          ]}
          onPick={(id) => {
            const item = recentModels.find((model) => modelChoiceKey(model) === id);
            if (item) pickModel(item);
          }}
          onClose={() => setRecentMenu(null)}
          data-model-picker=""
        />
      ) : null}
    </>
  );
}

export function ModelControlPills({
  harness,
  model,
  values,
  onSettingsChange,
  onClose,
  omitEffort = false,
}: Pick<Props, "harness" | "model" | "values" | "onSettingsChange" | "onClose"> & {
  /** The picker beside these pills already shows the current effort. */
  omitEffort?: boolean;
}) {
  useLocale();
  const catalogVersion = useSyncExternalStore(subscribeModels, getModelSnapshot, getModelSnapshot);
  void catalogVersion;
  const source = useModelSource();
  const current = source.resolve(harness, model);
  const offered = source.modelsFor(harness);
  const offeredPills = pillSettings(current).map((setting) =>
    offeredDelegationSetting(setting, offered, settingValue(setting, values), current),
  );
  const isEffortPill = (setting: ModelSetting) =>
    setting.kind === "select" && isEffortSetting(setting);
  const pills = omitEffort
    ? offeredPills.filter((setting) => !isEffortPill(setting))
    : offeredPills;
  const effort = pills.find(isEffortPill);
  const groupedSettings = effort
    ? pills.filter((setting) => setting.id === "fast" || setting.id === "serviceTier")
    : [];
  if (pills.length === 0) return null;
  return (
    <>
      {pills.map((setting) => {
        if (groupedSettings.some((grouped) => grouped.id === setting.id)) {
          return null;
        }
        return setting.kind === "toggle" ? (
          <TogglePill
            key={setting.id}
            setting={setting}
            values={values}
            onSettingsChange={onSettingsChange}
          />
        ) : (
          <SelectPill
            key={setting.id}
            setting={setting}
            values={values}
            onSettingsChange={onSettingsChange}
            onClose={onClose}
            harness={harness}
            additionalSettings={setting.id === effort?.id ? groupedSettings : undefined}
          />
        );
      })}
    </>
  );
}

function SelectPill({
  setting,
  values,
  onSettingsChange,
  onClose,
  additionalSettings,
}: {
  setting: ModelSetting;
  values: Record<string, string>;
  onSettingsChange: (settings: Record<string, string>) => void;
  onClose?: () => void;
  harness: HarnessId;
  additionalSettings?: ModelSetting[];
}) {
  const t = useT();
  return (
    <>
      {[setting, ...(additionalSettings ?? [])]
        .map((item) => runSetting(item))
        .map((item) => (
          <SearchableSelect
            hideLabel
            variant="pill"
            searchable={false}
            loopNavigation
            key={item.id}
            label={catalogText(t, settingLabel(item))}
            value={runSettingValue(item, settingValue(item, values))}
            options={item.options.map((option) => ({
              value: option.value,

              label: catalogText(t, option.label),

              icon: isEffortSetting(item) ? (
                <Gauge className="icon-sm" />
              ) : (
                speedTierIcon(item, option.value)
              ),
            }))}

            onChange={(value) => onSettingsChange({ ...values, [item.id]: value })}

            onClose={(restoreFocus) => {
              if (restoreFocus) onClose?.();
            }}

            triggerProps={{
              "aria-label": `${catalogText(t, settingLabel(item))}: ${catalogText(t, settingValueLabel(item, { ...values, [item.id]: runSettingValue(item, settingValue(item, values)) }))}`,

              onMouseDown: (event) => event.preventDefault(),

              tooltip: item.description
                ? {
                    label: catalogText(t, settingLabel(item)),
                    details: [catalogText(t, item.description)],
                  }
                : undefined,
            }}
          />
        ))}
    </>
  );
}
