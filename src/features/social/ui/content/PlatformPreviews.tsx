import type { ReactNode } from "react";
import { ClampText } from "../../../../shared/ui/ClampText";
import { Text } from "../../../../shared/ui/Text";
import { formatDate, t } from "../../../../shared/i18n";
import { wallClockNow } from "../../../../shared/lib/time/wallClock";
import { Button } from "../../../../shared/ui/Button";
import { Divider } from "../../../../shared/ui/Divider";
import { Surface } from "../../../../shared/ui/Surface";
import { EmptyState } from "../../../../shared/ui/EmptyState";
import { SocialAvatar } from "../common/SocialAvatar";
import type {
  CampaignVariant,
  SocialAccount,
  SocialPlatform,
  SocialPolicies,
} from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import { scheduledMs, type ContentDraft } from "./contentDraft";
import {
  characterCount,
  characterLimit,
  contentVariants,
  isInstagramStory,
  type Problem,
} from "./contentRules";
import { MediaThumb } from "./MediaThumb";

export type PlatformPreviewsProps = {
  /** Reads the picture of an uploaded file; without it an upload shows a file mark. */
  client?: SocialClient;
  accounts: SocialAccount[];
  /** The open channel; undefined previews every selected account. */
  channel?: string;
  draft: ContentDraft;
  /** When the post goes or went out; absent reads the time of the draft. */
  at?: number;
  policies?: SocialPolicies;
  problems: Problem[];
  /**
   * Set while the post is written: every chosen account keeps its card, and a card with answers
   * still open leads the owner to the first of them.
   */
  onComplete?: (problem: Problem) => void;
  /** An AI suggestion or its failure, on the card of the account it is for. */
  suggestion?: (account: SocialAccount) => ReactNode;
  /** What concerns every card, above them. */
  children?: ReactNode;
};

/** Lines a platform shows before its own "more" link. Platforms not listed show the whole text. */
const FOLDED_LINES: Partial<Record<SocialPlatform, number>> = {
  instagram: 2,
  facebook: 5,
  linkedin: 3,
  tiktok: 2,
  youtube: 2,
  pinterest: 2,
};

/** Platforms that put the picture or video above the text. */
const MEDIA_FIRST: ReadonlySet<SocialPlatform> = new Set([
  "instagram",
  "tiktok",
  "youtube",
  "snapchat",
  "pinterest",
]);

/** The post as each account will show it, with its length and what it still needs. */
export function PlatformPreviews({
  client,
  accounts,
  channel,
  draft,
  at,
  policies,
  problems,
  onComplete,
  suggestion,
  children,
}: PlatformPreviewsProps) {
  const variants = contentVariants({ draft, accounts, now: wallClockNow() });
  const shown = accounts.flatMap((account, index) =>
    !channel || account.id === channel ? [{ account, variant: variants[index]! }] : [],
  );
  const filled = onComplete ? shown : shown.filter(({ variant }) => hasPreview(variant));
  return (
    <section className="content-previews" aria-label={t("Previews")}>
      {children}
      {filled.length ? (
        filled.map(({ account, variant }) => (
          <ChannelPreview
            key={account.id}
            client={client}
            account={account}
            variant={variant}
            draft={draft}
            at={at}
            policies={policies}
            problems={problems.filter((problem) => problem.accountId === account.id)}
            onComplete={onComplete}
            suggestion={suggestion?.(account)}
          />
        ))
      ) : (
        <EmptyState
          size="inline"
          kind="empty"
          description={
            accounts.length
              ? t("Write the post or attach media to see it here.")
              : t("Choose an account to see its preview.")
          }
        />
      )}
    </section>
  );
}

function hasPreview(variant: CampaignVariant): boolean {
  return !!(
    variant.text ||
    variant.media.length ||
    variant.linkedinFormat ||
    variant.x ||
    variant.reddit?.title?.trim() ||
    variant.pinterest?.title?.trim()
  );
}

function PostText({ children, lines }: { children: string; lines?: number }) {
  const text = (
    <Text
      as="p"
      dir="auto"
      size="body"
      tone="inherit"
      leading="inherit"
      className="content-preview-text"
    >
      {children}
    </Text>
  );
  return lines ? <ClampText lines={lines}>{text}</ClampText> : text;
}

function Detail({ children }: { children: ReactNode }) {
  return (
    <Text as="p" size="caption" tone="muted" className="content-preview-text">
      {children}
    </Text>
  );
}

function hostOf(link: string): string {
  return URL.parse(link)?.hostname ?? link;
}

function ChannelPreview({
  client,
  account,
  variant,
  draft,
  at: publishAt,
  policies,
  problems,
  onComplete,
  suggestion,
}: {
  client?: SocialClient;
  account: SocialAccount;
  variant: CampaignVariant;
  draft: ContentDraft;
  at?: number;
  policies?: SocialPolicies;
  problems: Problem[];
  onComplete?: (problem: Problem) => void;
  suggestion?: ReactNode;
}) {
  const { text, link, media, x, reddit, linkedinFormat, firstComment } = variant;
  const reel = variant.facebook?.target === "reel";
  const limit = characterLimit(account, policies, {
    reel,
    hasMedia: media.length > 0,
    tiktokPhoto: variant.tiktok?.mediaType === "photo",
  });
  const count = characterCount(account, text, link, { reel, hasMedia: media.length > 0 });
  const over = limit !== undefined && count > limit;
  const facebookAt =
    variant.facebook && "scheduledPublishAt" in variant.facebook
      ? variant.facebook.scheduledPublishAt
      : undefined;
  const at = publishAt || (facebookAt ?? scheduledMs(draft));
  const open = problems.filter((problem) => problem.kind === "missing");
  const broken = problems.filter((problem) => problem.kind === "wrong");
  const redditTarget = reddit?.subreddits?.[0];
  const title =
    variant.youtube?.title ||
    reddit?.title ||
    variant.tiktok?.photoTitle ||
    variant.pinterest?.title;
  const head = (
    <header className="content-preview-head">
      <SocialAvatar name={account.name} platform={account.platform} size="md" />
      <span className="content-preview-names">
        <Text weight="medium" truncate>
          {account.name}
        </Text>
        <Text size="caption" tone="muted">
          {redditTarget
            ? /^u_/i.test(redditTarget)
              ? `u/${redditTarget.slice(2)}`
              : `r/${redditTarget}`
            : at === undefined
              ? t("Now")
              : Number.isFinite(at)
                ? formatDate(at, {
                    day: "numeric",
                    month: "short",
                    hour: "2-digit",
                    minute: "2-digit",
                  })
                : t("No time chosen")}
        </Text>
      </span>
    </header>
  );
  const attachments = media.length ? (
    <div className="content-preview-media" data-count={Math.min(media.length, 4)}>
      {media.slice(0, 4).map((item, index) => (
        <MediaThumb
          key={`${item.uploadId ?? item.url}:${index}`}
          client={client}
          media={item}
          className="content-preview-thumb"
        />
      ))}
      {media.length > 4 ? (
        <Text size="caption" tone="muted">
          {t("+{p0} more", { p0: media.length - 4 })}
        </Text>
      ) : null}
    </div>
  ) : null;
  const words = (
    <>
      {title?.trim() ? (
        <Text as="p" size="body" weight="medium" className="content-preview-text">
          {title.trim()}
        </Text>
      ) : null}
      {text ? <PostText lines={FOLDED_LINES[account.platform]}>{text}</PostText> : null}
    </>
  );
  // YouTube shows the channel under the video and its title; the others open with the author.
  const youtube = account.platform === "youtube";
  return (
    <Surface
      as="article"
      variant="card"
      padding="sm"
      className="content-preview"
      data-over={over || undefined}
    >
      {youtube ? null : head}
      {MEDIA_FIRST.has(account.platform) ? (
        <>
          {attachments}
          {words}
          {youtube ? head : null}
        </>
      ) : (
        <>
          {words}
          {attachments}
        </>
      )}
      {isInstagramStory(account, draft) && !text ? (
        <Detail>{t("Instagram publishes a Story without text.")}</Detail>
      ) : null}
      {x?.quotePostId ? (
        <Detail>
          {t("Quote post ID")} {x.quotePostId}
        </Detail>
      ) : null}
      {x?.communityId ? (
        <Detail>
          {t("Community ID")} {x.communityId}
        </Detail>
      ) : null}
      {x?.poll ? (
        <>
          <PostText>{x.poll.options.join("\n")}</PostText>
          <Detail>
            {t("Poll duration (minutes)")} {x.poll.durationMinutes}
          </Detail>
        </>
      ) : null}
      {x?.thread?.map((post, index) => (
        <div key={index}>
          <Detail>{t("Thread post {p0}", { p0: index + 2 })}</Detail>
          <PostText>{post}</PostText>
        </div>
      ))}
      {linkedinFormat?.kind === "poll" ? (
        <Text as="p" size="secondary" leading="inherit" tone="inherit">
          {[linkedinFormat.question, ...linkedinFormat.options].filter(Boolean).join(", ")}
        </Text>
      ) : null}
      {linkedinFormat?.kind === "article" ? (
        <Text as="p" size="secondary" leading="inherit" tone="inherit">
          {[linkedinFormat.title, linkedinFormat.source, linkedinFormat.description]
            .filter(Boolean)
            .join(", ")}
        </Text>
      ) : null}
      {link ? (
        <Surface variant="inset" padding="sm" className="content-preview-link">
          <Text size="caption" tone="muted" truncate>
            {hostOf(link)}
          </Text>
          <Text size="secondary" truncate>
            {link}
          </Text>
        </Surface>
      ) : null}
      {firstComment ? (
        <>
          <Divider decorative />
          <div className="content-preview-comment">
            <SocialAvatar name={account.name} size="sm" />
            <span className="content-preview-names">
              <Text size="caption" tone="muted">
                {t("First comment")}
              </Text>
              <PostText>{firstComment}</PostText>
            </span>
          </div>
        </>
      ) : null}
      {count || !onComplete ? (
        <Text
          as="p"
          size="caption"
          tone={over ? "danger" : "muted"}
          leading="inherit"
          className="content-preview-count"
        >
          {limit !== undefined
            ? t("{p0} of {p1} characters", { p0: count, p1: limit })
            : t("{p0} characters", { p0: count })}
        </Text>
      ) : null}
      {suggestion}
      {open.length && onComplete ? (
        <div className="content-preview-needs">
          <Text as="p" size="secondary" tone="secondary" className="content-preview-text">
            {t("Needs: {p0}", {
              p0: [...new Set(open.map((problem) => problem.need ?? problem.text))].join(", "),
            })}
          </Text>
          <Button
            variant="secondary"
            size="sm"
            aria-label={t("Complete {p0}", { p0: account.name })}
            onClick={() => onComplete(open[0]!)}
          >
            {t("Complete")}
          </Button>
        </div>
      ) : null}
      {broken.length ? (
        <Text
          as="ul"
          size="caption"
          tone="danger"
          leading="inherit"
          className="content-preview-problems"
        >
          {broken.map((problem) => (
            <li key={problem.text}>{problem.text}</li>
          ))}
        </Text>
      ) : null}
    </Surface>
  );
}
