import { surfaceAttributes } from "../../../shared/ui/Surface";
import { ActionHost } from "../../../shared/ui/ActionHost";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { ErrorDetails } from "../../../shared/ui/ErrorDetails";
import { Text } from "../../../shared/ui/Text";
import { Group, Row, SettingsFeedback } from "../../../shared/ui/settings";
import { t, useLocale } from "../../../shared/i18n";
import { ConfirmDialog } from "../../../shared/ui/ConfirmDialog";
import { MoreHorizontal, Plus, Star } from "../../../shared/ui/icons";
import { DropdownMenu, type DropdownMenuItem } from "../../../shared/ui/DropdownMenu";
import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
  type ReactNode,
} from "react";

import { loginHarness } from "../../../integrations/harness/core/auth";

import { HARNESS_TITLE, type HarnessId } from "../../sessions";
import { cleanupRemovedProviderAccount } from "../../model-routing/public/delegation";

import {
  newProviderAccount,
  providerAccounts,
  providerAccountsStorageRevision,
  PROVIDER_ACCOUNT_PROVIDERS,
  removeProviderAccount,
  editProviderAccount,
  setDefaultProviderAccount,
  DEFAULT_PROVIDER_ACCOUNT_ID,
  isTerminalProviderAccount,
  subscribeProviderAccounts,
  type ProviderAccount,
  type ProviderAccountProvider,
  supportsProviderAccounts,
  isSharedCliAccountProvider,
  SHARED_CLI_ACCOUNT_PROVIDERS,
} from "../../providers/public/providerAccounts";
import {
  removeProviderAccountCredentials,
  signOutProviderAccountCredentials,
} from "../../providers/model/providerAccountCredentials";
import {
  assertUniqueProviderAccount,
  registerProviderAccount,
} from "../../providers/model/providerAccountRegistration";
import { refreshProviderAccountChoices } from "../../providers/public/providerAccounts";
import {
  ProviderAccountError,
  providerAccountErrorText,
  safeProviderAccountDetail,
  type ProviderAccountAction,
} from "../../providers/public/providerAccountError";
import {
  duplicateAccountSignIns,
  identityKey,
  useProviderAccountIdentities,
} from "../../providers/model/providerAccountIdentity";
import { ProviderAccountSubtitle } from "../../providers/ui/ProviderAccountSubtitle";
import { AccountColorPopover } from "../../providers/ui/AccountColorPicker";
import { AccountColorDot } from "../../providers/ui/AccountColorDot";
import { exhaustedExplanation } from "../../providers/ui/providerStatus";

import {
  accountStatus,
  usageRenewalPending,
  accountUsageKey,
  providerAccountSignedOut,
  useProviderAccountUsage,
} from "../../providers/model/accountUsage";
import type { ProviderRateLimits } from "../../providers/model/rateLimits";
import { clearCachedRateLimits, loadRateLimits } from "../../providers/model/rateLimitsCache";
import { AccountStatusLabel, AccountUsageRefresh } from "../../providers/ui/ProviderAccountUsage";

import { AntigravityAccountSettings } from "./AntigravityAccountSettings";
import { AccountKindTag, SharedCliAccountCard } from "./SharedCliAccountCard";
import {
  inspectTerminalProfile,
  saveConnectedTerminalProfile,
  TerminalProfileDiscovery,
  type TerminalProfile,
} from "./TerminalProfileDiscovery";
import { ProviderAccountDialog, type AccountEditor } from "../../providers/public/accountIdentity";
import { Button } from "../../../shared/ui/Button";
import { probeHarnessAvailability } from "../../../integrations/harness/core/availability";
import { refreshHarnessCatalogs } from "../../../integrations/harness/core/registry";

const SETTINGS_HARNESSES: readonly HarnessId[] = [
  ...PROVIDER_ACCOUNT_PROVIDERS,
  "cursor",
  ...SHARED_CLI_ACCOUNT_PROVIDERS,
];

type SettingsAccountEditor = AccountEditor & {
  existing?: Pick<TerminalProfile, "provider" | "id" | "path">;
};

export function ProviderAccountsSettings({
  harness,
  visible = true,
  onBusyChange,
  onStandaloneSignIn,
  cliControls,
  cliMissing = false,
}: {
  harness?: HarnessId;
  visible?: boolean;
  onBusyChange?: (busy: boolean) => void;
  onStandaloneSignIn?: (provider: HarnessId | null) => void;
  cliControls?: ReactNode;
  /** The CLI check answered that the shown provider's CLI is not installed; unchecked is not missing. */
  cliMissing?: boolean;
}) {
  useLocale();
  const accountsRevision = useSyncExternalStore(
    subscribeProviderAccounts,
    providerAccountsStorageRevision,
    providerAccountsStorageRevision,
  );
  // Local refreshes cover sign-in and removal results the account list itself does not show.
  const [refreshes, setVersion] = useState(0);
  const version = `${refreshes}|${accountsRevision}`;
  const [editor, setEditorState] = useState<SettingsAccountEditor | null>(null);
  const [working, setWorking] = useState<string | null>(null);
  // The failure is kept as an error plus its action and presented at render, so a language
  // change retranslates an open banner and the error's code is never flattened to text early.
  // It belongs to the provider it happened on and is not shown under another one.
  const [failure, setError] = useState<{
    error: unknown;
    action: ProviderAccountAction;
    harness: HarnessId | undefined;
  } | null>(null);
  const error = failure && failure.harness === harness ? failure : null;
  const [confirmRemove, setConfirmRemove] = useState<ProviderAccount | null>(null);
  // The overflow menu and the colour popover share the row's menu button as their anchor.
  const [menu, setMenu] = useState<{
    account: ProviderAccount;
    anchor: HTMLElement;
  } | null>(null);
  const [colorFor, setColorFor] = useState<{
    account: ProviderAccount;
    anchor: HTMLElement;
  } | null>(null);
  const busy = useRef(false);
  const registrationAbort = useRef<AbortController | null>(null);
  const editorOpen = useRef(false);
  const addTrigger = useRef<HTMLButtonElement | null>(null);
  // The parent hears about busy where it changes: an operation starts or ends, or the editor opens or closes.
  const setEditor = (next: SettingsAccountEditor | null) => {
    editorOpen.current = next !== null;
    setEditorState(next);
    onBusyChange?.(busy.current || editorOpen.current);
    if (!next && addTrigger.current) {
      const trigger = addTrigger.current;
      addTrigger.current = null;
      queueMicrotask(() => {
        if (trigger.isConnected) trigger.focus();
      });
    }
  };
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Aborts any in-flight CLI registration request and clears busy state on unmount.
  useEffect(
    () => () => {
      registrationAbort.current?.abort();
      onBusyChange?.(false);
    },
    [onBusyChange],
  );

  const cancelEditor = () => {
    if (registrationAbort.current) {
      registrationAbort.current.abort();
      return;
    }
    if (!busy.current) {
      setError(null);
      setEditor(null);
    }
  };

  const supportedHarness = !harness || SETTINGS_HARNESSES.includes(harness);

  const begin = (key: string) => {
    if (busy.current) return false;
    busy.current = true;
    setWorking(key);
    onBusyChange?.(true);
    setError(null);
    onStandaloneSignIn?.(null);
    return true;
  };
  const finish = () => {
    busy.current = false;
    setWorking(null);
    onBusyChange?.(editorOpen.current);
  };

  const startAdd = (provider: ProviderAccountProvider, trigger: HTMLButtonElement) => {
    if (busy.current) return;
    addTrigger.current = trigger;
    setError(null);
    setEditor({
      provider,
      accountId: newProviderAccount(provider, "").id,
      label: "",
      kind: "personal",
      adding: true,
    });
  };

  // Folders named by a generated id or the generic default title make poor account names.
  const startAddExisting = (profile: TerminalProfile, trigger: HTMLButtonElement | null) => {
    if (busy.current) return;
    addTrigger.current = trigger;
    setError(null);
    const generic =
      profile.label === "Terminal account" || /^account-[0-9a-f-]{36}$/i.test(profile.label);
    setEditor({
      provider: profile.provider,
      accountId: profile.id,
      label: generic ? "" : profile.label,
      kind: "personal",
      adding: true,
      existing: { ...profile, identity: profile.identity ?? null },
    });
  };

  const startRename = (account: ProviderAccount) => {
    if (busy.current) return;
    setError(null);
    setEditor({
      provider: account.provider,
      accountId: account.id,
      label: account.label,
      color: account.color,
      kind: account.kind ?? "personal",
    });
  };

  const submitEditor = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    // Shared CLI sign-ins save from their own card; this list owns profiles only.
    if (!editor?.kind || !editor.label.trim() || !supportsProviderAccounts(editor.provider)) return;
    const provider = editor.provider;
    const key = editor.adding ? `add:${provider}` : `rename:${provider}:${editor.accountId}`;
    if (!begin(key)) return;
    try {
      if (editor.existing) {
        const inspected = await inspectTerminalProfile(provider, editor.existing.path);
        if (inspected.id !== editor.existing.id)
          throw new ProviderAccountError("accountMissing", "Account no longer exists");
        const { account, alreadyAdded } = await saveConnectedTerminalProfile(inspected, {
          label: editor.label.trim(),
          kind: editor.kind,
          color: editor.color,
        });
        if (alreadyAdded)
          throw new ProviderAccountError("duplicate", "This account is already added.", {
            label: account.label,
          });
      } else if (!editor.adding) {
        if (!editProviderAccount(provider, editor.accountId, editor))
          throw new ProviderAccountError("accountMissing", "Account no longer exists");
      } else {
        const controller = new AbortController();
        registrationAbort.current = controller;
        await registerProviderAccount(
          {
            id: editor.accountId,
            provider,
            label: editor.label,
            kind: editor.kind,
            color: editor.color,
          },
          controller.signal,
        );
      }
      setEditor(null);
    } catch (caught) {
      if (caught instanceof Error && caught.name === "AbortError") {
        setEditor(null);
      } else {
        setError({ error: caught, action: "save", harness });
      }
    } finally {
      registrationAbort.current = null;
      finish();
    }
  };

  const signInAccount = async (account: ProviderAccount) => {
    if (!begin(`signin:${account.provider}:${account.id}`)) return;
    try {
      await (account.id === DEFAULT_PROVIDER_ACCOUNT_ID
        ? loginHarness(account.provider)
        : loginHarness(account.provider, account.id, undefined, { createProfile: true }));
      try {
        if (!isTerminalProviderAccount(account.id)) await assertUniqueProviderAccount(account);
      } catch (caught) {
        // A re-login can change the identity of an existing profile as well.
        await signOutProviderAccountCredentials(account.provider, account.id);
        clearCachedRateLimits(account.provider, account.id);
        throw caught;
      }
      setVersion((value) => value + 1);
      clearCachedRateLimits(account.provider, account.id);
      if (account.provider === "grok") void refreshStandaloneCatalog("grok");
      const limits = await loadRateLimits(account.provider, account.id, true);
      if (providerAccountSignedOut(limits)) {
        throw new ProviderAccountError(
          "signInUnverified",
          limits.error || `${HARNESS_TITLE[account.provider]} sign-in could not be verified`,
          { harness: account.provider, detail: safeProviderAccountDetail(limits.error) },
        );
      }
    } catch (caught) {
      setError({ error: caught, action: "signIn", harness });
    } finally {
      setVersion((value) => value + 1);
      refreshProviderAccountChoices();
      finish();
    }
  };

  const removeAccountMessage = (account: ProviderAccount) =>
    account.id.startsWith("terminal-")
      ? t(
          "Disconnect “{p0}”? Running turns for this account will stop. Its terminal sign-in, settings and conversation history stay intact.",
          { p0: account.label },
        )
      : account.id === DEFAULT_PROVIDER_ACCOUNT_ID
        ? t(
            "Remove “{p0}”? This signs out of the shared {p1} CLI profile and stops its running turns. CLI settings and conversation history stay on disk.",
            { p0: account.label, p1: HARNESS_TITLE[account.provider] },
          )
        : t(
            "Remove “{p0}”? Its stored credentials will be deleted and any running turns for this account will stop. Existing conversations stay in history, but cannot continue until you switch accounts.",
            { p0: account.label },
          );

  const removeAccount = async (account: ProviderAccount) => {
    const key = `remove:${account.provider}:${account.id}`;
    if (!begin(key)) return;
    try {
      await removeProviderAccountCredentials(account.provider, account.id);
      clearCachedRateLimits(account.provider, account.id);
      setVersion((value) => value + 1);
      removeProviderAccount(account.provider, account.id);
      void cleanupRemovedProviderAccount(account.provider, account.id).catch((caught) =>
        console.warn("Cleaning up removed provider account settings failed", caught),
      );
      if (editor?.provider === account.provider && editor.accountId === account.id) {
        setEditor(null);
      }
    } catch (caught) {
      setError({ error: caught, action: "remove", harness });
    } finally {
      finish();
    }
  };

  const makeDefault = (account: ProviderAccount) => {
    if (!begin(`default:${account.provider}:${account.id}`)) return;
    try {
      setDefaultProviderAccount(account.provider, account.id);
    } catch (caught) {
      setError({ error: caught, action: "makeDefault", harness });
    } finally {
      finish();
    }
  };

  const signInStandaloneProvider = async (provider: "cursor") => {
    if (!begin(`signin:${provider}`)) return;
    try {
      await loginHarness(provider);
      onStandaloneSignIn?.(provider);
      await refreshStandaloneCatalog(provider);
    } catch (caught) {
      setError({ error: caught, action: "signIn", harness });
    } finally {
      finish();
    }
  };

  const identities = useProviderAccountIdentities(
    harness
      ? supportsProviderAccounts(harness)
        ? providerAccounts(harness)
        : []
      : PROVIDER_ACCOUNT_PROVIDERS.flatMap(providerAccounts),
    version,
  );
  const usage = useProviderAccountUsage(version, {
    provider: harness && supportsProviderAccounts(harness) ? harness : undefined,
    enabled: !harness || supportsProviderAccounts(harness),
  });
  const standaloneHarness = harness === "cursor" ? harness : null;
  const sharedCliHarness = harness && isSharedCliAccountProvider(harness) ? harness : null;
  const accountProvider = harness
    ? supportsProviderAccounts(harness)
      ? harness
      : null
    : PROVIDER_ACCOUNT_PROVIDERS[0];

  const accountMenuItems: DropdownMenuItem[] = [
    { kind: "item", id: "rename", label: t("Edit account") },
    { kind: "item", id: "color", label: t("Color…") },
    { kind: "sep" },
    { kind: "item", id: "remove", label: t("Remove account…"), danger: true },
  ];

  return (
    <div hidden={!supportedHarness}>
      {/* First child: a hidden sibling before it would still add the stack gap. */}
      {sharedCliHarness ? (
        <SharedCliAccountCard
          key={sharedCliHarness}
          provider={sharedCliHarness}
          visible={visible}
        />
      ) : null}
      <div hidden={Boolean(sharedCliHarness)}>
        <Group
          id="provider-accounts"
          layout="full"
          title={harness === "cursor" ? t("Sign in") : t("Accounts")}
          action={
            <div
              className="provider-accounts-actions"
              aria-busy={Boolean(working) || usage.refreshing}
            >
              {cliControls}
              {accountProvider ? (
                <>
                  <Button
                    size="sm"
                    disabled={Boolean(working)}
                    disabledReason={t("Wait for the current operation to finish")}
                    onClick={(event) => startAdd(accountProvider, event.currentTarget)}
                  >
                    <Plus className="icon-sm" strokeWidth={1.5} aria-hidden />
                    {t("Add account")}
                  </Button>
                  {/* The refresh icon wraps with its neighbour, never alone onto its own line. */}
                  <span className="flex items-center gap-2">
                    {accountProvider !== "antigravity" && (
                      <TerminalProfileDiscovery
                        key={accountProvider}
                        provider={accountProvider}
                        disabled={Boolean(working)}
                        onAdd={startAddExisting}
                      />
                    )}
                    {/* Only a usage read spins it; a sign-in or removal shows its own progress. */}
                    <AccountUsageRefresh
                      disabled={Boolean(working)}
                      usage={{
                        ...usage,
                        refresh: () => {
                          setVersion((value) => value + 1);
                          usage.refresh();
                        },
                      }}
                    />
                  </span>
                </>
              ) : null}
            </div>
          }
          feedback={
            error && !editor ? (
              <SettingsFeedback state="error">
                {providerAccountErrorText(error.error, error.action)}
              </SettingsFeedback>
            ) : undefined
          }
        >
          {PROVIDER_ACCOUNT_PROVIDERS.map((provider) => {
            const accounts = providerAccounts(provider);
            const duplicates = duplicateAccountSignIns(accounts, identities);
            const usageErrors = new Map<string, number>();
            const usageWarning = (message: string, affected?: string) => {
              const unavailable = t("Usage unavailable");
              const summary = affected
                ? t("{p0}: {p1}", { p0: affected, p1: unavailable })
                : unavailable;
              const detail = safeProviderAccountDetail(message);
              return (
                <SettingsFeedback
                  key={message}
                  state="warning"
                  extra={detail ? <ErrorDetails title={summary} detail={detail} /> : undefined}
                >
                  {summary}
                </SettingsFeedback>
              );
            };
            const rows = accounts.map((account) => {
              const limits = usage.usage[accountUsageKey(account)];
              const signedOut = Boolean(limits && canSignIn(limits));
              const status = accountStatus(limits, usage.now);
              const usageError =
                !signedOut &&
                !usageRenewalPending(limits) &&
                status.tone === "unknown" &&
                !status.detail &&
                limits?.error
                  ? status.label
                  : undefined;
              if (usageError) usageErrors.set(usageError, (usageErrors.get(usageError) ?? 0) + 1);
              return { account, limits, signedOut, status, usageError };
            });
            return (
              <div
                key={provider}
                data-settings-part="account-list"
                hidden={Boolean(harness && provider !== harness)}
                {...surfaceAttributes(
                  { layout: "settings-account-list" },
                  "provider-accounts-body",
                )}
              >
                {rows.map(({ account, limits, signedOut, status, usageError }) => {
                  const autoDefaultLabel =
                    account.id === DEFAULT_PROVIDER_ACCOUNT_ID &&
                    account.label === "Default account";
                  const displayLabel = autoDefaultLabel ? t("Default account") : account.label;
                  const removing = working === `remove:${provider}:${account.id}`;
                  const signingIn = working === `signin:${provider}:${account.id}`;
                  const identity = identities[identityKey(account)];
                  const duplicateOf = duplicates[identityKey(account)];
                  const exhausted = !signedOut && status.tone === "exhausted";
                  const menuOpen =
                    menu?.account.id === account.id && menu.account.provider === provider;
                  return (
                    <ActionHost
                      key={account.id}
                      variant="settings"
                      className="provider-account-row"
                      data-settings-part="account"
                    >
                      <AccountColorDot account={account} className="size-2.5" />
                      <div className="provider-account-main">
                        <div className="provider-account-identity">
                          <Text
                            as="span"
                            size="secondary"
                            tone="primary"
                            weight="medium"
                            leading="inherit"
                            truncate
                            className="provider-account-name"
                          >
                            {displayLabel}
                          </Text>
                        </div>
                        <Text
                          as="div"
                          size="caption"
                          tone="inherit"
                          leading="inherit"
                          className="provider-account-meta"
                        >
                          <ProviderAccountSubtitle
                            identity={identity}
                            fallback={
                              isTerminalProviderAccount(account.id)
                                ? t("Provider CLI profile")
                                : account.id === DEFAULT_PROVIDER_ACCOUNT_ID
                                  ? t("Shared CLI profile")
                                  : t("Isolated profile")
                            }
                            tone="secondary"
                            truncate
                          />
                          <AccountKindTag
                            tag={
                              account.kind === "work"
                                ? t("Work")
                                : account.kind === "shared"
                                  ? t("Shared")
                                  : t("Personal")
                            }
                            kind={account.kind ?? "personal"}
                          />
                        </Text>
                        {usageError && usageErrors.get(usageError) === 1
                          ? usageWarning(usageError)
                          : null}
                        {exhausted ? (
                          <Text
                            as="p"
                            size="caption"
                            tone="secondary"
                            leading="normal"
                            className="provider-account-note"
                            role="note"
                          >
                            {exhaustedExplanation(limits, usage.now)}
                          </Text>
                        ) : null}
                        {duplicateOf ? (
                          <Text
                            leading="normal"
                            as="p"
                            size="caption"
                            tone="warning"
                            className="provider-account-note"
                            role="note"
                          >
                            {t(
                              "Same sign-in as {p0}. Remove this account if you do not need it separately.",
                              {
                                p0: duplicateOf.label,
                              },
                            )}
                          </Text>
                        ) : null}
                      </div>
                      <div className="provider-account-status">
                        {signedOut || usageRenewalPending(limits) || usageError ? null : (
                          <AccountStatusLabel status={status} size="caption" />
                        )}
                      </div>
                      <div className="provider-account-actions">
                        {signingIn ||
                        (!limits && !usage.refreshing) ||
                        (limits && canSignIn(limits)) ? (
                          <Button
                            size="sm"
                            variant="secondary"
                            loading={signingIn}
                            loadingLabel={t("Signing in…")}
                            disabled={Boolean(working)}
                            disabledReason={t("Wait for the current operation to finish")}
                            aria-label={t("Sign in to {p0}", {
                              p0: account.label,
                            })}
                            onClick={() => void signInAccount(account)}
                          >
                            {t("Sign in")}
                          </Button>
                        ) : null}
                        <Button
                          size="sm"
                          variant="ghost"
                          iconOnly
                          label={
                            account.isDefault
                              ? t("Default account")
                              : `${t("Make default")}: ${displayLabel}`
                          }
                          tooltip={account.isDefault ? undefined : t("Make default")}
                          selected={account.isDefault}
                          aria-disabled={account.isDefault || undefined}
                          disabled={Boolean(working)}
                          disabledReason={
                            !account.isDefault && working
                              ? t("Wait for the current operation to finish")
                              : undefined
                          }
                          tabIndex={account.isDefault ? -1 : undefined}
                          onClick={() => {
                            if (!account.isDefault) makeDefault(account);
                          }}
                        >
                          <Star
                            className="icon-sm"
                            tone={account.isDefault ? "warning" : undefined}
                            fill={account.isDefault ? "currentColor" : "none"}
                            aria-hidden
                          />
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          iconOnly
                          label={t("Actions for {p0}", { p0: account.label })}
                          aria-haspopup="menu"
                          aria-expanded={menuOpen}
                          loading={removing}
                          disabled={Boolean(working)}
                          disabledReason={t("Wait for the current operation to finish")}
                          onClick={(event) => {
                            const anchor = event.currentTarget;
                            setMenu((current) =>
                              current?.account.id === account.id &&
                              current.account.provider === provider
                                ? null
                                : { account, anchor },
                            );
                          }}
                        >
                          <MoreHorizontal className="icon-md" strokeWidth={1.5} aria-hidden />
                        </Button>
                      </div>
                    </ActionHost>
                  );
                })}
                {[...usageErrors]
                  .filter(([, count]) => count > 1)
                  .map(([message, count]) =>
                    usageWarning(
                      message,
                      count === rows.length
                        ? undefined
                        : rows
                            .filter((row) => row.usageError === message)
                            .map(({ account }) =>
                              account.label === "Default account"
                                ? t("Default account")
                                : account.label,
                            )
                            .join(", "),
                    ),
                  )}
                {accounts.length === 0 ? (
                  <EmptyState
                    size="inline"
                    kind="empty"
                    className="provider-account-empty"
                    data-settings-part="account-empty"
                    description={t("No accounts. Add an account to sign in.")}
                  />
                ) : null}
              </div>
            );
          })}
          {standaloneHarness ? (
            <Row label={t("Use the Cursor CLI sign-in on this machine.")}>
              {cliMissing ? (
                <Text size="caption" tone="secondary">
                  {t("Install the CLI first, then sign in.")}
                </Text>
              ) : (
                <>
                  <Button
                    variant="secondary"
                    disabled={Boolean(working)}
                    disabledReason={t("Wait for the current operation to finish")}
                    loading={working === `signin:${standaloneHarness}`}
                    loadingLabel={t("Signing in…")}
                    aria-label={t("Sign in to {p0}", {
                      p0: HARNESS_TITLE[standaloneHarness],
                    })}
                    onClick={() => void signInStandaloneProvider(standaloneHarness)}
                  >
                    {t("Sign in")}
                  </Button>
                </>
              )}
            </Row>
          ) : null}
        </Group>
      </div>
      <div hidden={harness !== "antigravity"}>
        <AntigravityAccountSettings embedded />
      </div>
      {visible && editor && supportsProviderAccounts(editor.provider) ? (
        <ProviderAccountDialog
          editor={editor}
          identity={
            editor.existing
              ? editor.existing.identity
              : editor.adding
                ? null
                : identities[
                    identityKey({
                      provider: editor.provider,
                      id: editor.accountId,
                      label: editor.label,
                    })
                  ]
          }
          existingLabels={providerAccounts(editor.provider)
            .filter((account) => account.id !== editor.accountId)
            .map((account) => account.label)}
          working={Boolean(working)}
          submitError={error ? providerAccountErrorText(error.error, error.action) : undefined}
          onLabel={(label) =>
            setEditorState((current) => (current ? { ...current, label } : current))
          }
          onMetadata={(metadata) =>
            setEditorState((current) => (current ? { ...current, ...metadata } : current))
          }
          onCancel={cancelEditor}
          onSubmit={submitEditor}
        />
      ) : null}
      {menu ? (
        <DropdownMenu
          anchor={menu.anchor}
          label={t("Actions for {p0}", { p0: menu.account.label })}
          items={accountMenuItems}
          onClose={() => setMenu(null)}
          onPick={(id) => {
            const { account, anchor } = menu;
            setMenu(null);
            if (id === "rename") startRename(account);
            else if (id === "color") setColorFor({ account, anchor });
            else if (id === "remove") setConfirmRemove(account);
          }}
        />
      ) : null}
      {colorFor ? (
        <AccountColorPopover
          account={colorFor.account}
          anchor={colorFor.anchor}
          onDismiss={() => setColorFor(null)}
        />
      ) : null}
      {confirmRemove ? (
        <ConfirmDialog
          request={{
            title: t("Remove {p0} account", { p0: HARNESS_TITLE[confirmRemove.provider] }),
            message: removeAccountMessage(confirmRemove),
            confirmLabel: t("Remove account"),
          }}
          onSettle={(confirmed) => {
            const account = confirmRemove;
            setConfirmRemove(null);
            if (confirmed) void removeAccount(account);
          }}
        />
      ) : null}
    </div>
  );
}

/** Availability and model catalog after a CLI sign-in; failures only delay the refresh. */
async function refreshStandaloneCatalog(provider: HarnessId): Promise<void> {
  try {
    await probeHarnessAvailability({ force: true });
    await refreshHarnessCatalogs([provider], { force: true });
  } catch {
    // Post-login catalog refresh is best-effort; failures only delay the refresh.
  }
}

/** Sign-in can fix this account; a missing CLI needs an install first. */
export function canSignIn(limits: ProviderRateLimits): boolean {
  return providerAccountSignedOut(limits);
}
