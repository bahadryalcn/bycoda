import type { SessionPullRequestLink } from "../../../shared/model/host-contracts/pull-requests";

/** Comment-only wakes after which the Host ends a watch (`COMMENT_WAKE_CAP` on the Host). */
const COMMENT_WAKE_CAP = 10;
const FINAL_EVENTS = new Set(["merged", "closed", "unreadable"]);

/**
 * Whether a link's watch keeps its session waiting (the composer's "Watching" line). The same
 * rule as the Host's `watchHolds`: a watch whose held wake ends it no longer holds; otherwise
 * `until: "merged"` holds until the end, `until: "checks"` while the first read or checks are
 * pending. The session row's `holding` flag carries the Host's own answer where a row is at hand.
 */
export function linkHolds(link: Pick<SessionPullRequestLink, "watch">): boolean {
  const watch = link.watch;
  if (!watch) return false;
  const pending = watch.pending;
  if (pending?.events.some((event) => FINAL_EVENTS.has(event.kind))) return false;
  if (pending && watch.commentWakes >= COMMENT_WAKE_CAP) return false;
  return watch.until === "merged" || watch.baseline !== "done" || watch.checksPending;
}
