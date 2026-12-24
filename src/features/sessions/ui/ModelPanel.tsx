import type { CSSProperties } from "react";
import { useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useT } from "../../../shared/i18n";
import { Badge } from "../../../shared/ui/Badge";
import { Button } from "../../../shared/ui/Button";
import { Spinner } from "../../../shared/ui/Spinner";
import { Check, Home, RefreshCw, Settings } from "../../../shared/ui/icons";
import { Text } from "../../../shared/ui/Text";
import { LimitAlertIcon } from "./ModelAccountIdentity";
import { Popover } from "../../../shared/ui/Popover";
import {
  DEFAULT_PROVIDER_ACCOUNT_ID,
  providerAccountLabel,
  providerAccounts,
  subscribeProviderAccounts,
  supportsProviderAccounts,
} from "../../providers/public/providerAccounts";
import { openProviderSettings } from "../../providers/public/providerSettingsLink";
import {
  hasProjectDefaults,
  isModelDefault,
  modelDefault,
  type ModelDefault,
} from "../model/modelDefaultMark";
import { subscribeModels, type AgentModel, type ModelSetting } from "../model/models";
import {
  clearProjectDefault,
  pinProjectDefault,
  subscribeProjectProviders,
} from "../model/projectProviders";
import { HARNESS_TITLE, type HarnessId } from "../model/session";
import {
  ModelAccountControl,
  ModelAccountList,
  usePanelAccounts,
  type usePickerAccountUsage,
} from "./ModelAccountSwitcher";
import { ModelBrowser, type ModelBrowserProps, type ModelDefaultMark } from "./ModelBrowser";
import { ModelSettingHelp, ModelSettingsColumn } from "./ModelSettingsColumn";
import { ModelSettingPicker } from "./ModelSettingPicker";
import { isSubagentSetting } from "../model/crossDelegation";
import type { AccountModelChoice, ModelAccountCatalog } from "../model/accountModelChoices";
import { useModelSource } from "./modelSource";
import { accountSwitcherKind } from "../model/modelPanelData";
import {
  buildModelAssistDraft,
  DecisionAssistTrigger,
  type AssistContextUsage,
  type AssistSessionUsage,
} from "../../decision-assist/public/decisionAssist";

const PANEL_WIDTH = 760;
const MODEL_LIST_WIDTH = 440;
const PANEL_HEIGHT = 480;

export type ModelPanelSettings = {
  current: AgentModel;
  settings: ModelSetting[];
  values: Record<string, string>;
  locked: (setting: ModelSetting) => boolean;
  lockReason?: (setting: ModelSetting) => string | undefined;
  onChoose: (setting: ModelSetting, value: string) => void;
  onSet: (setting: ModelSetting, value: string) => void;
};

/**
 * The composer's model panel: providers, models with the provider's account control, and the
 * selected model's options side by side on one frosted surface.
 */
export function ModelPanel({
  anchor,
  side,
  project,
  browser,
  leading,
  accountHarness,
  accountId,
  currentAccountId,
  accountUsage,
  accountListOpen,
  onAccountListOpen,
  onSelectAccount,
  conversationSettings,
  settings,
  showProviderSettings = true,
  modelAssist,
  agentsAlert,
  initialSettingsTab,
  sendGuard,
  onDismiss,
}: {
  anchor: { current: HTMLButtonElement | null };
  side: "top" | "bottom";
  /** Project whose default the panel marks and lets the owner pin; none without a project. */
  project?: string;
  browser: Omit<ModelBrowserProps, "header" | "leading" | "body" | "footer">;
  /** First list row, e.g. an inherit choice. */
  leading?: ReactNode;
  /** Provider being browsed, when it has an account choice; none on the mixed first tab. */
  accountHarness?: HarnessId;
  accountId: string;
  /** Account the selected model runs on; unset where the caller offers no account choice. */
  currentAccountId?: string;
  accountUsage: ReturnType<typeof usePickerAccountUsage>;
  accountListOpen: boolean;
  onAccountListOpen: (open: boolean) => void;
  onSelectAccount: (harness: HarnessId, accountId: string) => void;
  conversationSettings?: ReactNode;
  /** Absent while an inherited choice has no model to configure. */
  settings?: ModelPanelSettings;
  showProviderSettings?: boolean;
  /** Optional session/draft context for user-initiated cost-aware model suggestions. */
  modelAssist?: {
    harness: HarnessId;
    model: string;
    draftText?: string;
    getDraftText?: () => string;
    contextUsage?: AssistContextUsage;
    sessionUsage?: AssistSessionUsage;
  };
  /** Exclamation badge on the Agents tab when Advisor or Subagents hit limit. */
  agentsAlert?: boolean;
  /** Tab to open on initially (e.g. "agents" when only Advisor needs change on send). */
  initialSettingsTab?: "settings" | "agents";
  /** Guided send-block status shown quietly in the existing footer strip. */
  sendGuard?: {
    mainBlocked: boolean;
    advisorBlocked: boolean;
    onSendReady?: () => void;
  };
  onDismiss: (reason: "outside" | "escape") => void;
}) {
  const t = useT();
  const source = useModelSource();
  const isRemoteSource = Boolean(source.id);
  const [explained, setExplained] = useState<ModelSetting | null>(null);
  const [editingSubagents, setEditingSubagents] = useState(false);
  const [settingsTab, setSettingsTab] = useState<"settings" | "agents">(
    initialSettingsTab ?? "settings",
  );
  const [seenInitialTab, setSeenInitialTab] = useState(initialSettingsTab);
  if (initialSettingsTab !== seenInitialTab) {
    setSeenInitialTab(initialSettingsTab);
    if (initialSettingsTab) setSettingsTab(initialSettingsTab);
  }
  const content = useRef<HTMLDivElement>(null);
  const restoreSubagents = useRef(false);
  const subagents = editingSubagents ? settings?.settings.find(isSubagentSetting) : undefined;
  function closeSubagents() {
    restoreSubagents.current = true;
    setEditingSubagents(false);
  }
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Restore DOM focus when the subagent controls become available again.
  useLayoutEffect(() => {
    if (editingSubagents || !restoreSubagents.current) return;
    restoreSubagents.current = false;
    const row = content.current?.querySelector('[data-setting-id="crossSubagents"]');
    (
      row?.querySelector<HTMLElement>("[data-model-setting-add]") ??
      row?.querySelector<HTMLElement>('[aria-checked="true"]') ??
      row?.querySelector<HTMLElement>("button")
    )?.focus({ preventScroll: true });
  }, [editingSubagents]);
  const browsedAccounts = usePanelAccounts(accountHarness, accountUsage, accountId);
  const currentHarness = currentAccountId ? settings?.current.harness : undefined;
  const currentAccounts = usePanelAccounts(currentHarness, accountUsage, currentAccountId);
  // The selected model's account sits with its other settings. Another provider's account is
  // chosen above that provider's models, before one of them is picked.
  const accountInSettings =
    currentHarness !== undefined && (!accountHarness || accountHarness === currentHarness);
  const shownHarness = accountInSettings ? currentHarness : accountHarness;
  const shownAccounts = accountInSettings ? currentAccounts : browsedAccounts;
  const shownAccountId = accountInSettings ? currentAccountId! : accountId;
  const accountControl = accountSwitcherKind(shownAccounts.length);
  const inlineAccounts = accountControl === "label" && shownAccounts[0].id !== shownAccountId;
  const showAccountMenu = accountControl === "menu" || accountControl === "search";
  const listOpen = accountListOpen && showAccountMenu;
  const defaultMark = useDefaultMark(
    project,
    browser.tab,
    accountHarness && browsedAccounts.length > 1 ? accountId : undefined,
    settings && {
      model: settings.current,
      accountId: currentAccounts.length > 1 ? currentAccountId : undefined,
    },
  );
  const markedAccountId =
    defaultMark && defaultMark.value.harness === shownHarness
      ? defaultMark.value.accountId
      : undefined;
  const hostProfiles =
    shownHarness && source.accounts
      ? source.accounts[shownHarness as keyof ModelAccountCatalog]
      : undefined;
  const resolvedMarkedAccountId =
    hostProfiles && markedAccountId === DEFAULT_PROVIDER_ACCOUNT_ID
      ? (hostProfiles.find((account) => account.isDefault)?.id ??
        (hostProfiles.some(
          (account) =>
            account.id !== DEFAULT_PROVIDER_ACCOUNT_ID && account.isDefault !== undefined,
        )
          ? undefined
          : markedAccountId))
      : markedAccountId;
  // A hidden duplicate profile marks the listed account with the same sign-in instead.
  const defaultAccountId =
    resolvedMarkedAccountId &&
    !shownAccounts.some((account) => account.id === resolvedMarkedAccountId)
      ? (hostProfiles?.find((account) => account.id === resolvedMarkedAccountId)?.duplicateOf ??
        resolvedMarkedAccountId)
      : resolvedMarkedAccountId;

  const pickAccount = (id: string) => {
    onAccountListOpen(false);
    if (shownHarness) onSelectAccount(shownHarness, id);
  };
  const accountList =
    inlineAccounts || listOpen ? (
      <ModelAccountList
        accounts={shownAccounts}
        accountId={shownAccountId}
        defaultAccountId={defaultAccountId}
        now={accountUsage.now}
        inline={inlineAccounts}
        onSelect={pickAccount}
      />
    ) : undefined;
  const accountMenu = showAccountMenu ? (
    <ModelAccountControl
      accounts={shownAccounts}
      accountId={shownAccountId}
      defaultAccountId={defaultAccountId}
      listOpen={listOpen}
      onToggleList={() => onAccountListOpen(!listOpen)}
    />
  ) : null;

  return (
    <Popover
      anchor={anchor}
      side={side}
      width={settings || conversationSettings ? PANEL_WIDTH : MODEL_LIST_WIDTH}
      maxHeight={PANEL_HEIGHT}
      frosted
      dismissOnEscape={false}
      onDismiss={onDismiss}
      kind="dialog"
      aria-label={t("Model and settings")}
      data-model-picker
      data-model-panel
      style={
        {
          "--layout-height": `${PANEL_HEIGHT}px`,
        } as CSSProperties
      }
      className="flex min-h-0 flex-col overflow-hidden [height:var(--layout-height)]"
    >
      {/* Narrow panels stack the settings under the list instead of squeezing the list. */}
      <div ref={content} className="@container/model-panel flex min-h-0 min-w-0 flex-1">
        <div className="flex min-h-0 min-w-0 flex-1 @max-[32rem]/model-panel:flex-col @max-[32rem]/model-panel:overflow-y-auto">
          <ModelBrowser
            {...browser}
            defaultMark={defaultMark?.mark}
            holdPreview={listOpen}
            editor={
              subagents && settings ? (
                <ModelSettingPicker
                  key={settings.current.id}
                  setting={subagents}
                  values={settings.values}
                  disabled={settings.locked(subagents)}
                  limitReason={accountUsage.limitReason}
                  onChoose={() => undefined}
                  onClose={closeSubagents}
                  onApply={(value) => {
                    settings.onSet(subagents, value);
                    closeSubagents();
                  }}
                />
              ) : undefined
            }
            header={
              accountInSettings ? undefined : (
                <>
                  {accountMenu ? (
                    <div className="flex shrink-0 justify-end px-3 py-1">{accountMenu}</div>
                  ) : null}
                  {inlineAccounts ? accountList : null}
                </>
              )
            }
            leading={leading}
            body={listOpen && !accountInSettings ? accountList : undefined}
          />
          {settings ? (
            <ModelSettingsColumn
              {...settings}
              limitReason={accountUsage.limitReason}
              activeTab={settingsTab}
              onTabChange={setSettingsTab}
              agentsAlert={agentsAlert}
              conversationSettings={conversationSettings}
              onExplain={setExplained}
              onEditSubagents={() => setEditingSubagents(true)}
              editingSubagents={!!subagents}
              account={accountInSettings ? accountMenu : undefined}
              accountList={accountInSettings ? accountList : undefined}
            />
          ) : null}
        </div>
      </div>
      {settings ||
      isRemoteSource ||
      accountUsage.hasUsageSource ||
      sendGuard ||
      defaultMark?.pin ||
      (modelAssist && browser.models.length >= 2) ? (
        <ModelSettingHelp
          setting={explained}
          settings={settings?.settings ?? []}
          leading={
            isRemoteSource ? (
              <Badge
                size="xs"
                variant="dot"
                tone="info"
                truncate
                className="max-w-44 shrink-0"
                data-model-source="remote"
              >
                {source.label ?? t("Remote host")}
              </Badge>
            ) : undefined
          }
          statusNotice={
            sendGuard ? (
              sendGuard.mainBlocked && sendGuard.advisorBlocked ? (
                <>
                  <LimitAlertIcon size="sm" />
                  <Text size="caption" tone="secondary" truncate className="min-w-0">
                    {t("Change main model and Advisor to send")}
                  </Text>
                  {settingsTab !== "agents" ? (
                    <Button
                      variant="secondary"
                      size="sm"
                      shape="pill"
                      type="button"
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => setSettingsTab("agents")}
                    >
                      {t("Agents")}
                    </Button>
                  ) : null}
                </>
              ) : sendGuard.mainBlocked ? (
                <>
                  <LimitAlertIcon size="sm" />
                  <Text size="caption" tone="secondary" truncate className="min-w-0">
                    {t("Choose another model to send")}
                  </Text>
                </>
              ) : sendGuard.advisorBlocked ? (
                <>
                  <LimitAlertIcon size="sm" />
                  <Text size="caption" tone="secondary" truncate className="min-w-0">
                    {t("Change or turn off Advisor to send")}
                  </Text>
                  {settingsTab !== "agents" ? (
                    <Button
                      variant="secondary"
                      size="sm"
                      shape="pill"
                      type="button"
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => setSettingsTab("agents")}
                    >
                      {t("Agents")}
                    </Button>
                  ) : null}
                </>
              ) : (
                <>
                  <Check className="icon-xs shrink-0" tone="success" aria-hidden />
                  <Text size="caption" tone="neutral" weight="medium" truncate className="min-w-0">
                    {t("Ready to send")}
                  </Text>
                  {sendGuard.onSendReady ? (
                    <Button
                      variant="secondary"
                      size="sm"
                      shape="pill"
                      type="button"
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => {
                        onDismiss("outside");
                        sendGuard.onSendReady?.();
                      }}
                    >
                      {t("Send")}
                    </Button>
                  ) : null}
                </>
              )
            ) : undefined
          }
          trailing={
            isRemoteSource ||
            accountUsage.hasUsageSource ||
            showProviderSettings ||
            defaultMark?.pin ||
            (modelAssist && browser.models.length >= 2) ? (
              <span className="flex min-w-0 items-center gap-0.5">
                {defaultMark?.pin ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    type="button"
                    pressed={defaultMark.pin.pinned}
                    data-model-pin-default
                    className="min-w-0"
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={defaultMark.pin.onToggle}
                  >
                    <Home className="icon-sm" strokeWidth={1.5} />
                    <Text size="inherit" tone="inherit" truncate className="min-w-0">
                      {defaultMark.pin.pinned
                        ? t("Remove project default")
                        : t("Make default for this project")}
                    </Text>
                  </Button>
                ) : null}
                {modelAssist && browser.models.length >= 2 ? (
                  <DecisionAssistTrigger<Record<string, AccountModelChoice>>
                    kind="model"
                    iconOnly
                    size="sm"
                    label={t("Suggest cost-aware model")}
                    cwd={project}
                    scopeKey={`${project ?? ""}:${browser.tab}`}
                    buildDraft={() =>
                      buildModelAssistDraft({
                        currentHarness: modelAssist.harness,
                        currentModelId: modelAssist.model,
                        models: browser.models.filter(
                          (item) => !browser.modelLimitReason?.(item as AccountModelChoice),
                        ),
                        draftText: modelAssist.getDraftText?.() ?? modelAssist.draftText,
                        contextUsage: modelAssist.contextUsage,
                        sessionUsage: modelAssist.sessionUsage,
                      }).draft
                    }
                    canApply={(choiceId, snapshot) => {
                      const chosen = snapshot?.[choiceId];
                      if (!chosen) return false;
                      return browser.models.some(
                        (item) =>
                          item.harness === chosen.harness &&
                          item.id === chosen.id &&
                          ("accountId" in item ? item.accountId : undefined) === chosen.accountId &&
                          !browser.modelLimitReason?.(item as AccountModelChoice),
                      );
                    }}
                    onApply={(choiceId, snapshot) => {
                      const chosen = snapshot?.[choiceId];
                      if (!chosen) return;
                      const liveMatch = browser.models.find(
                        (item) =>
                          item.harness === chosen.harness &&
                          item.id === chosen.id &&
                          ("accountId" in item ? item.accountId : undefined) === chosen.accountId,
                      );
                      if (liveMatch) browser.onPick(liveMatch);
                    }}
                  />
                ) : null}
                {isRemoteSource || accountUsage.hasUsageSource ? (
                  <Button
                    iconOnly
                    variant="ghost"
                    size="sm"
                    type="button"
                    aria-busy={accountUsage.refreshing || undefined}
                    label={t("Refresh models and limits")}
                    data-model-refresh
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => {
                      accountUsage.refresh();
                      source.refresh(browser.harnesses);
                    }}
                  >
                    {accountUsage.refreshing ? (
                      <Spinner size="sm" />
                    ) : (
                      <RefreshCw className="icon-sm" strokeWidth={1.5} />
                    )}
                  </Button>
                ) : null}
                {showProviderSettings ? (
                  <Button
                    iconOnly
                    variant="ghost"
                    size="sm"
                    type="button"
                    label={t("Provider settings")}
                    data-model-provider-settings
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => {
                      onDismiss("outside");
                      openProviderSettings();
                    }}
                  >
                    <Settings className="icon-sm" strokeWidth={1.5} />
                  </Button>
                ) : null}
              </span>
            ) : undefined
          }
        />
      ) : null}
    </Popover>
  );
}

function subscribeDefaultMark(onChange: () => void): () => void {
  const unsubscribe = [subscribeModels, subscribeProjectProviders, subscribeProviderAccounts].map(
    (subscribe) => subscribe(onChange),
  );
  return () => unsubscribe.forEach((off) => off());
}

/** The project's default and its account label, read from browser storage as one comparable string. */
function readDefaultMark(project: string | undefined, local: boolean): string {
  if (!hasProjectDefaults(project)) return "";
  const value = modelDefault(project, !local);
  const { harness, accountId } = value;
  // The account joins the path only when the provider has more than one to choose from.
  const accountName =
    local && accountId && supportsProviderAccounts(harness) && providerAccounts(harness).length > 1
      ? providerAccountLabel(harness, accountId)
      : undefined;
  return JSON.stringify({ value, accountName });
}

/**
 * The project's default as rail, account and row marks. `accountId` is the account the browsed
 * provider's rows run on, when the panel offers a choice of accounts; `selected` is the model the
 * footer offers to pin or unpin.
 */
function useDefaultMark(
  project: string | undefined,
  tab: ModelBrowserProps["tab"],
  accountId: string | undefined,
  selected: { model: AgentModel; accountId?: string } | undefined,
):
  | {
      value: ModelDefault;
      mark: ModelDefaultMark;
      pin?: { pinned: boolean; onToggle: () => void };
    }
  | undefined {
  const source = useModelSource();
  const local = source.accounts === undefined;
  const snapshot = useSyncExternalStore(
    subscribeDefaultMark,
    () => readDefaultMark(project, local),
    () => readDefaultMark(project, local),
  );
  if (!hasProjectDefaults(project) || !snapshot) return undefined;
  const { value, accountName } = JSON.parse(snapshot) as {
    value: ModelDefault;
    accountName?: string;
  };
  const { harness } = value;
  const path = [HARNESS_TITLE[harness], accountName, source.resolve(harness, value.model).name]
    .filter(Boolean)
    .join(" › ");
  const viewedAccount = (item: AccountModelChoice) =>
    tab === "favorites" ? item.accountId : tab === item.harness ? accountId : undefined;
  const pinned =
    !!selected &&
    value.pinned &&
    isModelDefault(value, selected.model.harness, selected.model.id, selected.accountId);
  return {
    value,
    pin: selected && {
      pinned,
      onToggle: () =>
        pinned
          ? clearProjectDefault(project)
          : pinProjectDefault(
              project,
              selected.model.harness,
              selected.model.id,
              local ? selected.accountId : undefined,
            ),
    },
    mark: {
      harness,
      pinned: value.pinned,
      path,
      isDefault: (item) => isModelDefault(value, item.harness, item.id, viewedAccount(item)),
    },
  };
}
