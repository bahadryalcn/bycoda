import { t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { ClampText } from "../../../../shared/ui/ClampText";
import { Heading } from "../../../../shared/ui/Heading";
import { Surface, surfaceAttributes } from "../../../../shared/ui/Surface";
import { Text } from "../../../../shared/ui/Text";
import { Timestamp } from "../../../../shared/ui/Timestamp";
import { PlatformMarks } from "../common/PlatformIcon";
import { contentStateLabel, ContentStateDot } from "../content/ContentStatus";
import type { SocialScreenProps } from "../shell/screens";
import type { OverviewNextPost } from "./overviewModel";

const MAX_NEXT_POSTS = 6;

export type OverviewNextPostsProps = {
  more?: boolean;
  loadMore?: () => void;
  posts: readonly OverviewNextPost[];
  onNavigate: SocialScreenProps["onNavigate"];
};

/**
 * Upcoming scheduled posts for the next 14 days (starting from today so overdue/failed-today
 * posts stay visible). Quiet on ordinary queued rows; surfaces status text only for problems.
 */
export function OverviewNextPosts({ posts, onNavigate, more, loadMore }: OverviewNextPostsProps) {
  const visible = posts.slice(0, MAX_NEXT_POSTS);

  return (
    <Surface as="section" variant="card" frame="card" radius="card" aria-label={t("Next posts")}>
      <div className="overview-section">
        <header className="overview-section-header">
          <Heading size="section">{t("Next posts")}</Heading>
          <Button
            variant="link"
            size="sm"
            onClick={() => onNavigate("posts", { view: "calendar" })}
          >
            {t("All posts")}
          </Button>
        </header>
        {more ? (
          <Button variant="link" size="sm" onClick={loadMore}>
            {t("Partial results · Load more")}
          </Button>
        ) : null}
        {!visible.length && more ? null : !visible.length ? (
          <Text size="secondary" tone="muted">
            {t("No posts scheduled in the next 14 days.")}
          </Text>
        ) : (
          <ul className="overview-list">
            {visible.map((post) => {
              const needsAttention =
                post.state === "failed" || post.state === "review" || post.state === "needs_human";
              return (
                <li key={post.key} className="min-w-0">
                  <Button
                    variant="item"
                    layout="stacked"
                    fullWidth
                    align="start"
                    size="sm"
                    className="overview-post-btn"
                    onClick={() =>
                      onNavigate("posts", {
                        view: "calendar",
                        campaignId: post.campaignId,
                        at: post.scheduledAt,
                      })
                    }
                  >
                    <span className="flex w-full min-w-0 items-center gap-2.5">
                      {post.thumbnailUrl ? (
                        <span
                          {...surfaceAttributes(
                            { variant: "inset", radius: "row" },
                            "size-10 flex-none overflow-hidden",
                          )}
                        >
                          <img
                            src={post.thumbnailUrl}
                            alt=""
                            className="block size-full object-cover"
                          />
                        </span>
                      ) : null}
                      <span className="flex min-w-0 flex-auto flex-col gap-1">
                        <ClampText
                          as="span"
                          lines={1}
                          expandable={false}
                          size="secondary"
                          tone="primary"
                          weight="medium"
                          leading="inherit"
                        >
                          {post.caption}
                        </ClampText>
                        <span className="flex min-w-0 flex-wrap items-center gap-2">
                          <ContentStateDot state={post.state} />
                          {needsAttention ? (
                            <Text
                              size="caption"
                              tone={post.state === "failed" ? "danger" : "warning"}
                            >
                              {contentStateLabel(post.state)}
                            </Text>
                          ) : null}
                          <Timestamp
                            value={post.scheduledAt}
                            format="auto"
                            size="caption"
                            tone="muted"
                          />
                          {post.platforms.length > 0 ? (
                            <PlatformMarks platforms={post.platforms} size="xs" />
                          ) : null}
                        </span>
                      </span>
                    </span>
                  </Button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </Surface>
  );
}
