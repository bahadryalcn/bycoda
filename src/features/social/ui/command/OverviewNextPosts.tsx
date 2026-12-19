import { t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { ClampText } from "../../../../shared/ui/ClampText";
import { Heading } from "../../../../shared/ui/Heading";
import { Plus } from "../../../../shared/ui/icons";
import { Surface, surfaceAttributes } from "../../../../shared/ui/Surface";
import { Text } from "../../../../shared/ui/Text";
import { Timestamp } from "../../../../shared/ui/Timestamp";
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
          <div className="command-overview-empty flex flex-wrap items-center justify-between gap-(--ui-space-2) py-(--ui-space-1)">
            <Text size="secondary" tone="muted">
              {t("No posts scheduled in the next 14 days.")}
            </Text>
            <Button
              variant="secondary"
              size="sm"
              startIcon={<Plus className="icon-sm" aria-hidden />}
              onClick={() => onNavigate("content", { openNew: true })}
            >
              {t("New post")}
            </Button>
          </div>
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
