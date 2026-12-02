import { useState } from "react";
import { classifyRemoteError } from "../../../connections/public/remoteFailure";
import { t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { useConfirm } from "../../../../shared/ui/ConfirmDialog";
import { InlineError, InlineMessage } from "../../../../shared/ui/InlineError";
import { PrivateEmail } from "../../../../shared/ui/PrivateEmail";
import { Surface } from "../../../../shared/ui/Surface";
import { Text } from "../../../../shared/ui/Text";
import { useSocialPending } from "../../hooks/useSocialPending";
import type { EmailAccount } from "../../model/outreach";
import type { SocialClient } from "../../model/socialClient";
import { accountBlockedReason } from "./blockedReason";
import { EmailAccountDialog } from "./EmailAccountDialog";

const ACCOUNT_IN_USE =
  "This email account is used by an outreach sequence. Edit the sequence before removing the account.";
const RESTRICTED_RESEND_KEY =
  "This Resend key can only send email. The connection check could not verify it.";

type EmailAccountCardProps = {
  account: EmailAccount;
  client: SocialClient;
  disabled: boolean;
  onSaved(account: EmailAccount): void;
  onRemoved(accountId: string): void;
};

/** Sender identity and explicit owner operations. A check result belongs to this sender. */
export function EmailAccountCard({
  account,
  client,
  disabled,
  onSaved,
  onRemoved,
}: EmailAccountCardProps) {
  const [editing, setEditing] = useState(false);
  const [check, setCheck] = useState<"verified" | "failed" | "restricted">();
  const pending = useSocialPending();
  const testing = pending.is("test");
  const { confirm, dialog } = useConfirm();
  const blockedReason = accountBlockedReason(disabled);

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
                  "A sequence still uses this sender. Change the sender in that sequence before removing it.",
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

  return (
    <Surface as="li" variant="canvas" frame="pane" padding="md">
      <div className="flex min-w-0 flex-col gap-2">
        <div className="min-w-0">
          <Text as="div" size="body" weight="medium" wrap="anywhere">
            {account.name}
          </Text>
          <Text as="div" size="caption" tone="secondary">
            <PrivateEmail email={account.from} wrap />
          </Text>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="secondary"
            size="sm"
            disabled={disabled || testing}
            disabledReason={blockedReason}
            onClick={() => setEditing(true)}
          >
            {t("Edit email account")}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={disabled}
            disabledReason={blockedReason}
            loading={testing}
            onClick={test}
          >
            {t("Test connection")}
          </Button>
          <Button
            variant="ghost"
            tone="danger"
            size="sm"
            disabled={disabled || testing}
            disabledReason={blockedReason}
            onClick={remove}
          >
            {t("Remove account")}
          </Button>
        </div>
        {check === "verified" ? (
          <InlineMessage tone="success">{t("Sender connection verified.")}</InlineMessage>
        ) : check === "restricted" ? (
          <InlineMessage tone="warning">
            {t("This Resend key can only send email. The connection check could not verify it.")}
          </InlineMessage>
        ) : check === "failed" ? (
          <InlineError>
            {t("Connection test failed. Check your credentials and retry.")}
          </InlineError>
        ) : null}
      </div>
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
    </Surface>
  );
}
