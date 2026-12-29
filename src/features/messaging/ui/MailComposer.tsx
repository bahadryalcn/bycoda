import { useEffect, useId, useRef, useState } from "react";
import { useT } from "../../../shared/i18n";
import { errorText } from "../../../shared/lib/errors";
import { Button } from "../../../shared/ui/Button";
import { FieldLabel } from "../../../shared/ui/Field";
import { FieldGroup } from "../../../shared/ui/FieldGroup";
import { InlineError } from "../../../shared/ui/InlineError";
import { Select } from "../../../shared/ui/Select";
import { Surface, surfaceAttributes } from "../../../shared/ui/Surface";
import { Text } from "../../../shared/ui/Text";
import { TextField } from "../../../shared/ui/TextField";
import { OverflowTooltip } from "../../../shared/ui/Tooltip";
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
import { openMessagingSettings } from "../model/messagingSettings";
import type { MessageThread, MessagingAccount, ThreadMessage } from "../model/messagingTypes";
import { clearReplyDraft, readReplyDraft } from "../model/replyDrafts";
import { MessagingProviderMark } from "./MessagingProviderMark";
import { RichMailEditor } from "./RichMailEditor";
import { isMessagingSetupError } from "./slackPresentation";

type Route =
  | { type: "new"; accounts: MessagingAccount[]; defaultAccountId: string }
  | { type: "reply"; thread: MessageThread; account?: MessagingAccount };

function formatMailAccount(account: MessagingAccount): string {
  const label = account.label.trim();
  const identity = account.identity.trim();
  if (!label || label === identity) return identity || label;
  return identity ? `${label}, ${identity}` : label;
}

/** Mail-specific compose fields, with a draft and retry identity scoped to the open destination. */
export function MailComposer({
  draftKey,
  route,
  onOpenSettings,
  onSent,
  onSendingChange,
}: {
  draftKey: string;
  route: Route;
  onOpenSettings?: () => void;
  onSent: (message: ThreadMessage) => void;
  onSendingChange?: (sending: boolean) => void;
}) {
  const t = useT();
  const baseId = useId();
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
  const fromId = `${baseId}-from`;
  const ccId = `${baseId}-cc`;
  const bccId = `${baseId}-bcc`;
  const subjectId = `${baseId}-subject`;

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Purge the mounted editor when its account is invalidated or the workspace locks.
  useEffect(
    () =>
      subscribeMessagingCaches((accountId, accessError) => {
        if (accessError) return;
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

  const recipientField = (field: "to" | "cc" | "bcc", label: string, id: string) => (
    <TextField
      id={id}
      label={label}
      hideLabel
      appearance="quiet"
      fieldSize="sm"
      fieldVariant="compact"
      fieldClassName="min-w-0 flex-1"
      value={draft[field]}
      readOnly={sending}
      placeholder={field === "to" ? t("Enter email addresses separated by commas.") : undefined}
      inputMode="email"
      autoComplete="off"
      spellCheck={false}
      onChange={(event) => update({ [field]: event.target.value })}
    />
  );

  const copiesToggle =
    draft.cc || draft.bcc ? null : (
      <FieldGroup variant="bare" disabled={sending}>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          aria-expanded={copies}
          className="shrink-0"
          onClick={() => setCopies(!copies)}
        >
          {ccLabel}, {bccLabel}
        </Button>
      </FieldGroup>
    );

  const sendButton = (
    <Button
      type="button"
      variant="primary"
      size="sm"
      disabled={!canSend}
      loading={sending}
      disabledReason={canSend ? undefined : t("Write a message or add an attachment.")}
      loadingLabel={t("Sending…")}
      shortcut="Mod+Enter"
      className="shrink-0"
      onClick={startSend}
    >
      {t("Send")}
    </Button>
  );

  const replyAccount = isReply ? route.account : undefined;
  const replySenderLine = replyAccount
    ? t("From {p0}", { p0: formatMailAccount(replyAccount) })
    : null;
  const copyFields = copies ? (
    <>
      {(["cc", "bcc"] as const).map((field) => {
        const id = field === "cc" ? ccId : bccId;
        const label = field === "cc" ? ccLabel : bccLabel;
        return (
          <div key={field} className="flex min-w-0 items-center gap-2 px-3 py-1">
            <FieldLabel
              htmlFor={id}
              size="caption"
              tone="secondary"
              weight="medium"
              className="min-w-16 shrink-0"
            >
              {label}
            </FieldLabel>
            {recipientField(field, label, id)}
          </div>
        );
      })}
    </>
  ) : null;

  const selectedAccount = isReply
    ? undefined
    : route.accounts.find((account) => account.id === draft.accountId);
  const singleAccount =
    !isReply && route.accounts.length === 1 && selectedAccount ? selectedAccount : null;

  const composerBody = (
    <>
      {isReply ? (
        <>
          <div className="flex min-w-0 items-center justify-between gap-2">
            <div className="flex min-w-0 flex-1 items-center gap-1.5">
              {replySenderLine ? (
                <>
                  <MessagingProviderMark
                    provider="email"
                    tone="muted"
                    className="icon-xs shrink-0"
                  />
                  <OverflowTooltip label={replySenderLine}>
                    <Text size="caption" tone="secondary" truncate className="min-w-0">
                      {replySenderLine}
                    </Text>
                  </OverflowTooltip>
                </>
              ) : (
                <Text size="caption" tone="secondary" weight="medium">
                  {t("Reply")}
                </Text>
              )}
            </div>
            {copiesToggle}
          </div>
          {copies ? (
            <Surface frame="card" radius="field" padding="none" dividers="pane" className="min-w-0">
              {copyFields}
            </Surface>
          ) : null}
        </>
      ) : (
        <Surface frame="card" radius="field" padding="none" dividers="pane" className="min-w-0">
          {singleAccount ? (
            <div className="flex min-w-0 items-center gap-2 px-3 py-1.5">
              <Text size="caption" tone="secondary" weight="medium" className="min-w-16 shrink-0">
                {t("From")}
              </Text>
              <div className="flex min-w-0 flex-1 items-center gap-1.5">
                <MessagingProviderMark provider="email" tone="muted" className="icon-xs shrink-0" />
                <OverflowTooltip label={formatMailAccount(singleAccount)}>
                  <Text size="secondary" tone="primary" truncate className="min-w-0">
                    {formatMailAccount(singleAccount)}
                  </Text>
                </OverflowTooltip>
              </div>
            </div>
          ) : (
            <div className="flex min-w-0 items-center gap-2 px-3 py-1">
              <FieldLabel
                htmlFor={fromId}
                size="caption"
                tone="secondary"
                weight="medium"
                className="min-w-16 shrink-0"
              >
                {t("From")}
              </FieldLabel>
              <div className="min-w-0 flex-1">
                <Select
                  id={fromId}
                  label={t("From")}
                  hideLabel
                  value={draft.accountId}
                  fieldSize="sm"
                  fieldVariant="compact"
                  controlWidth="fill"
                  disabled={sending}
                  options={route.accounts.map((account) => ({
                    value: account.id,
                    label: formatMailAccount(account),
                    icon: (
                      <MessagingProviderMark
                        provider="email"
                        tone="muted"
                        className="icon-xs shrink-0"
                      />
                    ),
                  }))}
                  onValueChange={(accountId) => update({ accountId })}
                />
              </div>
            </div>
          )}
          <div className="flex min-w-0 items-center gap-2 px-3 py-1">
            <FieldLabel
              htmlFor="mail-compose-recipient"
              size="caption"
              tone="secondary"
              weight="medium"
              className="min-w-16 shrink-0"
            >
              {toLabel}
            </FieldLabel>
            {recipientField("to", toLabel, "mail-compose-recipient")}
            {copiesToggle}
          </div>
          {copyFields}
          <div className="flex min-w-0 items-center gap-2 px-3 py-1">
            <FieldLabel
              htmlFor={subjectId}
              size="caption"
              tone="secondary"
              weight="medium"
              className="min-w-16 shrink-0"
            >
              {t("Subject")}
            </FieldLabel>
            <TextField
              id={subjectId}
              label={t("Subject")}
              hideLabel
              appearance="quiet"
              fieldSize="sm"
              fieldVariant="compact"
              fieldClassName="min-w-0 flex-1"
              value={draft.subject}
              readOnly={sending}
              onChange={(event) => update({ subject: event.target.value })}
            />
          </div>
        </Surface>
      )}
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
        footerTrailing={sendButton}
      />
      {feedback ? (
        <InlineError
          details={feedback.details}
          action={
            feedback.details && isMessagingSetupError("email", feedback.details)
              ? {
                  label: t("Open settings"),
                  onClick: onOpenSettings ?? (() => openMessagingSettings("email")),
                }
              : undefined
          }
        >
          {feedback.title}
        </InlineError>
      ) : null}
    </>
  );

  if (isReply) {
    return (
      <div
        aria-busy={sending}
        {...surfaceAttributes({ frame: "pane", edge: "top" }, "shrink-0 px-5 py-3")}
      >
        <div className="mx-auto flex w-full max-w-4xl min-w-0 flex-col gap-2">{composerBody}</div>
      </div>
    );
  }

  return (
    <div aria-busy={sending} className="flex min-w-0 flex-col gap-2.5">
      {composerBody}
    </div>
  );
}
