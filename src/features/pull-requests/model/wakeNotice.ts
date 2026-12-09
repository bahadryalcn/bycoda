import type { PullRequestRefreshSnapshot } from "../../../shared/model/host-contracts/pull-requests";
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
  const { ref } = notice.notification;
  return { title: `${ref.repo} #${ref.number}`, body: watchSummaryText(notice.notification) };
}
