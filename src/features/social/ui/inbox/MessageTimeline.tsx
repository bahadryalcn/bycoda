import { t } from "../../../../shared/i18n";
import { MessageTimeline as SharedMessageTimeline } from "../../../../shared/ui/MessageTimeline";
import type { MessageLine } from "./inboxModel";

/** Inbox messages on the shared timeline. Message text is plain text only. */
export function MessageTimeline({
  lines,
  names,
}: {
  lines: MessageLine[];
  names: Record<string, string>;
}) {
  const mixed = lines.some(
    (line) => line.accountId !== lines[0].accountId || line.kind !== lines[0].kind,
  );
  return (
    <SharedMessageTimeline
      label={t("Conversation")}
      className="inbox-timeline"
      items={lines.map((line) => ({
        id: line.id,
        time: line.at,
        meta:
          line.accountId && mixed
            ? [
                names[line.accountId] ?? line.platform,
                line.kind === "comment"
                  ? t("Comment")
                  : line.kind === "message"
                    ? t("Message")
                    : t("Interaction"),
              ].join(" · ")
            : undefined,
        own: line.direction === "outbound",
        body: <p className="inbox-line-text">{line.text}</p>,
      }))}
    />
  );
}
