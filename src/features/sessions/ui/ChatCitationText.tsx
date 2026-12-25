import { surfaceAttributes } from "../../../shared/ui/Surface";
import { Text } from "../../../shared/ui/Text";
import { InlineMessage } from "../../../shared/ui/InlineError";
import { Badge } from "../../../shared/ui/Badge";
import { useState } from "react";
import { useT } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { CopyButton } from "../../../shared/ui/CopyButton";
import {
  BlockQuote,
  FileScript,
  Globe,
  Info,
  MessageSquare,
  Smartphone,
  StickyNote,
  UsersRound,
  X,
} from "../../../shared/ui/icons";
import { Popover } from "../../../shared/ui/Popover";
import { copyMessage } from "../../../platform/tauri/clipboard";
import {
  chatCitationPreview,
  chatCitationToken,
  chipCitationLabel,
  fileCommentLabel,
  isChipCitation,
  type ChatCitation,
  type ComposerCitation,
  type FileCommentCitation,
  type ToolContextCitation,
} from "../model/chatCitation";
import { SkillTokenText } from "./SkillTokenText";
import { MailMentionChip } from "./MailMentionChip";
import { ServerMentionChip } from "./ServerMentionChip";
import { TerminalResultPill } from "./TerminalResult";
import { WorkItemMentionChip } from "./WorkItemMentionChip";
import { tokenLabel } from "../model/attachmentTokens";
import { findCitationTokens } from "../model/citationTokens";
import { highlightChatCitation } from "../model/chatCitationHighlight";
import styles from "./ChatCitationText.module.css";
import { scopedMentionParts } from "../model/composerMentionScopes";

/** Tracker tokens keep their lookup action. Crew and note tokens retain their source text. */
export function ScopedMentionText({ text }: { text: string }) {
  return scopedMentionParts(text).map((part, index) =>
    part.kind === "work-item" ? (
      <WorkItemMentionChip key={index} token={part.text} />
    ) : part.kind === "server" ? (
      <ServerMentionChip key={index} token={part.text} />
    ) : part.kind === "mail" ? (
      <MailMentionChip key={index} token={part.text} />
    ) : part.kind ? (
      <Badge
        key={index}
        size="xs"
        appearance="subtle"
        tone="accent"
        icon={part.kind === "crew" ? <UsersRound /> : <StickyNote />}
        data-scoped-mention={part.kind}
      >
        {part.text}
      </Badge>
    ) : (
      <SkillTokenText key={index} text={part.text} />
    ),
  );
}

/** An inline `[quoteN]` in sent text: click opens a comment or result, or jumps to the source. */
export function CitationTokenPill({
  token,
  citation,
}: {
  token: string;
  citation: ComposerCitation;
}) {
  return citation.terminal ? (
    <TerminalResultPill citation={citation} />
  ) : citation.tool ? (
    <ToolContextPill citation={citation} />
  ) : citation.file ? (
    <FileCommentPill citation={citation} />
  ) : (
    <ConversationCitationToken token={token} citation={citation} />
  );
}

function ToolContextPill({ citation }: { citation: ToolContextCitation }) {
  const t = useT();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const label = chipCitationLabel(citation);
  const { kind, detail } = citation.tool;
  const tone = kind === "logs" ? "warning" : "info";
  const Icon = kind === "device" ? Smartphone : kind === "browser" ? Globe : FileScript;
  return (
    <>
      <Button
        variant="link"
        layout="text"
        motion="none"
        type="button"
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={Boolean(anchor)}
        tooltip={detail}
        onClick={(event) => {
          event.stopPropagation();
          setAnchor(event.currentTarget);
        }}
      >
        <Text as="span" size="inherit" tone={tone}>
          <span
            {...surfaceAttributes(
              {
                radius: "control",
                tone: kind === "logs" ? "warning" : "info",
              },
              styles.token,
            )}
          >
            <Icon className={styles.tokenIcon} aria-hidden />
            {label}
          </span>
        </Text>
      </Button>
      {anchor ? (
        <Popover
          anchor={anchor}
          side="top"
          width={380}
          kind="dialog"
          aria-label={label}
          onDismiss={() => setAnchor(null)}
          flow="scroll"
        >
          <div className={styles.details}>
            {detail ? (
              <Text size="caption" tone="secondary" wrap="anywhere">
                {detail}
              </Text>
            ) : null}
            <blockquote className={styles.quote}>
              <Text size="caption" leading="relaxed">
                {citation.text}
              </Text>
            </blockquote>
            {citation.comment ? (
              <Text as="p" size="secondary" className={styles.comment}>
                {citation.comment}
              </Text>
            ) : null}
            <CopyButton
              variant="ghost"
              size="sm"
              label={t("Copy")}
              copiedLabel={t("Copied")}
              onCopy={() => copyMessage(citation.text)}
            />
          </div>
        </Popover>
      ) : null}
    </>
  );
}

function FileCommentPill({ citation }: { citation: FileCommentCitation }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const label = fileCommentLabel(citation.file);
  return (
    <>
      <Button
        variant="link"
        layout="text"
        motion="none"
        type="button"
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={Boolean(anchor)}
        onClick={(event) => {
          event.stopPropagation();
          setAnchor(event.currentTarget);
        }}
      >
        <Text as="span" size="inherit" tone="feature">
          <span className={styles.token}>
            <MessageSquare className={styles.tokenIcon} aria-hidden />
            {label}
          </span>
        </Text>
      </Button>
      {anchor ? (
        <Popover
          anchor={anchor}
          side="top"
          width={360}
          kind="dialog"
          aria-label={label}
          onDismiss={() => setAnchor(null)}
          flow="scroll"
        >
          <div className={styles.details}>
            <Text size="caption" tone="secondary" wrap="anywhere">
              {citation.file.path}
            </Text>
            <blockquote className={styles.quote}>
              <Text size="secondary">{citation.text}</Text>
            </blockquote>
            {citation.comment ? (
              <Text as="p" size="secondary" className={styles.comment}>
                {citation.comment}
              </Text>
            ) : null}
          </div>
        </Popover>
      ) : null}
    </>
  );
}

function ConversationCitationToken({ token, citation }: { token: string; citation: ChatCitation }) {
  const [unavailable, setUnavailable] = useState(false);
  return (
    <Button
      variant="link"
      layout="text"
      motion="none"
      type="button"
      aria-label={`${tokenLabel(token)}: ${citation.comment.trim() || citation.text}`}
      tooltip={citation.text}
      tooltipWide
      onPointerEnter={() => highlightChatCitation(citation)}
      onFocus={() => highlightChatCitation(citation)}
      onClick={(event) => {
        event.stopPropagation();
        setUnavailable(
          !highlightChatCitation(citation, {
            navigate: true,
            onUnavailable: () => setUnavailable(true),
          }),
        );
      }}
    >
      <Text as="span" size="inherit" tone={unavailable ? "secondary" : "accent"}>
        <span
          {...surfaceAttributes(
            {
              radius: "control",
              tone: unavailable ? "neutral" : "accent",
              ring: unavailable ? "tone-neutral" : "tone-accent",
            },
            styles.token,
          )}
          data-unavailable={unavailable || undefined}
        >
          <BlockQuote className={styles.tokenIcon} aria-hidden />
          {/* Brackets stay in the DOM so selecting and copying give the token back. */}
          <span className="sr-only">[</span>
          {tokenLabel(token)}
          <span className="sr-only">]</span>
        </span>
      </Text>
    </Button>
  );
}

function Citation({ citation, token }: { citation: ChatCitation; token?: string }) {
  const t = useT();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const label = citation.comment.trim() || citation.text;
  return (
    <div {...surfaceAttributes({ variant: "card", radius: "card" }, styles.item)}>
      <div className={styles.row}>
        <Button
          variant="link"
          size="sm"
          layout="text"
          motion="none"
          className={styles.source}
          aria-label={label}
          tooltip={citation.text}
          onPointerEnter={() => highlightChatCitation(citation)}
          onFocus={() => highlightChatCitation(citation)}
          onClick={(event) => {
            event.stopPropagation();
            setUnavailable(
              !highlightChatCitation(citation, {
                navigate: true,
                onUnavailable: () => setUnavailable(true),
              }),
            );
          }}
        >
          <BlockQuote className="icon-sm shrink-0" />
          {token ? (
            <Text as="span" size="inherit" tone="accent">
              <span
                {...surfaceAttributes(
                  { radius: "control", tone: "accent", ring: "tone-accent" },
                  styles.token,
                )}
              >
                {tokenLabel(token)}
              </span>
            </Text>
          ) : null}
          <Text size="inherit" tone="inherit" truncate className={styles.label}>
            {chatCitationPreview(citation)}
          </Text>
        </Button>
        <Button
          iconOnly
          label={t("Quoted reply")}
          variant="ghost"
          size="sm"
          aria-expanded={Boolean(anchor)}
          onClick={(event) => {
            event.stopPropagation();
            setAnchor(event.currentTarget);
          }}
        >
          <Info className="icon-sm" />
        </Button>
      </div>
      {unavailable ? (
        <InlineMessage tone="warning">
          {t("Source changed or unavailable. The saved quote is preserved.")}
          <span className={styles.excerpt}>{citation.text}</span>
        </InlineMessage>
      ) : null}
      {anchor ? (
        <Popover
          anchor={anchor}
          side="top"
          align="end"
          width={360}
          variant="panel"
          onDismiss={() => setAnchor(null)}
        >
          <div className={styles.details}>
            <div className={styles.header}>
              <strong>{t("Quoted reply")}</strong>
              <Button
                iconOnly
                label={t("Close")}
                variant="ghost"
                size="sm"
                onClick={() => setAnchor(null)}
              >
                <X className="icon-sm" />
              </Button>
            </div>
            <blockquote className={styles.quote}>
              <Text size="secondary" leading="inherit">
                {citation.text}
              </Text>
            </blockquote>
            {citation.comment ? (
              <Text
                as="p"
                size="secondary"
                tone="inherit"
                leading="inherit"
                className={styles.comment}
              >
                {citation.comment}
              </Text>
            ) : null}
            <CopyButton
              variant="ghost"
              size="sm"
              label={t("Copy quote")}
              copiedLabel={t("Quote copied")}
              onCopy={() => copyMessage(citation.text)}
            />
          </div>
        </Popover>
      ) : null}
    </div>
  );
}

/**
 * Sent-message references preserve a readable snapshot even when the source is gone.
 * A row names its `quoteN` token only when `text` mentions it, so older messages look unchanged.
 */
export function ChatCitationList({
  citations,
  text,
}: {
  citations: readonly ComposerCitation[];
  text: string;
}) {
  const used = new Set(findCitationTokens(text, citations.length).map((match) => match.index));
  if (!citations.some((citation, index) => !isChipCitation(citation) || !used.has(index)))
    return null;
  return (
    <div className={styles.list}>
      {citations.map((citation, index) =>
        isChipCitation(citation) ? (
          used.has(index) ? null : (
            <CitationTokenPill
              key={`${citation.id}:${index}`}
              token={chatCitationToken(index)}
              citation={citation}
            />
          )
        ) : (
          <Citation
            key={`${citation.id}:${index}`}
            citation={citation}
            token={used.has(index) ? chatCitationToken(index) : undefined}
          />
        ),
      )}
    </div>
  );
}
