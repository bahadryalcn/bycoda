import { useState } from "react";
import { truncateGraphemes } from "../../../../shared/lib/text/truncate";
import { formatDate, t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { InlineError } from "../../../../shared/ui/InlineError";
import type { SocialJob, SocialPlatform } from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import type { SocialScreenProps } from "../shell/screens";
import type { useReplyReview } from "../inbox/ReplyReview";
import { campaignFor, heldForApproval, resolveJobThread } from "./activityHistoryModel";

export function ActivityHistoryActions({
  job,
  client,
  accountName,
  platform,
  disabledReason,
  onNavigate,
  review,
}: {
  job: SocialJob;
  client: SocialClient;
  /** Absent until the accounts were read. */
  accountName?: string;
  platform?: SocialPlatform;
  /** Why no action can start now; unset while they can. */
  disabledReason?: string;
  onNavigate?: SocialScreenProps["onNavigate"];
  review: ReturnType<typeof useReplyReview>["open"];
}) {
  const [problem, setProblem] = useState(false);
  const [opening, setOpening] = useState(false);
  const campaignId = campaignFor(job);
  const held = heldForApproval(job);
  const context = [
    accountName,
    job.payload.instagramRecipientHandle,
    truncateGraphemes(job.payload.text || "", 72),
    formatDate(job.createdAt, { dateStyle: "medium", timeStyle: "short" }),
  ]
    .filter(Boolean)
    .join(" · ");
  const open = async () => {
    setOpening(true);
    setProblem(false);
    try {
      const threadId = await resolveJobThread(client, job);
      if (!threadId) {
        setProblem(true);
        return;
      }
      onNavigate?.("inbox", { threadId, accountId: job.accountId });
    } catch {
      setProblem(true);
    } finally {
      setOpening(false);
    }
  };
  const label = job.status === "review" ? t("Review") : t("Open");
  return (
    <>
      {campaignId && onNavigate ? (
        <Button
          size="sm"
          variant="secondary"
          aria-label={t("{p0} · {p1}", { p0: label, p1: context })}
          onClick={() =>
            onNavigate("posts", {
              view: "calendar",
              campaignId,
              accountId: job.accountId,
              ...(held ? { review: true } : {}),
            })
          }
        >
          {label}
        </Button>
      ) : null}
      {!campaignId && held ? (
        <Button
          size="sm"
          variant="secondary"
          disabled={!!disabledReason}
          disabledReason={disabledReason}
          aria-label={t("Review · {p0}", { p0: context })}
          onClick={() =>
            void review({ job, accountName: accountName ?? t("Unknown account"), platform })
          }
        >
          {t("Review")}
        </Button>
      ) : null}
      {!campaignId && onNavigate && (!held || job.draftId) ? (
        <Button
          variant="ghost"
          size="sm"
          loading={opening}
          disabled={!!disabledReason}
          disabledReason={disabledReason}
          aria-label={t("Open in Inbox · {p0}", { p0: context })}
          onClick={() => void open()}
        >
          {t("Open in Inbox")}
        </Button>
      ) : null}
      {problem ? (
        <InlineError>{t("This conversation could not be verified for this account.")}</InlineError>
      ) : null}
    </>
  );
}
