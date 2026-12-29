import type { SocialJob } from "../../model/social";
import { t } from "../../../../shared/i18n";
import type { BadgeTone } from "../../../../shared/ui/Badge";
import { SocialStatusDot } from "../common/SocialStatusDot";
import type { StatusTextStatus } from "../common/StatusText";

/** Labels a scoped receipt without making one successful dispatch stand for every account. */
export function publishedReceiptLabel(
  state: ContentState,
  jobs: readonly SocialJob[],
  total: number,
): string {
  const sent = new Set(
    jobs
      .filter((job) => job.kind === "publish" && !job.followUp && job.status === "succeeded")
      .map((job) => job.accountId),
  );
  return sentCount(sent.size, total) ?? contentStateLabel(state);
}

export type ContentState =
  | Exclude<StatusTextStatus, "completed" | "blocked" | "undone">
  | "draft"
  | "paused"
  | "partial"
  | "unknown";

const TONES: Record<ContentState, BadgeTone> = {
  succeeded: "success",
  partial: "warning",
  unknown: "neutral",
  queued: "info",
  running: "accent",
  failed: "danger",
  review: "warning",
  needs_human: "warning",
  delivery: "warning",
  cancelled: "neutral",
  draft: "neutral",
  paused: "warning",
};

export function deliveryLabel(status: NonNullable<SocialJob["delivery"]>["status"]) {
  switch (status) {
    case "accepted":
      return t("Accepted");
    case "sent":
      return t("Sent");
    case "delivered":
      return t("Delivered");
    case "read":
      return t("Read (done)");
    case "failed":
      return t("Delivery failed");
  }
}

export function sentCount(sent: number, total: number) {
  return sent > 0 && sent < total ? t("{p0} of {p1} sent", { p0: sent, p1: total }) : undefined;
}

export function contentStateTone(state: ContentState): BadgeTone {
  return TONES[state];
}

export function contentStateLabel(state: ContentState): string {
  switch (state) {
    case "partial":
      return t("Partly sent");
    case "unknown":
      return t("Status unavailable");
    case "succeeded":
      return t("Sent");
    case "queued":
      return t("Scheduled");
    case "running":
      return t("Sending");
    case "failed":
      return t("Failed");
    case "review":
      return t("Needs review");
    case "cancelled":
      return t("Cancelled");
    case "delivery":
    case "needs_human":
      return t("Waiting for you");
    case "draft":
      return t("Draft");
    case "paused":
      return t("Paused");
  }
}

/** The state as a named dot; the word is its accessible name. A `late` scheduled post says so. */
export function ContentStateDot({ state, late = false }: { state: ContentState; late?: boolean }) {
  return late && state === "queued" ? (
    <SocialStatusDot tone="warning" label={t("Late")} />
  ) : (
    <SocialStatusDot tone={contentStateTone(state)} label={contentStateLabel(state)} />
  );
}
