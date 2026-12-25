import { useSyncExternalStore } from "react";
import { useT } from "../../../shared/i18n";
import { Badge } from "../../../shared/ui/Badge";
import { DraftToken } from "../../../shared/ui/DraftToken";
import { textAttributes } from "../../../shared/ui/Text";
import { MessagingProviderMark } from "../../messaging/public/MessagingProviderMark";
import { mailMentionChipLabel, subscribeMailMentionTitles } from "../model/mailMentions";
import { useMailMentionAvailable } from "./useComposerMailMentions";

function useMailLabel(token: string, fallback: string, allowTitle: boolean) {
  const available = useMailMentionAvailable(allowTitle);
  return useSyncExternalStore(
    subscribeMailMentionTitles,
    () => mailMentionChipLabel(token, fallback, available),
    () => fallback,
  );
}

/**
 * A sent `@mail:<ref>` or `@email:<ref>` token rendered as a compact readable chip.
 * Shows the remembered subject only while email is enabled and desktop is unlocked.
 */
export function MailMentionChip({ token }: { token: string }) {
  const t = useT();
  const label = useMailLabel(token, t("Mail"), true);
  return (
    <Badge
      size="xs"
      appearance="subtle"
      tone="accent"
      icon={<MessagingProviderMark provider="email" />}
      data-scoped-mention="mail"
    >
      {label}
    </Badge>
  );
}

/**
 * A `@mail:<ref>` or `@email:<ref>` token in the textarea highlight overlay.
 * Keeps the raw source text hidden underneath while painting a compact readable Mail face.
 */
export function ComposerMailToken({
  token,
  fallback,
  allowTitle = true,
}: {
  token: string;
  fallback?: string;
  allowTitle?: boolean;
}) {
  const t = useT();
  const label = useMailLabel(token, fallback ?? t("Mail"), allowTitle);
  return (
    <DraftToken
      prefix="@"
      {...textAttributes({ tone: "accent" })}
      icon={<MessagingProviderMark provider="email" />}
      label={label}
      data-scoped-mention="mail"
    >
      {token.slice(1)}
    </DraftToken>
  );
}
