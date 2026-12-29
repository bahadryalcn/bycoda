import { useState } from "react";
import { t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { useConfirm } from "../../../../shared/ui/ConfirmDialog";
import { InlineError, InlineMessage } from "../../../../shared/ui/InlineError";
import { LoadingText } from "../../../../shared/ui/LoadingText";
import { PrivateEmail } from "../../../../shared/ui/PrivateEmail";
import { Text } from "../../../../shared/ui/Text";
import { classifyRemoteError } from "../../../connections/public/remoteFailure";
import { useSocialPending } from "../../hooks/useSocialPending";
import type { EmailAccount } from "../../model/outreach";
import type { SocialClient } from "../../model/socialClient";
import { PlatformMark } from "../common/PlatformIcon";
import { accountBlockedReason } from "./blockedReason";
import { EmailAccountDialog } from "./EmailAccountDialog";
import { MoreActions } from "./MoreActions";

const ACCOUNT_IN_USE =
  "This email account is used by an outreach sequence. Edit the sequence before removing the account.";
const RESTRICTED_RESEND_KEY =
  "This Resend key can only send email. The connection check could not verify it.";

type EmailAccountRowProps = {
  account: EmailAccount;
  client: SocialClient;
  disabled: boolean;
  onSaved(account: EmailAccount): void;
  onRemoved(accountId: string): void;
};

/** One email sender in the account list. The row edits it; testing and removing sit in its menu. */
export function EmailAccountRow({
  account,
  client,
  disabled,
  onSaved,
  onRemoved,
}: EmailAccountRowProps) {
  const [editing, setEditing] = useState(false);
  const [check, setCheck] = useState<"verified" | "failed" | "restricted">();
  const pending = useSocialPending();
  const testing = pending.is("test");
  const { confirm, dialog } = useConfirm();

  const test = () =>
    void pending
      .run("test", async () => {
        setCheck(undefined);
        const result = await client.email.accounts.test(account.id);
        setCheck(result.ok ? "verified" : "failed");
      })
      .catch((error: unknown) =>
        setCheck(
          classifyRemoteError(error).message === RESTRICTED_RESEND_KEY ? "restricted" : "failed",
        ),
      );

  const remove = () =>
    void confirm({
      title: t("Remove {p0}", { p0: account.name }),
      message: t("This removes the sender and its stored credentials from this computer."),
      details: <PrivateEmail email={account.from} wrap />,
      confirmLabel: t("Remove account"),
      onConfirm: async () => {
        try {
          const result = await client.email.accounts.remove(account.id);
          if (typeof result.removed !== "boolean") throw new Error();
        } catch (error) {
          throw new Error(
            classifyRemoteError(error).message === ACCOUNT_IN_USE
              ? t(
                  "A message series still uses this sender. Change the sender in that series before removing it.",
                )
              : t("Could not remove this account."),
          );
        }
      },
    })
      .then((accepted) => {
        if (accepted) onRemoved(account.id);
      })
      .catch(() => undefined);

  const locked = disabled || testing;
  return (
    <li className="social-account-item">
      <div className="social-account-line">
        <Button
          variant="item"
          padding={{ inline: "md", block: "sm" }}
          className="social-account-row"
          disabled={locked}
          disabledReason={accountBlockedReason(disabled)}
          onClick={() => setEditing(true)}
        >
          <PlatformMark platform="email" size="md" />
          <span className="social-account-row-text">
            <Text as="span" size="body" weight="medium" truncate>
              {account.name}
            </Text>
            <Text as="span" size="caption" tone="muted" truncate>
              {t("Email")}
            </Text>
          </span>
        </Button>
        {/* A masked address has its own reveal button, so it cannot sit inside the row's button. */}
        <Text as="span" size="caption" tone="muted" className="social-account-address">
          <PrivateEmail email={account.from} />
        </Text>
        <MoreActions
          label={t("Actions for {p0}", { p0: account.name })}
          items={[
            { kind: "item", id: "edit", label: t("Edit"), disabled: locked },
            { kind: "item", id: "test", label: t("Test connection"), disabled: locked },
            { kind: "sep" },
            {
              kind: "item",
              id: "remove",
              label: t("Remove account"),
              danger: true,
              disabled: locked,
            },
          ]}
          onPick={(id) => {
            if (id === "edit") setEditing(true);
            else if (id === "test") test();
            else remove();
          }}
        />
      </div>
      {testing || check ? (
        <div className="social-account-note">
          {testing ? (
            <LoadingText delay={false}>{t("Testing the connection…")}</LoadingText>
          ) : check === "verified" ? (
            <InlineMessage tone="success">{t("Sender connection verified.")}</InlineMessage>
          ) : check === "restricted" ? (
            <InlineMessage tone="warning">
              {t("This Resend key can only send email. The connection check could not verify it.")}
            </InlineMessage>
          ) : (
            <InlineError>
              {t("Connection test failed. Check your credentials and retry.")}
            </InlineError>
          )}
        </div>
      ) : null}
      {editing ? (
        <EmailAccountDialog
          client={client}
          account={account}
          onClose={() => setEditing(false)}
          onSaved={(saved) => {
            setEditing(false);
            setCheck(undefined);
            onSaved(saved);
          }}
        />
      ) : null}
      {dialog}
    </li>
  );
}
