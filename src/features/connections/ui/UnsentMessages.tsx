import { useState } from "react";
import { t, useLocale } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { Text } from "../../../shared/ui/Text";
import { Toast } from "../../../shared/ui/ToastRegion";
import type { UnsentMessage } from "../model/unsentMessages";
import { unlockUnsentMessage } from "../model/unsentMessageStore";

const unlock = (commandId: string) =>
  void unlockUnsentMessage(commandId).catch((error: unknown) =>
    console.warn("The unsent message could not be saved yet", error),
  );

/**
 * Every message of a chat that was not sent, each with its own reason and actions. Closing the
 * notice only hides it until the list changes: the messages stay in the transcript.
 */
export function UnsentMessages({
  messages,
  hostLabel,
  disabled,
  checking,
  blockedReason,
  sending,
  onRetry,
  onPutBack,
  onRemove,
  onUnlock = unlock,
}: {
  messages: readonly UnsentMessage[];
  hostLabel: string;
  disabled: boolean;
  /** Messages whose earlier attempt is still being checked. */
  checking?: ReadonlySet<string>;
  /** Why nothing here can be sent again. Deleting still works. */
  blockedReason?: string;
  /** Messages that a window is sending now. They have no actions. */
  sending?: readonly string[];
  onRetry: (commandId: string) => void;
  /** Puts a `!command` into the message box. It has no Try again. */
  onPutBack?: (commandId: string) => void;
  onRemove: (commandId: string) => void;
  /** Makes a message that went back to the message box usable here again. */
  onUnlock?: (commandId: string) => void;
}) {
  useLocale();
  const [closed, setClosed] = useState("");
  const key = JSON.stringify(
    messages.map((item) => [item.turn.commandId, item.reason, item.saveError, item.returning]),
  );
  if (!messages.length || closed === key) return null;
  return (
    <Toast
      tone="warning"
      durationMs={null}
      message={
        messages.every(({ turn }) => turn.draft)
          ? t("Couldn’t save the draft on {p0}.", { p0: hostLabel })
          : t("Couldn’t send the message on {p0}.", { p0: hostLabel })
      }
      onDismiss={() => setClosed(key)}
      rows={
        <ul {...surfaceAttributes({ dividers: "pane" }, "max-h-60 min-w-0 overflow-y-auto")}>
          {messages.map(({ turn, reason, saveError, returning }) => {
            const name = turn.text || turn.attachments.map((file) => file.name).join(", ");
            const beingSent = !returning && !!sending?.includes(turn.commandId);
            const shownReason = beingSent
              ? t("This message is already being sent. Wait until that is finished.")
              : reason;
            return (
              <li key={turn.commandId} className="flex min-w-0 flex-col gap-1 px-3 py-2">
                <Text truncate>{name}</Text>
                {shownReason ? (
                  <Text tone="muted" wrap="anywhere">
                    {shownReason}
                  </Text>
                ) : null}
                {saveError ? (
                  <Text tone="muted" wrap="anywhere">
                    {t("Not saved yet. If you quit now, the latest change may be lost. {p0}", {
                      p0: saveError,
                    })}
                  </Text>
                ) : null}
                {returning ? (
                  <Text tone="muted" wrap="anywhere">
                    {t(
                      "This message may be in the message box or the queue, or may already have been sent. Check there and in the chat before you use this copy.",
                    )}
                  </Text>
                ) : null}
                <div className="flex flex-wrap gap-1">
                  {returning ? (
                    <Button
                      size="sm"
                      aria-description={name}
                      onClick={() => onUnlock(turn.commandId)}
                    >
                      {t("Use this copy")}
                    </Button>
                  ) : beingSent ? null : (
                    <>
                      <Button
                        size="sm"
                        disabled={disabled || !!blockedReason || !!checking?.has(turn.commandId)}
                        disabledReason={
                          blockedReason ??
                          (disabled
                            ? t("The host is not connected.")
                            : t("Checking whether this message was already sent."))
                        }
                        aria-description={name}
                        onClick={() =>
                          turn.command ? onPutBack?.(turn.commandId) : onRetry(turn.commandId)
                        }
                      >
                        {turn.command ? t("Put in message box") : t("Try again")}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-description={name}
                        onClick={() => onRemove(turn.commandId)}
                      >
                        {t("Delete message")}
                      </Button>
                    </>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      }
    />
  );
}
