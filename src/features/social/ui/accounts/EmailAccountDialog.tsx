import { InlineError } from "../../../../shared/ui/InlineError";
import { useId, useState } from "react";
import { t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { Checkbox } from "../../../../shared/ui/Checkbox";
import { Disclosure } from "../../../../shared/ui/Disclosure";
import { FieldGroup } from "../../../../shared/ui/FieldGroup";

import { Modal, ModalActions } from "../../../../shared/ui/Modal";
import { PasswordField } from "../../../../shared/ui/PasswordField";
import { Select } from "../../../../shared/ui/Select";
import { Text } from "../../../../shared/ui/Text";
import { TextField } from "../../../../shared/ui/TextField";
import type { EmailAccount } from "../../model/outreach";
import type { SocialClient } from "../../model/socialClient";
import { useSocialPending } from "../../hooks/useSocialPending";
import { gateReason, type ActionGate } from "../common/DisabledReason";
import {
  EMAIL_KINDS,
  createEmailDraft,
  emailFormError,
  emailSaveInput,
  requiresEmailSecret,
  withPort,
  type EmailDraft,
  type EmailKind,
} from "./emailAccountForm";
import "./accounts.css";

export type EmailAccountDialogProps = {
  client: SocialClient;
  account?: EmailAccount;
  onClose(): void;
  onSaved(account: EmailAccount): void;
  /** Returns to the choice of platform. Omit when the dialog edits one sender. */
  onBack?(): void;
};

function kindText(kind: EmailKind): string {
  switch (kind) {
    case "smtp":
      return t("SMTP server");
    case "resend":
      return "Resend";
    case "postmark":
      return "Postmark";
  }
}

/**
 * Adds or edits a sending email account. The secret goes to the Host's vault and is never shown again; the
 * unsubscribe link is required because every outbound email carries it.
 */
export function EmailAccountDialog({
  client,
  account,
  onClose,
  onSaved,
  onBack,
}: EmailAccountDialogProps) {
  const formId = useId();
  const reasonId = useId();
  const [draft, setDraft] = useState(() => createEmailDraft(account));
  const [failed, setFailed] = useState(false);
  const pending = useSocialPending();
  const saving = pending.is("email");
  const update = (patch: Partial<EmailDraft>) => setDraft((current) => ({ ...current, ...patch }));
  const secretRequired = requiresEmailSecret(draft, account);
  const problem = emailFormError(draft, secretRequired);
  const gate: ActionGate = problem
    ? { disabled: true, disabledReason: problem }
    : { disabled: false };
  const secretLabel = draft.kind === "smtp" ? t("SMTP password") : t("API key");
  const secretHint = secretRequired
    ? t("Stored on this computer. It is not shown again.")
    : draft.kind === "smtp"
      ? t("Leave empty to keep the saved password")
      : t("Leave empty to keep the saved key.");

  const submit = () =>
    void pending
      .run("email", async () => {
        setFailed(false);
        const saved = await client.email.accounts.save(emailSaveInput(draft, account?.id));
        update({ secret: "" });
        onSaved(saved);
      })
      .catch(() => setFailed(true));

  return (
    <Modal
      // Opened from the platform step it is the same dialog's next step, so it does not fade in.
      motion={onBack ? "none" : undefined}
      title={account ? t("Edit email account") : t("Add email account")}
      onClose={() => {
        if (!saving) onClose();
      }}
      size="md"
      footer={
        <ModalActions
          reason={gateReason(gate)}
          reasonId={reasonId}
          start={
            onBack ? (
              <Button variant="ghost" disabled={saving} onClick={onBack}>
                {t("Back")}
              </Button>
            ) : undefined
          }
        >
          <Button variant="ghost" disabled={saving} onClick={onClose}>
            {t("Cancel")}
          </Button>
          <Button
            type="submit"
            form={formId}
            variant="primary"
            loading={saving}
            disabled={gate.disabled}
            aria-describedby={gate.disabled ? reasonId : undefined}
          >
            {t("Save email account")}
          </Button>
        </ModalActions>
      }
    >
      <form
        id={formId}
        className="social-field-row"
        onSubmit={(event) => {
          event.preventDefault();
          if (!gate.disabled && !saving) submit();
        }}
      >
        <FieldGroup variant="bare" disabled={saving}>
          <Select
            label={t("Email provider")}
            value={draft.kind}
            options={EMAIL_KINDS.map((kind) => ({
              value: kind,
              label: kindText(kind),
            }))}
            onValueChange={(value) => update({ kind: value as EmailKind, secret: "" })}
          />
          <TextField
            label={t("Name")}
            value={draft.name}
            maxLength={120}
            onChange={(event) => update({ name: event.currentTarget.value })}
          />
          <TextField
            label={t("Sender address")}
            type="email"
            value={draft.from}
            maxLength={254}
            onChange={(event) => update({ from: event.currentTarget.value })}
          />
          <TextField
            label={t("Unsubscribe link")}
            type="url"
            placeholder="https://"
            value={draft.unsubscribeUrl}
            description={t("Every email carries this link so people can opt out.")}
            onChange={(event) => update({ unsubscribeUrl: event.currentTarget.value })}
          />
          {draft.kind === "smtp" ? (
            <>
              <TextField
                label={t("SMTP server")}
                value={draft.host}
                maxLength={253}
                onChange={(event) => update({ host: event.currentTarget.value })}
              />
              <Disclosure
                summary={
                  <span className="social-detail-topic">
                    {t("Port and encryption")}
                    <Text as="span" size="caption" tone="muted" truncate>
                      {draft.secure
                        ? t("{p0}, TLS from the start", { p0: draft.port })
                        : t("{p0}, TLS when the server offers it", { p0: draft.port })}
                    </Text>
                  </span>
                }
                variant="row"
                size="sm"
              >
                <TextField
                  label={t("Port")}
                  numeric
                  value={draft.port}
                  onChange={(event) => update(withPort(event.currentTarget.value))}
                />
                <Checkbox
                  checked={draft.secure}
                  onChange={(event) => update({ secure: event.target.checked })}
                  label={t("Use TLS from the start of the connection")}
                  size="secondary"
                  leading="inherit"
                />
              </Disclosure>
            </>
          ) : null}
          <PasswordField
            label={secretLabel}
            autoComplete="new-password"
            value={draft.secret}
            description={secretHint}
            maxLength={1_000}
            onChange={(event) => update({ secret: event.currentTarget.value })}
          />
        </FieldGroup>
        {failed ? (
          <InlineError>{t("The email account could not be saved. Try again.")}</InlineError>
        ) : null}
      </form>
    </Modal>
  );
}
