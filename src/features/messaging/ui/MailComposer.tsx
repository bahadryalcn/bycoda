import { useEffect, useRef, useState } from "react";
import { t, useLocale } from "../../../shared/i18n";
import { errorText } from "../../../shared/lib/errors";
import { Button } from "../../../shared/ui/Button";
import { FieldGroup } from "../../../shared/ui/FieldGroup";
import { InlineError } from "../../../shared/ui/InlineError";
import { Select } from "../../../shared/ui/Select";
import { Surface } from "../../../shared/ui/Surface";
import { TextField } from "../../../shared/ui/TextField";
import {
  MAX_MAIL_BODY_CHARS,
  MAX_MAIL_HTML_BYTES,
  MAX_MAIL_RECIPIENTS,
  MAX_MAIL_SUBJECT_BYTES,
  beginMailSend,
  completeMailSend,
  emptyMailDraft,
  encodeMailFiles,
  parseMailRecipients,
  readMailDraft,
  writeMailDraft,
  type MailDraft,
} from "../model/mailDrafts";
import { replyToThread, sendMail } from "../model/messagingApi";
import { accountGeneration, subscribeMessagingCaches } from "../model/messagingCache";
import type { MessageThread, MessagingAccount, ThreadMessage } from "../model/messagingTypes";
import { clearReplyDraft, readReplyDraft } from "../model/replyDrafts";
import { RichMailEditor } from "./RichMailEditor";

type Route =
  | { type: "new"; accounts: MessagingAccount[]; defaultAccountId: string }
  | { type: "reply"; thread: MessageThread };

/** Mail-specific compose fields, with a draft and retry identity scoped to the open destination. */
export function MailComposer({
  draftKey,
  route,
  onSent,
  onSendingChange,
}: {
  draftKey: string;
  route: Route;
  onSent: (message: ThreadMessage) => void;
  onSendingChange?: (sending: boolean) => void;
}) {
  useLocale();
  const isReply = route.type === "reply";
  const defaultAccountId = isReply ? route.thread.accountId : route.defaultAccountId;
  const [draft, setDraft] = useState(
    () =>
      readMailDraft(draftKey) ??
      emptyMailDraft(defaultAccountId, isReply ? readReplyDraft(draftKey).body : ""),
  );
  const [copies, setCopies] = useState(Boolean(draft.cc || draft.bcc));
  const [sending, setSending] = useState(false);
  const [feedback, setFeedback] = useState<{ title: string; details?: string } | null>(null);
  const [editorRevision, setEditorRevision] = useState(0);
  const pending = useRef(false);
  const body = draft.content.body.trim();
  const canSend = Boolean(body || draft.files.length);
  const [toLabel, ccLabel, bccLabel] = [t("To"), t("Cc"), t("Bcc")];

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Purge the mounted editor when its account is invalidated or the workspace locks.
  useEffect(
    () =>
      subscribeMessagingCaches((accountId) => {
        if (accountId !== draft.accountId) return;
        setDraft(emptyMailDraft(accountId));
        setCopies(false);
        setFeedback(null);
        setEditorRevision((revision) => revision + 1);
      }),
    [draft.accountId],
  );

  const update = (fields: Partial<MailDraft>) => {
    const next = { ...draft, ...fields };
    setDraft(next);
    writeMailDraft(draftKey, next);
    setFeedback(null);
  };

  const send = async () => {
    if (!canSend || pending.current) return;
    const accountId = isReply ? route.thread.accountId : draft.accountId;
    if (!isReply && !route.accounts.some((account) => account.id === accountId)) {
      setFeedback({ title: t("Choose a sending account.") });
      return;
    }
    const to = parseMailRecipients(isReply ? "" : draft.to);
    const cc = parseMailRecipients(draft.cc);
    const bcc = parseMailRecipients(draft.bcc);
    if (!to || !cc || !bcc || (!isReply && !to.length && !cc.length && !bcc.length)) {
      const field = !cc ? ccLabel : !bcc ? bccLabel : toLabel;
      setFeedback({ title: t("Enter valid email addresses for {p0}.", { p0: field }) });
      return;
    }
    if ((isReply ? 1 : to.length) + cc.length + bcc.length > MAX_MAIL_RECIPIENTS) {
      setFeedback({ title: t("Add up to {p0} recipients.", { p0: MAX_MAIL_RECIPIENTS }) });
      return;
    }
    const encoder = new TextEncoder();
    const subject = draft.subject.trim();
    if (
      !isReply &&
      (encoder.encode(subject).length > MAX_MAIL_SUBJECT_BYTES || /\p{Cc}/u.test(subject))
    ) {
      setFeedback({ title: t("Enter a subject of at most 500 bytes on one line.") });
      return;
    }
    if (
      Array.from(body).length > MAX_MAIL_BODY_CHARS ||
      encoder.encode(draft.content.html).length > MAX_MAIL_HTML_BYTES
    ) {
      setFeedback({ title: t("The message is too long.") });
      return;
    }
    pending.current = true;
    setSending(true);
    onSendingChange?.(true);
    setFeedback(null);
    const requestId = beginMailSend(draftKey, draft);
    const accountRevision = accountGeneration(accountId);
    try {
      const mail = {
        ...(isReply ? {} : { to, subject }),
        ...(cc.length ? { cc } : {}),
        ...(bcc.length ? { bcc } : {}),
        ...(draft.content.html ? { html: draft.content.html } : {}),
        ...(draft.files.length ? { attachments: await encodeMailFiles(draft) } : {}),
      };
      // File reads can finish after a saved account was removed or re-identified.
      if (accountGeneration(accountId) !== accountRevision) {
        setFeedback({ title: t("Choose a sending account.") });
        return;
      }
      const message = isReply
        ? await replyToThread(accountId, route.thread.id, body, requestId, mail)
        : await sendMail(accountId, body, requestId, mail);
      if (accountGeneration(accountId) !== accountRevision) return;
      if (completeMailSend(draftKey, draft)) {
        if (isReply) clearReplyDraft(draftKey);
        setDraft(emptyMailDraft(accountId));
        setCopies(false);
        setEditorRevision((revision) => revision + 1);
      }
      onSent(message);
    } catch (cause) {
      if (accountGeneration(accountId) === accountRevision) {
        setFeedback({ title: t("The email was not sent."), details: errorText(cause) });
      }
    } finally {
      pending.current = false;
      setSending(false);
      onSendingChange?.(false);
    }
  };

  const startSend = () =>
    send().catch((cause: unknown) => console.error("Mail send failed:", cause));

  const recipient = (field: "to" | "cc" | "bcc", label: string) => (
    <TextField
      id={field === "to" ? "mail-compose-recipient" : undefined}
      label={label}
      fieldSize="sm"
      value={draft[field]}
      readOnly={sending}
      placeholder={field === "to" ? t("Enter email addresses separated by commas.") : undefined}
      inputMode="email"
      autoComplete="off"
      spellCheck={false}
      onChange={(event) => update({ [field]: event.target.value })}
    />
  );

  return (
    <Surface
      padding={isReply ? "sm" : "none"}
      frame={isReply ? "pane" : undefined}
      edge={isReply ? "top" : undefined}
      aria-busy={sending}
      className={isReply ? "flex shrink-0 flex-col gap-2" : "flex flex-col gap-2"}
    >
      {isReply ? null : (
        <>
          <Select
            label={t("From")}
            value={draft.accountId}
            fieldSize="sm"
            disabled={sending}
            options={route.accounts.map((account) => ({
              value: account.id,
              label:
                !account.label || account.label === account.identity
                  ? account.identity
                  : `${account.label} · ${account.identity}`,
            }))}
            onValueChange={(accountId) => update({ accountId })}
          />
          {recipient("to", toLabel)}
          <TextField
            label={t("Subject")}
            fieldSize="sm"
            value={draft.subject}
            readOnly={sending}
            onChange={(event) => update({ subject: event.target.value })}
          />
        </>
      )}
      {copies ? (
        <div className="grid min-w-0 grid-cols-2 gap-2">
          {recipient("cc", ccLabel)}
          {recipient("bcc", bccLabel)}
        </div>
      ) : null}
      <RichMailEditor
        expanded={!isReply}
        key={editorRevision}
        label={isReply ? t("Reply") : t("Message")}
        placeholder={isReply ? t("Write a reply") : t("Write a message")}
        value={draft.content}
        files={draft.files}
        readOnly={sending}
        onChange={(content, files) => update({ content, files })}
        onSend={startSend}
      />
      {feedback ? <InlineError details={feedback.details}>{feedback.title}</InlineError> : null}
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-1">
        {draft.cc || draft.bcc ? null : (
          <FieldGroup variant="bare" disabled={sending}>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-expanded={copies}
              onClick={() => setCopies(!copies)}
            >
              {t("{p0} · {p1}", { p0: ccLabel, p1: bccLabel })}
            </Button>
          </FieldGroup>
        )}
        <Button
          type="button"
          variant="primary"
          size="sm"
          disabled={!canSend}
          loading={sending}
          disabledReason={canSend ? undefined : t("Write a message or add an attachment.")}
          loadingLabel={t("Sending…")}
          className="ms-auto shrink-0"
          onClick={startSend}
        >
          {t("Send")}
        </Button>
      </div>
    </Surface>
  );
}
