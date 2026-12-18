import { t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { ClampText } from "../../../../shared/ui/ClampText";
import { Heading } from "../../../../shared/ui/Heading";
import { Surface, surfaceAttributes } from "../../../../shared/ui/Surface";
import { Timestamp } from "../../../../shared/ui/Timestamp";
import { EmptyHint } from "../common/EmptyHint";
import { PlatformMarks } from "../common/PlatformIcon";
import { ContentStateDot } from "../content/ContentStatus";
import type { SocialScreenProps } from "../shell/screens";
import type { OverviewNextPost } from "./overviewModel";

const MAX_NEXT_POSTS = 6;

export type OverviewNextPostsProps = {
  posts: readonly OverviewNextPost[];
  loaded: boolean;
  onNavigate: SocialScreenProps["onNavigate"];
};

/**
 * Upcoming multi-platform scheduled posts for the next 14 days, grouped into one row per post so
 * the owner can scan what goes out next and jump directly into the Post Inspector.
 */
export function OverviewNextPosts({ posts, loaded, onNavigate }: OverviewNextPostsProps) {
  const visible = posts.slice(0, MAX_NEXT_POSTS);

  return (
    <Surface
      as="section"
      variant="card"
      frame="card"
      radius="card"
      className="command-frame"
      aria-label={t("Next posts")}
    >
      <header className="command-frame-header">
        <Heading size="section">{t("Next posts")}</Heading>
        <Button variant="link" size="sm" onClick={() => onNavigate("content")}>
          {t("All posts")}
        </Button>
      </header>
      <div
        {...surfaceAttributes(
          { frame: "pane", edge: "block-start" },
          "command-frame-body command-overview-body",
        )}
      >
        {loaded && visible.length === 0 ? (
          <EmptyHint
            message={t("No posts scheduled in the next 14 days.")}
            action={{
              label: t("New post"),
              onClick: () => onNavigate("content", { openNew: true }),
            }}
          />
        ) : null}
        {visible.length > 0 ? (
          <ul className="command-overview-list">
            {visible.map((post, index) => (
              <li
                key={post.key}
                {...surfaceAttributes(
                  index ? { frame: "pane", edge: "block-start" } : {},
                  "command-overview-item",
                )}
              >
                <Button
                  variant="item"
                  layout="stacked"
                  fullWidth
                  align="start"
                  size="sm"
                  className="command-overview-row-btn"
                  onClick={() => onNavigate("content", { campaignId: post.campaignId })}
                >
                  <span className="command-post-row">
                    {post.thumbnailUrl ? (
                      <span
                        {...surfaceAttributes(
                          { variant: "inset", radius: "row" },
                          "command-post-thumb",
                        )}
                      >
                        <img src={post.thumbnailUrl} alt="" className="command-post-thumb-img" />
                      </span>
                    ) : null}
                    <span className="command-post-main">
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
                      <span className="command-post-meta">
                        <ContentStateDot state={post.state} />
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
            ))}
          </ul>
        ) : null}
      </div>
    </Surface>
  );
}
