import { useEffect, useState } from "react";
import { isExternalUrl, openExternal } from "../../../../platform/tauri/openExternal";
import { t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { EmptyState } from "../../../../shared/ui/EmptyState";
import { ExternalLink, RefreshCw } from "../../../../shared/ui/icons";
import { InlineError } from "../../../../shared/ui/InlineError";
import { SectionLabel } from "../../../../shared/ui/SectionLabel";
import { Skeleton } from "../../../../shared/ui/Skeleton";
import { SkeletonList } from "../../../../shared/ui/SkeletonList";
import { Surface } from "../../../../shared/ui/Surface";
import { Text } from "../../../../shared/ui/Text";
import { Timestamp } from "../../../../shared/ui/Timestamp";
import type { SocialInbound } from "../../../../integrations/social/adapter";
import { presentRemoteError } from "../../../connections/public/remoteFailure";
import type { Capability, SocialAccount, SocialPlatform } from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import { PlatformMark } from "../common/PlatformIcon";
import type { SocialScreenProps } from "../shell/screens";

export type MentionsListProps = {
  client: SocialClient;
  accounts: readonly SocialAccount[];
  capabilities?: Record<string, Capability[]>;
  accountId?: string;
  query?: string;
  onNavigate: SocialScreenProps["onNavigate"];
};

type MentionSource = {
  accountId: string;
  accountName: string;
  platform: SocialPlatform;
  action: "instagram.mentions" | "facebook.mentions.list" | "tiktok.mentions.list";
};

type NormalizedMention = {
  id: string;
  accountId: string;
  accountName: string;
  platform: SocialPlatform;
  author: string;
  text: string;
  at?: number;
  url?: string;
};

type InstagramMentionsResponse = {
  mentions?: {
    mediaId?: string;
    commentId?: string;
    at?: number;
    username?: string;
    author?: string;
    text?: string;
    caption?: string;
    url?: string;
    permalink?: string;
  }[];
};

type FacebookMentionsResponse = {
  posts?: {
    id?: string;
    text?: string;
    message?: string;
    at?: number;
    url?: string;
    permalink_url?: string;
    author?: string;
    from?: { name?: string };
  }[];
};

type TikTokMentionsResponse = {
  comments?: {
    id?: string;
    postId?: string;
    text?: string;
    author?: string;
    username?: string;
    at?: number;
    url?: string;
  }[];
  events?: (SocialInbound & { url?: string })[];
};

function hasAvailableCapability(
  capabilities: Record<string, Capability[]> | undefined,
  accountId: string,
  operation: Capability["operation"],
): boolean {
  return (
    capabilities?.[accountId]?.some(
      (capability) => capability.operation === operation && capability.status === "available",
    ) === true
  );
}

function eligibleMentionSources(
  accounts: readonly SocialAccount[],
  capabilities: Record<string, Capability[]> | undefined,
): MentionSource[] {
  const sources: MentionSource[] = [];
  for (const account of accounts) {
    if (!account.connected) continue;
    if (
      account.platform === "instagram" &&
      account.connection !== "browser" &&
      hasAvailableCapability(capabilities, account.id, "webhook")
    ) {
      sources.push({
        accountId: account.id,
        accountName: account.name,
        platform: account.platform,
        action: "instagram.mentions",
      });
    } else if (
      account.platform === "facebook" &&
      account.accountType === "page" &&
      account.connection !== "browser" &&
      hasAvailableCapability(capabilities, account.id, "mentions.read")
    ) {
      sources.push({
        accountId: account.id,
        accountName: account.name,
        platform: account.platform,
        action: "facebook.mentions.list",
      });
    } else if (account.platform === "tiktok") {
      sources.push({
        accountId: account.id,
        accountName: account.name,
        platform: account.platform,
        action: "tiktok.mentions.list",
      });
    }
  }
  return sources;
}

function safeExternalUrl(raw: unknown): string | undefined {
  if (typeof raw !== "string" || !raw.trim()) return undefined;
  return isExternalUrl(raw) ? raw : undefined;
}

function formatHandle(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "";
  return trimmed.startsWith("@") ? trimmed : `@${trimmed}`;
}

function normalizeMentions(source: MentionSource, payload: unknown): NormalizedMention[] {
  if (!payload || typeof payload !== "object") return [];
  const { accountId, accountName, platform, action } = source;

  if (action === "instagram.mentions") {
    const data = payload as InstagramMentionsResponse;
    return (data.mentions ?? []).map((entry, index) => {
      const idPart = entry.commentId ?? entry.mediaId ?? String(index);
      const author =
        (entry.username ? formatHandle(entry.username) : undefined) ||
        entry.author?.trim() ||
        (entry.commentId ? t("Mention in a comment") : t("Mention in a post"));
      const text =
        entry.text?.trim() ||
        entry.caption?.trim() ||
        (entry.commentId
          ? t("Mentioned in comment {p0}", { p0: entry.commentId })
          : entry.mediaId
            ? t("Mentioned in post {p0}", { p0: entry.mediaId })
            : t("Instagram mention"));
      return {
        id: `ig:${accountId}:${idPart}:${entry.at ?? index}`,
        accountId,
        accountName,
        platform,
        author,
        text,
        at: typeof entry.at === "number" && Number.isFinite(entry.at) ? entry.at : undefined,
        url: safeExternalUrl(entry.url ?? entry.permalink),
      };
    });
  }

  if (action === "facebook.mentions.list") {
    const data = payload as FacebookMentionsResponse;
    return (data.posts ?? []).map((post, index) => {
      const idPart = post.id ?? String(index);
      const author = post.author?.trim() || post.from?.name?.trim() || t("Facebook mention");
      const text = post.text?.trim() || post.message?.trim() || idPart;
      return {
        id: `fb:${accountId}:${idPart}`,
        accountId,
        accountName,
        platform,
        author,
        text,
        at: typeof post.at === "number" && Number.isFinite(post.at) ? post.at : undefined,
        url: safeExternalUrl(post.url ?? post.permalink_url),
      };
    });
  }

  const data = payload as TikTokMentionsResponse;
  const fromComments: NormalizedMention[] = (data.comments ?? []).map((comment, index) => {
    const idPart = comment.id ?? String(index);
    const author =
      comment.author?.trim() ||
      (comment.username ? formatHandle(comment.username) : undefined) ||
      t("TikTok mention");
    return {
      id: `tt:${accountId}:comment:${idPart}`,
      accountId,
      accountName,
      platform,
      author,
      text: comment.text?.trim() || idPart,
      at: typeof comment.at === "number" && Number.isFinite(comment.at) ? comment.at : undefined,
      url: safeExternalUrl(comment.url),
    };
  });
  const fromEvents: NormalizedMention[] = (data.events ?? []).map((event, index) => ({
    id: `tt:${accountId}:event:${event.eventId || index}`,
    accountId,
    accountName,
    platform,
    author: event.contactName?.trim() || t("TikTok mention"),
    text: event.text?.trim() || event.eventId,
    at: typeof event.at === "number" && Number.isFinite(event.at) ? event.at : undefined,
    url: safeExternalUrl(event.url),
  }));
  return [...fromComments, ...fromEvents];
}

/**
 * Unified list of brand mentions fetched lazily across connected Instagram, Facebook Page,
 * and TikTok accounts when the owner switches to the Mentions tab.
 */
export function MentionsList({
  client,
  accounts,
  capabilities,
  accountId = "",
  query = "",
  onNavigate,
}: MentionsListProps) {
  const [mentions, setMentions] = useState<NormalizedMention[]>([]);
  const [loading, setLoading] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState<{ title: string; details?: string }>();

  const sources = eligibleMentionSources(accounts, capabilities);
  const scopedSources = accountId
    ? sources.filter((source) => source.accountId === accountId)
    : sources;
  const serializedSources = JSON.stringify(scopedSources);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Fetches mentions from eligible connected accounts only while the Mentions tab is mounted; `alive` ignores settled results after unmount or refresh.
  useEffect(() => {
    const activeSources = JSON.parse(serializedSources) as MentionSource[];
    if (activeSources.length === 0) {
      setMentions([]);
      setError(undefined);
      setLoading(false);
      return;
    }
    let alive = true;
    setLoading(true);
    setError(undefined);
    void Promise.allSettled(
      activeSources.map(async (source) => ({
        source,
        payload: await client.request(source.action, { accountId: source.accountId }),
      })),
    ).then((results) => {
      if (!alive) return;
      const collected: NormalizedMention[] = [];
      const failedNames: string[] = [];
      let firstDetail: string | undefined;

      for (let index = 0; index < results.length; index += 1) {
        const result = results[index];
        const source = activeSources[index];
        if (result.status === "fulfilled") {
          collected.push(...normalizeMentions(result.value.source, result.value.payload));
        } else {
          failedNames.push(source.accountName);
          firstDetail ??= presentRemoteError(result.reason, { explicit: true });
        }
      }

      collected.sort((left, right) => (right.at ?? -1) - (left.at ?? -1));
      setMentions(collected);
      if (failedNames.length > 0) {
        setError({
          title: t("Some mentions could not be loaded: {p0}", { p0: failedNames.join(", ") }),
          details: firstDetail,
        });
      }
      setLoading(false);
    });
    return () => {
      alive = false;
    };
  }, [attempt, client, serializedSources]);

  const needle = query.trim().toLocaleLowerCase();
  const visibleMentions = needle
    ? mentions.filter(
        (entry) =>
          entry.author.toLocaleLowerCase().includes(needle) ||
          entry.text.toLocaleLowerCase().includes(needle) ||
          entry.accountName.toLocaleLowerCase().includes(needle),
      )
    : mentions;

  const reload = () => setAttempt((value) => value + 1);

  return (
    <div className="flex min-h-0 min-w-0 flex-auto flex-col gap-(--space-2)">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-(--space-2)">
        <SectionLabel count={visibleMentions.length || undefined}>{t("Mentions")}</SectionLabel>
        {scopedSources.length > 0 ? (
          <Button
            variant="secondary"
            size="sm"
            startIcon={<RefreshCw className="icon-sm" aria-hidden />}
            loading={loading && mentions.length > 0}
            disabled={loading}
            onClick={reload}
          >
            {t("Refresh")}
          </Button>
        ) : null}
      </div>

      {error ? (
        <InlineError
          details={error.details}
          retry={{ label: t("Try again"), pending: loading, onRetry: reload }}
        >
          {error.title}
        </InlineError>
      ) : null}

      {loading && mentions.length === 0 ? (
        <Skeleton
          label={t("Loading mentions…")}
          placeholder={
            <SkeletonList leading="avatar" lines={2} rows={5} trailing="text" seed={14} />
          }
        />
      ) : scopedSources.length === 0 ? (
        <EmptyState
          kind="empty"
          context="panel"
          illustration="connect-computer"
          title={t("No mention sources connected")}
          description={t(
            "Connect an Instagram Business account with webhooks, a Facebook Page with mention access, or a TikTok account to see mentions here.",
          )}
          action={{ label: t("Manage accounts"), onClick: () => onNavigate("accounts") }}
        />
      ) : visibleMentions.length === 0 && !error ? (
        needle ? (
          <EmptyState
            kind="filtered"
            context="panel"
            description={t("No mentions match these filters.")}
          />
        ) : (
          <EmptyState
            kind="empty"
            context="panel"
            illustration="chat-empty"
            title={t("No mentions yet")}
            description={t(
              "Mentions from connected Instagram, Facebook, and TikTok accounts appear here.",
            )}
          />
        )
      ) : visibleMentions.length > 0 ? (
        <div className="flex min-w-0 flex-auto flex-col gap-(--space-2) overflow-y-auto">
          {visibleMentions.map((mention) => (
            <Surface key={mention.id} variant="card" padding="sm">
              <div className="flex min-w-0 flex-col gap-(--space-1)">
                <div className="flex min-w-0 flex-wrap items-center justify-between gap-(--space-2)">
                  <div className="inline-flex min-w-0 flex-wrap items-center gap-(--space-2)">
                    <PlatformMark platform={mention.platform} size="sm" tooltip />
                    <Text as="span" size="secondary" weight="medium" tone="primary" truncate>
                      {mention.author}
                    </Text>
                    <Text as="span" size="caption" tone="muted" truncate>
                      {mention.accountName}
                    </Text>
                  </div>
                  <div className="inline-flex min-w-0 flex-wrap items-center gap-(--space-2)">
                    {mention.at !== undefined ? (
                      <Timestamp value={mention.at} format="relative" size="caption" tone="muted" />
                    ) : null}
                    {mention.url ? (
                      <Button
                        variant="ghost"
                        size="xs"
                        endIcon={<ExternalLink className="icon-xs" aria-hidden />}
                        onClick={() => void openExternal(mention.url!).catch(() => undefined)}
                      >
                        {t("Open")}
                      </Button>
                    ) : null}
                  </div>
                </div>
                <Text as="p" size="secondary" tone="primary" leading="snug">
                  {mention.text}
                </Text>
              </div>
            </Surface>
          ))}
        </div>
      ) : null}
    </div>
  );
}
