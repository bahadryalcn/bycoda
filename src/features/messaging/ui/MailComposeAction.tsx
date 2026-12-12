import { useState } from "react";
import { t, useLocale } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { Pencil } from "../../../shared/ui/icons";
import { Modal } from "../../../shared/ui/Modal";
import { NEW_MAIL_DRAFT } from "../model/mailDrafts";
import type { MessagingAccount } from "../model/messagingTypes";
import { MailComposer } from "./MailComposer";

/** New email action in the Mail account rail. Closing leaves the active draft intact. */
export function MailComposeAction({
  accounts,
  preferredAccountId,
}: {
  accounts: MessagingAccount[];
  preferredAccountId: string | null;
}) {
  useLocale();
  const [open, setOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const connected = accounts.filter((account) => account.provider === "email" && account.connected);
  const preferred = connected.find((account) => account.id === preferredAccountId) ?? connected[0];
  if (!preferred && !open) return null;
  return (
    <>
      {preferred ? (
        <Button
          type="button"
          variant="secondary"
          size="sm"
          collapseLabel="container"
          label={t("New message")}
          startIcon={<Pencil className="icon-sm" strokeWidth={1.5} />}
          className="shrink-0"
          onClick={() => setOpen(true)}
        >
          {t("New message")}
        </Button>
      ) : null}
      {open ? (
        <Modal
          title={t("New message")}
          size="lg"
          closeDisabled={sending}
          fitViewport
          initialFocus="#mail-compose-recipient"
          onClose={() => setOpen(false)}
        >
          <MailComposer
            draftKey={NEW_MAIL_DRAFT}
            route={{ type: "new", accounts: connected, defaultAccountId: preferred?.id ?? "" }}
            onSendingChange={setSending}
            onSent={() => setOpen(false)}
          />
        </Modal>
      ) : null}
    </>
  );
}
