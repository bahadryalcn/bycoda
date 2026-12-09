import type { formatNumber as appFormatNumber, t as appT } from "../../../shared/i18n";
import type {
  PullRequestWakeNotification,
  WatchEvent,
} from "../../../shared/model/host-contracts/pull-requests";

type Translate = typeof appT;
/** Number formatting in the app language: `useFormat().formatNumber` in render, the module one elsewhere. */
export type FormatNumber = typeof appFormatNumber;
type RemarkItem = Extract<WatchEvent, { kind: "remarks" }>["items"][number];

function names(checks: readonly { name: string }[]): string {
  return checks.map((check) => check.name).join(", ");
}

function remark(item: RemarkItem, t: Translate): string {
  if (item.kind === "review") {
    if (item.reviewState === "approved") return t("@{p0} approved", { p0: item.author });
    if (item.reviewState === "changes-requested")
      return t("@{p0} requested changes", { p0: item.author });
    return t("@{p0} reviewed", { p0: item.author });
  }
  return t("@{p0} commented", { p0: item.author });
}

function eventText(event: WatchEvent, t: Translate, formatNumber: FormatNumber): string {
  switch (event.kind) {
    case "checks-failed":
      return t("checks failed · {p0}", { p0: names(event.failed) });
    case "checks-finished":
      return t("checks finished · failing {p0}", { p0: names(event.failing) });
    case "checks-passed":
      return event.required ? t("required checks passed") : t("checks passed");
    case "checks-awaiting-approval":
      return t("checks await approval");
    case "no-checks":
      return t("no checks for {p0} min", { p0: formatNumber(event.minutes) });
    case "conflicting":
      return t("merge conflicts");
    case "needs-rebase":
      return t("needs rebase");
    case "merge-queue-removed":
      return t("removed from merge queue");
    case "remarks": {
      const [first] = event.items;
      return event.items.length === 1 && first
        ? remark(first, t)
        : t("{p0} new comments", { p0: formatNumber(event.items.length) });
    }
    case "merged":
      return t("merged");
    case "closed":
      return t("closed");
    case "unreadable":
      return t("could not be read");
  }
}

/** A wake that reports a problem; its summary reads in the danger tone. */
export function watchWakeFailed(notification: Pick<PullRequestWakeNotification, "outcome">) {
  return notification.outcome === "failed";
}

/**
 * The one-line summary of a wake in the app language, e.g. `#1938: checks failed · web-tests, lint` or
 * `#1937: merged, stopped watching`. Built from the structured events, not the Host's English line.
 */
export function watchSummaryText(
  notification: Pick<PullRequestWakeNotification, "ref" | "events" | "stopped">,
  t: Translate,
  formatNumber: FormatNumber,
): string {
  const parts = notification.events.map((event) => eventText(event, t, formatNumber));
  const line = t("#{p0}: {p1}", {
    p0: notification.ref.number,
    p1: parts.length ? parts.join("; ") : t("updated"),
  });
  return notification.stopped ? t("{p0}, stopped watching", { p0: line }) : line;
}
