import { copyText } from "../../../../platform/tauri/clipboard";
import { useCopyFeedback } from "../../../../shared/hooks/useCopyFeedback";
import { t } from "../../../../shared/i18n";
import { InlineMessage } from "../../../../shared/ui/InlineError";

/** Says that the chat kept the owner's own unsent text, and offers the suggestion to copy. */
export function SocialChatNotice({ prompt, onDismiss }: { prompt: string; onDismiss: () => void }) {
  const { copy, copied, failed, pending } = useCopyFeedback({ resetKeys: [prompt] });
  return (
    <InlineMessage
      tone="neutral"
      action={{
        label: copied ? t("Copied") : failed ? t("Copy failed. Try again.") : t("Copy"),
        pending,
        onClick: () => void copy(() => copyText(prompt)),
      }}
      secondaryAction={{ label: t("Dismiss"), onClick: onDismiss }}
    >
      {t("Your unsent message in the chat was kept. Suggested text: {p0}", { p0: prompt })}
    </InlineMessage>
  );
}
