import { useState } from "react";
import { openExternal } from "../../../../platform/tauri/openExternal";
import { t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { Checkbox } from "../../../../shared/ui/Checkbox";
import { CopyButton } from "../../../../shared/ui/CopyButton";
import { InlineError } from "../../../../shared/ui/InlineError";
import { surfaceAttributes } from "../../../../shared/ui/Surface";
import { Text } from "../../../../shared/ui/Text";
import type { SocialCommentDestination, SocialPlatform } from "../../model/social";
import { channelName } from "../common/PlatformIcon";

export function postCheckReason(post: SocialCommentDestination) {
  if (post.text?.trim()) return;
  return post.url
    ? t("Open the post before approving.")
    : t("Confirm you checked this post before approving.");
}

export function CommentDestination({
  post,
  platform,
  checked,
  onCheck,
}: {
  post: SocialCommentDestination;
  platform?: SocialPlatform;
  checked: boolean;
  onCheck: (value: boolean) => void;
}) {
  const [failed, setFailed] = useState(false);
  const [opening, setOpening] = useState(false);
  const open = async () => {
    if (!post.url) return;
    setOpening(true);
    setFailed(false);
    try {
      await openExternal(post.url);
      onCheck(true);
    } catch {
      setFailed(true);
    } finally {
      setOpening(false);
    }
  };
  return (
    <blockquote
      {...surfaceAttributes(
        { frame: "pane", edge: "inline-start" },
        "m-0 flex min-w-0 flex-col items-start gap-2 ps-3",
      )}
    >
      <Text weight="medium">
        {post.author ? t("Original post by {p0}", { p0: post.author }) : t("Original post")}
        {platform ? " · " + channelName(platform) : null}
        {post.media ? " · " + (post.media === "image" ? t("Image") : t("Video")) : null}
      </Text>
      {post.text?.trim() ? (
        <Text as="p" className="whitespace-pre-wrap">
          {post.text}
        </Text>
      ) : null}
      {post.url ? (
        <>
          <Text size="secondary" tone="secondary" className="select-text">
            {post.url}
          </Text>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="secondary" size="sm" loading={opening} onClick={() => void open()}>
              {checked ? t("Open again") : t("Open post")}
            </Button>
            {!checked && !failed && postCheckReason(post) ? (
              <Text size="secondary" tone="muted">
                {postCheckReason(post)}
              </Text>
            ) : null}
          </div>
          {failed ? <InlineError>{t("Could not open the post. Try again.")}</InlineError> : null}
        </>
      ) : (
        <>
          <Text size="secondary" tone="secondary">
            {t("No direct link is available for this post.")}
          </Text>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <Text className="select-text whitespace-pre-wrap">{post.postId}</Text>
            <CopyButton text={post.postId} label={t("Copy post ID")} size="sm" />
          </div>
          {postCheckReason(post) ? (
            <Checkbox
              label={t("I checked this post")}
              checked={checked}
              onChange={(e) => onCheck(e.currentTarget.checked)}
            />
          ) : null}
        </>
      )}
    </blockquote>
  );
}
