import { useFormat, useT } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { Bot, Clock, Eye } from "../../../shared/ui/icons";
import { Text } from "../../../shared/ui/Text";
import { readPrWatchWake, watchSummaryText } from "../../pull-requests/public/transcript";
import type { SessionMessageAuthor as Author } from "../model/session";
import { ConversationMessageAuthor } from "./ConversationMessageAuthor";

export { DelegationNoticeRow } from "./DelegationNoticeRow";

/** A provenance label, not a permission badge. The Host supplies the identity. */
export function SessionMessageAuthor({
  author,
  onOpen,
  sessionId,
}: {
  author?: Author;
  onOpen?: () => void;
  /** The receiving session, where no transcript context supplies it. */
  sessionId?: string;
}) {
  const t = useT();
  const { formatNumber } = useFormat();
  if (!author) return null;
  if (author.kind === "conversation")
    return <ConversationMessageAuthor author={author} sessionId={sessionId} />;
  // A malformed wake degrades to "Automation wrote" instead of throwing.
  const wake = readPrWatchWake(author);
  const label =
    author.kind === "assistant" ||
    author.kind === "assistant-manual" ||
    author.kind === "assistant-room"
      ? t("{p0} wrote", { p0: author.name })
      : author.kind === "delegation"
        ? t("{p0} wrote", { p0: author.title })
        : author.kind === "subagent"
          ? t("Message for {p0}", { p0: author.name })
          : author.kind === "task"
            ? t("Task wrote")
            : wake
              ? wake
                  .map((notification) => watchSummaryText(notification, t, formatNumber))
                  .join("; ")
              : author.kind === "automation"
                ? t("Automation wrote")
                : t("Steward wrote");
  const reason =
    author.kind === "assistant" ||
    author.kind === "assistant-manual" ||
    author.kind === "assistant-room"
      ? {
          nudge: t("Nudge"),
          answer: t("Answer"),
          steer: t("Steer"),
          kickoff: t("Kickoff"),
          message: t("Message"),
        }[author.reason]
      : undefined; // Task, automation and steward reasons are free Host strings, never shown raw.
  const Icon = wake ? Eye : author.kind === "automation" ? Clock : Bot;
  const content = (
    <>
      <Icon className="icon-xs shrink-0" aria-hidden />
      <span>{label}</span>
      {reason && <span> · {reason}</span>}
    </>
  );
  return onOpen ? (
    <Button variant="chip" size="sm" onClick={onOpen}>
      {content}
    </Button>
  ) : (
    <Text
      as="span"
      size="caption"
      tone="inherit"
      className="mbe-1 inline-flex items-center gap-1.5 font-sans text-(--transcript-ink-faint)"
    >
      {content}
    </Text>
  );
}
