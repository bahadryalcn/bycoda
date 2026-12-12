import type { FocusEvent } from "react";
import { useTimelineWindow } from "../../../shared/hooks/useTimelineWindow";
import { Tooltip } from "../../../shared/ui/Tooltip";
import { Badge } from "../../../shared/ui/Badge";
import { Avatar } from "../../../shared/ui/identity/Avatar";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { Text } from "../../../shared/ui/Text";
import { Timestamp } from "../../../shared/ui/Timestamp";
import { t } from "../../../shared/i18n";
import { formatAttachmentSize } from "../../../shared/i18n/format";
import { Button } from "../../../shared/ui/Button";
import { Disclosure } from "../../../shared/ui/Disclosure";
import { File } from "../../../shared/ui/icons";
import type { MessageTimelineItem } from "../../../shared/ui/MessageTimeline";
import { splitMessageText, type MessageTextPart } from "../model/messageText";
import type { ThreadMessage } from "../model/messagingTypes";
import { projectEmailBody } from "./projectEmailBody";
import styles from "./emailBody.module.css";
import { Divider } from "../../../shared/ui/Divider";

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

/**
 * `timeline` renders chat bubbles; `document` renders an email: the message header carries the
 * sender's address and attachments become a file list under the body.
 */
export type ThreadMessageLayout = "timeline" | "document";

/** A timeline item that also carries what the email document shows in its header. */
export type ThreadMessageItem = MessageTimelineItem & { address?: string };

function attachmentLabel({ name, size }: ThreadMessage["attachments"][number]): string {
  return size ? t("{p0} ({p1})", { p0: name, p1: formatAttachmentSize(size) }) : name;
}

/** Files under an email body: one row per file with its size, the rest as one line of names. */
function AttachmentList({
  chips,
  others,
}: {
  chips: readonly ThreadMessage["attachments"][number][];
  others: readonly ThreadMessage["attachments"][number][];
}) {
  const count = chips.length + others.length;
  return (
    <section className="flex min-w-0 flex-col gap-2" aria-label={t("Attachments")}>
      <Divider decorative />
      <Text as="p" size="caption" tone="secondary" weight="medium">
        {count === 1 ? t("1 attachment") : t("{p0} attachments", { p0: count })}
      </Text>
      {chips.length > 0 ? (
        <ul className="grid min-w-0 grid-cols-[repeat(auto-fill,minmax(min(100%,14rem),1fr))] gap-2">
          {chips.map((attachment, index) => (
            <li
              key={`${attachment.name}:${index}`}
              {...surfaceAttributes(
                { variant: "inset", radius: "row" },
                "flex min-w-0 items-center gap-2 px-3 py-2",
              )}
            >
              <File className="icon-sm shrink-0" strokeWidth={1.5} aria-hidden="true" />
              <Tooltip label={attachment.name} when="overflow" asChild>
                <Text as="span" size="secondary" tone="primary" truncate className="min-w-0 flex-1">
                  {attachment.name}
                </Text>
              </Tooltip>
              {attachment.size ? (
                <Text as="span" size="caption" tone="muted" className="shrink-0 tabular-nums">
                  {formatAttachmentSize(attachment.size)}
                </Text>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {others.length > 0 ? (
        <Text as="p" size="caption" tone="secondary" className="wrap-anywhere">
          {others.map(attachmentLabel).join(", ")}
        </Text>
      ) : null}
    </section>
  );
}

function comparableText(value: string): string {
  return value.replace(/[\t\r\n \u00a0]+/g, " ").trim();
}

/** The item, and how many of the `limit` controls it uses. */
function messageItem(
  message: ThreadMessage,
  onOpenLink: (url: string) => void,
  limit: number,
  layout: ThreadMessageLayout,
): { item: ThreadMessageItem; used: number } {
  const richBody =
    message.emailContent && projectEmailBody(message.emailContent, limit, onOpenLink);
  const plainText =
    richBody && comparableText(richBody.text) === comparableText(message.body) ? "" : message.body;
  const parts = splitMessageText(plainText, limit - (richBody?.links ?? 0));
  const links = parts.filter((part) => part.kind === "link").length + (richBody?.links ?? 0);
  const plainBody = plainText ? <MessageBody parts={parts} onOpenLink={onOpenLink} /> : null;
  const chips = message.attachments.slice(0, limit - links);
  const others = message.attachments.slice(chips.length);
  const item: ThreadMessageItem = {
    id: message.id,
    address: message.authorAddress,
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
    ) : plainBody ? (
      plainBody
    ) : layout === "timeline" ? (
      <Text as="span" size="caption" tone="muted">
        {message.attachments.length === 1
          ? t("Shared 1 attachment")
          : message.attachments.length > 1
            ? t("Shared {p0} attachments", { p0: message.attachments.length })
            : t("No preview")}
      </Text>
    ) : null,
    attachments:
      message.attachments.length === 0 ? undefined : layout === "document" ? (
        <AttachmentList chips={chips} others={others} />
      ) : (
        [
          ...chips.map((attachment, index) => (
            <Tooltip
              key={`${attachment.name}:${index}`}
              label={attachment.name}
              when="overflow"
              asChild
            >
              <Badge
                size="sm"
                tone="neutral"
                icon={<File className="icon-xs" strokeWidth={1.5} />}
                truncate
              >
                {attachmentLabel(attachment)}
              </Badge>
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
        ]
      ),
  };
  return { item, used: links + chips.length };
}

/**
 * Items for a conversation that keep their identity while nothing they show changed,
 * so a refresh or an opened earlier page rebuilds (link parts, attachment tooltips) only the
 * messages that are new or edited. The link handler and `locale` are the shared context: a
 * change to any of them (or to `layout`) rebuilds every item, and `locale` is not an input of the item itself (the
 * translated strings are).
 */
export function createThreadMessageProjection() {
  let context:
    | { onOpenLink: (url: string) => void; locale: string; layout: ThreadMessageLayout }
    | undefined;
  type Entry = {
    message: ThreadMessage;
    item: ThreadMessageItem;
    used: number;
    limit: number;
  };
  let cache = new Map<string, Entry>();
  return (
    messages: readonly ThreadMessage[],
    onOpenLink: (url: string) => void,
    locale: string,
    layout: ThreadMessageLayout = "timeline",
  ): ThreadMessageItem[] => {
    if (
      !context ||
      context.onOpenLink !== onOpenLink ||
      context.locale !== locale ||
      context.layout !== layout
    ) {
      cache = new Map();
    }
    context = { onOpenLink, locale, layout };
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
          : { message, limit, ...messageItem(message, onOpenLink, limit, layout) };
      cache.set(message.id, entry);
      left -= entry.used;
      return entry.item;
    });
    return newestFirst.reverse();
  };
}

/** First letter of a sender for the avatar; empty names show the avatar ground alone. */
function senderInitial(name: string): string {
  return Array.from(name.trim())[0]?.toLocaleUpperCase() ?? "";
}

/**
 * An email conversation read as a document: oldest to newest, each message a card with the
 * sender, their address and the full date in its header, then the body at a reading measure and
 * the files. A long thread mounts only the messages near the viewport of the nearest scroller.
 */
export function MailReader({
  items,
  label,
  onSizeChange,
}: {
  items: readonly ThreadMessageItem[];
  label: string;
  onSizeChange?: () => void;
}) {
  const { windowed, indexes, padStart, padEnd, attachList, measureRow, focus } = useTimelineWindow({
    keys: items.map((item) => item.id),
    onSizeChange,
  });
  return (
    <ol
      ref={attachList}
      className="mx-auto flex w-full max-w-4xl min-w-0 flex-col gap-3"
      aria-label={label}
      style={
        windowed
          ? { paddingBlockStart: padStart, paddingBlockEnd: padEnd, overflowAnchor: "none" }
          : undefined
      }
    >
      {(windowed ? indexes : items.map((_, index) => index)).map((index) => {
        const item = items[index];
        const sender = item.own ? t("You") : item.author || t("Unknown");
        const address = item.address && item.address !== item.author ? item.address : undefined;
        return (
          <li
            key={item.id}
            data-message-id={item.id}
            {...(windowed
              ? {
                  ref: measureRow,
                  "data-index": index,
                  "aria-posinset": index + 1,
                  "aria-setsize": items.length,
                  onFocusCapture: () => focus(item.id),
                  onBlurCapture: (event: FocusEvent<HTMLLIElement>) => {
                    if (!event.currentTarget.contains(event.relatedTarget as Node | null))
                      focus(null);
                  },
                }
              : {})}
          >
            <article
              aria-label={sender}
              {...surfaceAttributes(
                { variant: "card", frame: "card", radius: "card" },
                "flex min-w-0 flex-col gap-4 px-5 py-4",
              )}
            >
              <header className="flex min-w-0 items-center gap-3">
                <Avatar
                  size="lg"
                  tone={item.own ? "accent" : "neutral"}
                  fallback={senderInitial(item.own ? item.author || sender : sender)}
                />
                <div className="flex min-w-0 flex-1 flex-col">
                  <Tooltip label={sender} when="overflow" asChild>
                    <Text as="p" size="body" tone="primary" weight="semibold" truncate dir="auto">
                      {sender}
                    </Text>
                  </Tooltip>
                  {address ? (
                    <Tooltip label={address} when="overflow" asChild>
                      <Text as="p" size="caption" tone="secondary" truncate dir="ltr">
                        {address}
                      </Text>
                    </Tooltip>
                  ) : null}
                </div>
                <Text
                  as="span"
                  size="caption"
                  tone="secondary"
                  className="shrink-0 self-start whitespace-nowrap"
                >
                  <Timestamp value={item.time} format="auto" />
                </Text>
              </header>
              <Text
                as="div"
                size="body"
                tone="primary"
                leading="relaxed"
                className="max-w-prose min-w-0 wrap-anywhere"
                dir="auto"
              >
                {item.body}
              </Text>
              {item.attachments}
            </article>
          </li>
        );
      })}
    </ol>
  );
}
