import { MetaLine } from "../../../shared/ui/MetaLine";
import { Text } from "../../../shared/ui/Text";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { useId, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { t, useLocale } from "../../../shared/i18n";
import { errorText } from "../../../shared/lib/errors";
import { isImeComposition } from "../../../shared/lib/keyboard";
import { Button } from "../../../shared/ui/Button";
import { InlineError } from "../../../shared/ui/InlineError";
import { PromptField } from "../../../shared/ui/PromptField";
import { OverflowTooltip } from "../../../shared/ui/Tooltip";
import { replyToThread } from "../model/messagingApi";
import type { MessageThread, ThreadMessage } from "../model/messagingTypes";
import {
  beginReplySend,
  clearReplyDraft,
  readReplyDraft,
  replyDraftKey,
  writeReplyDraftBody,
} from "../model/replyDrafts";
import { isMessagingSetupError } from "./slackPresentation";

function isUncertainDeliveryError(details: string | null): boolean {
  return Boolean(details && /may already have been sent/i.test(details));
}

/**
 * Only a destination the header does not already show. Chat replies go to the open thread, which
 * the heading and participant line name; an email reply names its address only when the
 * participant line does not contain it.
 */
function destinationHint(thread: MessageThread, replyAddress: string | null): string | null {
  if (thread.provider !== "email" || !replyAddress) return null;
  const shown = thread.participants.some((participant) =>
    participant.toLowerCase().includes(replyAddress.toLowerCase()),
  );
  return shown ? null : t("Reply to {p0}", { p0: replyAddress });
}

/**
 * Reply editor for one thread. Sending is an explicit press or Enter (Shift+Enter breaks a line);
 * the draft lives outside the component so switching threads keeps it, and a failed send
 * keeps the text and retries with the same request id.
 */
export function MessageReplyComposer({
  thread,
  replyAddress,
  accountConnected = true,
  onOpenSettings,
  onSent,
}: {
  thread: MessageThread;
  replyAddress: string | null;
  accountConnected?: boolean;
  onOpenSettings?: () => void;
  onSent: (message: ThreadMessage) => void;
}) {
  useLocale();
  const key = replyDraftKey(thread.accountId, thread.id);
  const [draft, setDraft] = useState(() => readReplyDraft(key).body);
  const [sending, setSending] = useState(false);
  const [sendDetails, setSendDetails] = useState<string | null>(null);
  const sendingRef = useRef(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const shortcutHintId = useId();
  const isSlack = thread.provider === "slack";
  const body = draft.trim();
  const canSend = accountConnected && Boolean(body);
  const hint = destinationHint(thread, replyAddress);
  const showShortcutHint = isSlack && !hint && accountConnected;
  const trimmedTitle = thread.title.trim();
  const composerLabel = isSlack
    ? trimmedTitle
      ? t("Message {p0}", { p0: trimmedTitle })
      : t("Write a message")
    : t("Reply");
  const reconnectPrompt = isSlack
    ? t("Reconnect this workspace in Settings to send messages.")
    : t("Reconnect this account in Settings to send messages.");
  const composerPlaceholder = !accountConnected
    ? reconnectPrompt
    : isSlack
      ? trimmedTitle
        ? t("Message {p0}", { p0: trimmedTitle })
        : t("Write a message")
      : t("Write a reply");

  const send = async () => {
    if (!canSend || sendingRef.current) return;
    sendingRef.current = true;
    setSending(true);
    setSendDetails(null);
    const requestId = beginReplySend(key, body);
    const attempted = readReplyDraft(key);
    try {
      const message = await replyToThread(thread.accountId, thread.id, body, requestId);
      if (clearReplyDraft(key, attempted))
        setDraft((current) => (current === attempted.body ? "" : current));
      onSent(message);
      field.current?.focus();
    } catch (cause) {
      setSendDetails(errorText(cause));
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== "Enter" || event.shiftKey || isImeComposition(event.nativeEvent)) return;
    event.preventDefault();
    send().catch((cause: unknown) => console.error("Reply send failed:", cause));
  };

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    send().catch((cause: unknown) => console.error("Reply send failed:", cause));
  };

  return (
    <form
      onSubmit={onSubmit}
      aria-busy={sending}
      {...surfaceAttributes(
        { frame: "pane", edge: "top" },
        "flex shrink-0 flex-col gap-1.5 px-4 py-2",
      )}
    >
      <PromptField
        label={composerLabel}
        ref={field}
        minRows={2}
        maxRows={8}
        value={draft}
        disabled={!accountConnected}
        // Read-only rather than disabled while sending, so focus stays in the field.
        readOnly={sending}
        placeholder={composerPlaceholder}
        aria-describedby={showShortcutHint ? shortcutHintId : undefined}
        aria-invalid={sendDetails !== null || undefined}
        onChange={(event) => {
          setDraft(event.target.value);
          writeReplyDraftBody(key, event.target.value);
        }}
        onKeyDown={onKeyDown}
        toolbarLeading={
          hint ? (
            <OverflowTooltip label={hint}>
              <Text size="caption" tone="secondary" truncate className="min-w-0 flex-1">
                {hint}
              </Text>
            </OverflowTooltip>
          ) : showShortcutHint ? (
            <Text
              id={shortcutHintId}
              size="caption"
              tone="muted"
              truncate
              className="min-w-0 flex-1"
            >
              <MetaLine items={[t("Enter to send"), t("Shift+Enter for new line")]} />
            </Text>
          ) : null
        }
        toolbarTrailing={
          <Button
            variant="primary"
            size="sm"
            type="submit"
            disabled={!canSend}
            disabledReason={
              sending
                ? undefined
                : !accountConnected
                  ? reconnectPrompt
                  : body
                    ? undefined
                    : t("Write a reply first.")
            }
            loading={sending}
            loadingLabel={t("Sending…")}
            aria-keyshortcuts={isSlack ? "Enter" : undefined}
            className="shrink-0"
          >
            {t("Send")}
          </Button>
        }
      />
      {sendDetails !== null ? (
        <InlineError
          details={sendDetails}
          retry={
            accountConnected
              ? {
                  onRetry: () => {
                    send().catch((cause: unknown) => console.error("Reply send failed:", cause));
                  },
                  pending: sending,
                }
              : undefined
          }
          action={
            onOpenSettings && isMessagingSetupError(thread.provider, sendDetails)
              ? { label: t("Open settings"), onClick: onOpenSettings }
              : undefined
          }
        >
          {isUncertainDeliveryError(sendDetails)
            ? t("The reply may already have been sent. Check the conversation before trying again.")
            : t("The reply was not sent.")}
        </InlineError>
      ) : null}
    </form>
  );
}
