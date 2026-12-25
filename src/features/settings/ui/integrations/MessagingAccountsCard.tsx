import { ErrorDetails } from "../../../../shared/ui/ErrorDetails";
import { presentRemoteError } from "../../../connections/public/remoteFailure";
import { ActionHost } from "../../../../shared/ui/ActionHost";
import { surfaceAttributes } from "../../../../shared/ui/Surface";
import { useRef, useState, type ComponentType, type ReactNode } from "react";
import { t, useLocale } from "../../../../shared/i18n";
import { Badge } from "../../../../shared/ui/Badge";
import { Button } from "../../../../shared/ui/Button";
import { LoadingText } from "../../../../shared/ui/LoadingText";
import { ScrollArea } from "../../../../shared/ui/ScrollArea";
import { Text } from "../../../../shared/ui/Text";
import { Plus, TriangleAlert } from "../../../../shared/ui/icons";
import { InboxAccountActions, InboxConnectionError } from "../InboxConnectionStatus";
import { Row, SettingsFeedback } from "../../../../shared/ui/settings";
import type { SaveInputResult } from "./emailPresets";
import {
  removeMessagingAccount,
  saveMessagingAccount,
  type MessagingAccount,
  type MessagingProvider,
} from "../../../messaging";
import { useMessagingAccounts } from "./useMessagingAccounts";

export type AccountFormProps = {
  /** The account being edited; null adds a new one. */
  account: MessagingAccount | null;
  onSaved: (account: MessagingAccount) => void;
  onSavingChange?: (saving: boolean) => void;
  /** Absent while the form is the only way to add the first account. */
  onCancel?: () => void;
};

/** Saved accounts of one provider plus the add/edit form. Drafts live in the mounted form. */
export function MessagingAccountsCard({
  provider,
  addLabel,
  describe,
  Form,
}: {
  provider: MessagingProvider;
  addLabel: string;
  describe: (account: MessagingAccount) => string;
  Form: ComponentType<AccountFormProps>;
}) {
  useLocale();
  const { accounts, loading, error, reload } = useMessagingAccounts(provider);
  const [editing, setEditing] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<string[]>([]);
  const [saving, setSaving] = useState<string[]>([]);
  const empty = accounts !== null && accounts.length === 0;
  const target = accounts === null ? null : (editing ?? (empty ? "new" : null));
  const editAccount = accounts?.find((account) => account.id === target) ?? null;
  const formOpen = target === "new" || editAccount !== null;
  const open = (id: string) => {
    if (saving.length || removing) return;
    setDrafts((current) => (current.includes(id) ? current : [...current, id]));
    setEditing(id);
  };
  const close = (id: string) => {
    setDrafts((current) => current.filter((value) => value !== id));
    setEditing((current) => (current === id ? null : current));
  };

  const remove = async (account: MessagingAccount) => {
    if (removing || saving.length) return;
    setRemoving(account.id);
    setRemoveError(null);
    try {
      await removeMessagingAccount(account.id);
      setEditing((current) => (current === account.id ? null : current));
    } catch (err: unknown) {
      setRemoveError(presentRemoteError(err, { explicit: true }));
    } finally {
      setRemoving(null);
    }
  };

  return (
    <>
      {loading || error || !empty ? (
        <Row
          stacked
          label={t("Accounts")}
          info={t("Credentials are stored on this computer. Disconnect removes them.")}
          feedback={
            error ? (
              <SettingsFeedback
                state="error"
                extra={<ErrorDetails detail={error} />}
                action={{
                  label: t("Retry"),
                  pending: loading,
                  onClick: () => {
                    reload().catch(() => undefined);
                  },
                }}
              >
                {t("Could not load messaging accounts.")}
              </SettingsFeedback>
            ) : undefined
          }
        >
          {accounts === null ? (
            loading ? (
              <LoadingText />
            ) : null
          ) : !empty ? (
            <div
              {...surfaceAttributes(
                { variant: "card", frame: "none", radius: "none" },
                "settings-collection",
              )}
            >
              <ScrollArea
                gutter="stable"
                {...surfaceAttributes({ separator: "block" }, "settings-collection-list")}
                role="list"
              >
                {accounts.map((account) => (
                  <ActionHost
                    key={account.id}
                    role="listitem"
                    {...surfaceAttributes(
                      { radius: "none", separator: "block" },
                      "settings-collection-row",
                    )}
                  >
                    <div className="settings-collection-main">
                      <Text
                        as="p"
                        size="secondary"
                        tone="primary"
                        weight="medium"
                        leading="normal"
                        wrap="anywhere"
                        className="settings-collection-title"
                      >
                        {account.label || account.identity}
                      </Text>
                      <Text
                        as="p"
                        size="caption"
                        tone="muted"
                        leading="normal"
                        className="settings-collection-meta"
                      >
                        {describe(account)}
                      </Text>
                    </div>
                    <div className="settings-collection-actions">
                      {!account.connected ? (
                        <Badge
                          size="sm"
                          appearance="subtle"
                          tone="warning"
                          icon={<TriangleAlert aria-hidden className="icon-sm" />}
                        >
                          {t("Credentials missing")}
                        </Badge>
                      ) : null}
                      <Button
                        size="sm"
                        disabled={saving.length > 0 || removing !== null || target === account.id}
                        disabledReason={
                          target === account.id
                            ? undefined
                            : t("Wait for the current operation to finish")
                        }
                        onClick={() => open(account.id)}
                      >
                        {t("Edit")}
                      </Button>
                      <InboxAccountActions
                        account={account.label || account.identity}
                        disabled={saving.length > 0 || removing !== null}
                        loading={removing === account.id}
                        onDisconnect={() => {
                          remove(account).catch(() => undefined);
                        }}
                      />
                    </div>
                  </ActionHost>
                ))}
              </ScrollArea>
            </div>
          ) : null}
          {accounts !== null && !empty && target !== "new" ? (
            <div className="integration-actions">
              <Button
                size="sm"
                variant="secondary"
                disabled={saving.length > 0 || removing !== null}
                disabledReason={t("Wait for the current operation to finish")}
                startIcon={<Plus className="icon-sm" />}
                onClick={() => open("new")}
              >
                {addLabel}
              </Button>
            </div>
          ) : null}
        </Row>
      ) : null}
      <InboxConnectionError error={removeError} />
      {[...new Set([...drafts, ...(formOpen && target ? [target] : [])])].map((id) => {
        const account = accounts?.find((item) => item.id === id) ?? null;
        if (id !== "new" && !account) return null;
        return (
          <div key={id} hidden={target !== id}>
            <Form
              account={account}
              onSavingChange={(pending) =>
                setSaving((current) =>
                  pending
                    ? [...new Set([...current, id])]
                    : current.filter((owner) => owner !== id),
                )
              }
              onSaved={() => close(id)}
              onCancel={empty ? undefined : () => close(id)}
            />
          </div>
        );
      })}
    </>
  );
}

/** One in-flight save per form; a rejected draft stays for correction. */
export function useAccountSave(
  onSaved: (account: MessagingAccount) => void,
  onSavingChange?: (saving: boolean) => void,
) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef(false);
  const save = async (result: SaveInputResult) => {
    if (pending.current) return;
    if (!result.ok) {
      setError(result.error);
      return;
    }
    pending.current = true;
    setSaving(true);
    onSavingChange?.(true);
    setError(null);
    try {
      onSaved(await saveMessagingAccount(result.input));
    } catch (err: unknown) {
      setError(presentRemoteError(err, { explicit: true }));
    } finally {
      pending.current = false;
      setSaving(false);
      onSavingChange?.(false);
    }
  };
  const clearError = () => setError(null);
  return { saving, error, save, clearError };
}

/** Save/cancel actions and the inline error shared by every account form. */
export function AccountFormActions({
  saving,
  error,
  disabled = false,
  disabledReason,
  primary = true,
  onSave,
  onCancel,
  children,
}: {
  saving: boolean;
  error: string | null;
  disabled?: boolean;
  disabledReason?: string;
  /** False while a sign-in button above is the form's primary action. */
  primary?: boolean;
  onSave: () => void;
  onCancel?: () => void;
  /** Extra actions before Save, such as Microsoft sign-in. */
  children?: ReactNode;
}) {
  return (
    <Row stacked label={null}>
      <div className="integration-actions">
        {children}
        {onCancel ? (
          <Button size="sm" variant="ghost" disabled={saving} onClick={onCancel}>
            {t("Cancel")}
          </Button>
        ) : null}
        <Button
          size="sm"
          variant={primary ? "primary" : "secondary"}
          stableWidth
          reserveLabels={[t("Retry save and test")]}
          loading={saving}
          loadingLabel={t("Saving and testing…")}
          disabled={disabled}
          disabledReason={saving ? t("Wait for the current operation to finish") : disabledReason}
          onClick={onSave}
        >
          {error ? t("Retry save and test") : t("Save and test connection")}
        </Button>
      </div>
      <InboxConnectionError error={error} />
    </Row>
  );
}
