import { formatNumber, t } from "../../../shared/i18n";
import {
  REVIEW_GUIDE_NOTICE_PREFIX,
  type PullRequestRefreshSnapshot,
} from "../../../shared/model/host-contracts/pull-requests";
import { watchSummaryText } from "./watchSummary";

type Notice = PullRequestRefreshSnapshot["notices"][number];

/** At most this many system notifications for one stream update; a burst names the newest. */
export const WAKE_NOTICE_BURST = 3;

/**
 * The wake notices worth a notification: oldest first, without the session the owner is
 * looking at (its transcript already shows the wake), one per pull request link (the newest
 * says the most), and at most `WAKE_NOTICE_BURST`.
 */
export function noticesToNotify(
  notices: readonly Notice[],
  focusedSessionId: string | null | undefined,
): Notice[] {
  const newest = new Map<string, Notice>();
  for (const notice of [...notices].sort((a, b) => a.seq - b.seq)) {
    if (focusedSessionId && notice.sessionId === focusedSessionId) continue;
    const link = notice.notification.linkId;
    newest.delete(link);
    newest.set(link, notice);
  }
  return [...newest.values()].slice(-WAKE_NOTICE_BURST);
}

/** Title and body of a notification: `owner/repo #N` and the wake's summary in the app language. */
export function wakeNoticeText(notice: Notice): { title: string; body: string } {
  const { ref, linkId, outcome } = notice.notification;
  const title = `${ref.repo} #${ref.number}`;
  // A finished review guide run carries no watch events; name what happened instead.
  if (linkId.startsWith(REVIEW_GUIDE_NOTICE_PREFIX))
    return {
      title,
      body: outcome === "failed" ? t("Could not write the review guide") : t("Review guide ready"),
    };
  return { title, body: watchSummaryText(notice.notification, t, formatNumber) };
}
