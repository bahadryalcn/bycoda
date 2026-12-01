import { useState } from "react";
import { t, useLocale } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { Text } from "../../../shared/ui/Text";
import { Toast } from "../../../shared/ui/ToastRegion";
import type { UnsentMessage } from "../model/unsentMessages";

/**
 * Every message of a chat that was not sent, each with its own reason and actions. Closing the
 * notice only hides it until the list changes: the messages stay in the transcript.
 */
export function UnsentMessages({
  messages,
  hostLabel,
  disabled,
  onRetry,
  onRemove,
}: {
  messages: readonly UnsentMessage[];
  hostLabel: string;
  disabled: boolean;
  onRetry: (commandId: string) => void;
  onRemove: (commandId: string) => void;
}) {
  useLocale();
  const [closed, setClosed] = useState("");
  const key = JSON.stringify(messages.map(({ turn, reason }) => [turn.commandId, reason]));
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
    >
      <ul className="flex max-h-60 min-w-0 flex-col gap-2 overflow-y-auto">
        {messages.map(({ turn, reason }) => {
          const name = turn.text || turn.attachments.map((file) => file.name).join(", ");
          return (
            <li key={turn.commandId} className="flex min-w-0 flex-col gap-1">
              <Text truncate>{name}</Text>
              {reason ? (
                <Text tone="muted" wrap="anywhere">
                  {reason}
                </Text>
              ) : null}
              <div className="flex flex-wrap gap-1">
                <Button
                  size="sm"
                  disabled={disabled}
                  disabledReason={t("The host is not connected.")}
                  aria-description={name}
                  onClick={() => onRetry(turn.commandId)}
                >
                  {t("Try again")}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  aria-description={name}
                  onClick={() => onRemove(turn.commandId)}
                >
                  {t("Delete message")}
                </Button>
              </div>
            </li>
          );
        })}
      </ul>
    </Toast>
  );
}
