import { Tooltip } from "../../../shared/ui/Tooltip";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { Text } from "../../../shared/ui/Text";
import { t } from "../../../shared/i18n";
import { formatAttachmentSize } from "../../../shared/i18n/format";
import { Button } from "../../../shared/ui/Button";
import { Disclosure } from "../../../shared/ui/Disclosure";
import type { MessageTimelineItem } from "../../../shared/ui/MessageTimeline";
import { splitMessageText, type MessageTextPart } from "../model/messageText";
import type { ThreadMessage } from "../model/messagingTypes";
import { projectEmailBody } from "./projectEmailBody";
import styles from "./emailBody.module.css";

/**
 * Most links and attachments that become their own controls: in one message, and in the whole
 * conversation, newest message first. A short conversation is not windowed, so without the
 * second limit many crafted messages could still freeze the window. The rest stays as text;
 * line breaks, code and emoji are always part of that text and never their own elements.
 */
export const MAX_MESSAGE_CONTROLS = 500;
export const MAX_CONVERSATION_CONTROLS = 5_000;

function MessageBody({
  parts,
  onOpenLink,
}: {
  parts: readonly MessageTextPart[];
  onOpenLink: (url: string) => void;
}) {
  return (
    <span className="whitespace-pre-wrap">
      {parts.map((part, index) =>
        part.kind === "link" ? (
          <Button
            // Parts are positional and never reordered within one body.
            key={index}
            variant="link"
            layout="text"
            // A wrapped URL keeps the bubble's start alignment instead of centering.
            className="wrap-anywhere text-start"
            onClick={() => onOpenLink(part.url)}
          >
            {part.text}
          </Button>
        ) : (
          <span key={index}>{part.text}</span>
        ),
      )}
    </span>
  );
}

function attachmentLabel({ name, size }: ThreadMessage["attachments"][number]): string {
  return size ? t("{p0} ({p1})", { p0: name, p1: formatAttachmentSize(size) }) : name;
}

/** The item, and how many of the `limit` controls it uses. */
function messageItem(
  message: ThreadMessage,
  onOpenLink: (url: string) => void,
  limit: number,
): { item: MessageTimelineItem; used: number } {
  const richBody =
    message.emailContent && projectEmailBody(message.emailContent, limit, onOpenLink);
  const parts = splitMessageText(message.body, limit - (richBody?.links ?? 0));
  const links = parts.filter((part) => part.kind === "link").length + (richBody?.links ?? 0);
  const plainBody = message.body ? <MessageBody parts={parts} onOpenLink={onOpenLink} /> : null;
  const chips = message.attachments.slice(0, limit - links);
  const others = message.attachments.slice(chips.length);
  const item: MessageTimelineItem = {
    id: message.id,
    own: message.outbound,
    author: message.author || message.authorAddress || t("Unknown"),
    // A message without a usable time sorts with the epoch and still renders.
    time: Number.isFinite(message.at) ? message.at : 0,
    body: richBody ? (
      <>
        <div className={styles.body}>{richBody.body}</div>
        {plainBody ? (
          <Disclosure summary={t("Plain text")} variant="compact">
            {plainBody}
          </Disclosure>
        ) : null}
      </>
    ) : (
      plainBody
    ),
    attachments: [
      ...chips.map((attachment, index) => (
        <Tooltip
          key={`${attachment.name}:${index}`}
          label={attachment.name}
          when="overflow"
          asChild
        >
          <Text
            as="span"
            size="caption"
            tone="secondary"
            truncate
            {...surfaceAttributes(
              { frame: "pane" },
              "max-w-full rounded-(--ui-radius-control) px-1.5",
            )}
          >
            {attachmentLabel(attachment)}
          </Text>
        </Tooltip>
      )),
      others.length > 0 ? (
        <Text
          key="others"
          as="span"
          size="caption"
          tone="secondary"
          className="max-w-full wrap-anywhere"
        >
          {others.map(attachmentLabel).join(", ")}
        </Text>
      ) : null,
    ],
  };
  return { item, used: links + chips.length };
}

/**
 * Timeline items for a conversation that keep their identity while nothing they show changed,
 * so a refresh or an opened earlier page rebuilds (link parts, attachment tooltips) only the
 * messages that are new or edited. The link handler and `locale` are the shared context: a
 * change to either rebuilds every item, and `locale` is not an input of the item itself (the
 * translated strings are).
 */
export function createThreadMessageProjection() {
  let context: { onOpenLink: (url: string) => void; locale: string } | undefined;
  type Entry = {
    message: ThreadMessage;
    item: MessageTimelineItem;
    used: number;
    limit: number;
  };
  let cache = new Map<string, Entry>();
  return (
    messages: readonly ThreadMessage[],
    onOpenLink: (url: string) => void,
    locale: string,
  ): MessageTimelineItem[] => {
    if (!context || context.onOpenLink !== onOpenLink || context.locale !== locale) {
      cache = new Map();
    }
    context = { onOpenLink, locale };
    const previous = cache;
    cache = new Map();
    let left = MAX_CONVERSATION_CONTROLS;
    const newestFirst = [...messages].reverse().map((message) => {
      const limit = Math.min(MAX_MESSAGE_CONTROLS, left);
      const hit = previous.get(message.id);
      // Another limit changes nothing if the item stayed below its old one and fits the new one.
      const fits = hit && (hit.limit === limit || (hit.used < hit.limit && hit.used <= limit));
      const entry: Entry =
        hit && fits && hit.message === message
          ? hit
          : { message, limit, ...messageItem(message, onOpenLink, limit) };
      cache.set(message.id, entry);
      left -= entry.used;
      return entry.item;
    });
    return newestFirst.reverse();
  };
}
