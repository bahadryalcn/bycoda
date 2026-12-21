import { QueryClientContext } from "@tanstack/react-query";
import { useContext, type ReactNode } from "react";
import { useFormat, useT, type t as appT } from "../../../shared/i18n";
import type {
  PullRequestRef,
  PullRequestSnapshot,
} from "../../../shared/model/host-contracts/pull-requests";
import { Badge, StatusBadge, type BadgeStatus, type BadgeTone } from "../../../shared/ui/Badge";
import { usePullRequestSnapshot } from "../hooks/usePullRequestSnapshot";
import type { FormatNumber } from "../model/watchSummary";

type Translate = typeof appT;
type LiveStatus = {
  state: { label: string; tone: BadgeTone };
  checks?: { status: BadgeStatus; value: string; label: string };
};

/** What a chip says about a pull request: its state and, when it has checks, their outcome. */
export function prLiveStatus(
  snapshot: Pick<PullRequestSnapshot, "state" | "isDraft" | "checks">,
  t: Translate,
  formatNumber: FormatNumber,
): LiveStatus {
  const state =
    snapshot.state === "merged"
      ? { label: t("Merged"), tone: "accent" as const }
      : snapshot.state === "closed"
        ? { label: t("Closed"), tone: "danger" as const }
        : snapshot.isDraft
          ? { label: t("Draft"), tone: "neutral" as const }
          : { label: t("Open"), tone: "success" as const };
  const { checks } = snapshot;
  const ratio = `${formatNumber(checks.passed)}/${formatNumber(checks.total)}`;
  const counts = { p0: formatNumber(checks.passed), p1: formatNumber(checks.total) };
  if (checks.state === "failing")
    return {
      state,
      checks: {
        status: "failed",
        value: formatNumber(checks.failed),
        label: t("{p0} checks failed", { p0: formatNumber(checks.failed) }),
      },
    };
  if (checks.state === "pending")
    return {
      state,
      checks: { status: "running", value: ratio, label: t("{p0} of {p1} checks running", counts) },
    };
  if (checks.state === "passing")
    return {
      state,
      checks: { status: "done", value: ratio, label: t("{p0} of {p1} checks passed", counts) },
    };
  return { state };
}

type Props = {
  cwd: string | undefined;
  pullRequest: PullRequestRef;
  /** Shown until a snapshot is read, or instead of it when none can be. */
  fallback?: ReactNode;
};

function LiveStatusRead({ cwd, pullRequest, fallback = null }: Props) {
  const t = useT();
  const { formatNumber } = useFormat();
  const snapshot = usePullRequestSnapshot(cwd, pullRequest).data;
  if (!snapshot) return fallback;
  const status = prLiveStatus(snapshot, t, formatNumber);
  return (
    <span className="inline-flex shrink-0 items-center gap-1" data-pr-live-status>
      <Badge size="xs" tone={status.state.tone}>
        {status.state.label}
      </Badge>
      {status.checks ? (
        <StatusBadge size="xs" status={status.checks.status} data-pr-checks={status.checks.status}>
          <span aria-hidden>{status.checks.value}</span>
          <span className="sr-only">{status.checks.label}</span>
        </StatusBadge>
      ) : null}
      {snapshot.stale ? (
        <Badge size="xs" tone="warning" data-pr-stale="true">
          {t("Out of date")}
        </Badge>
      ) : null}
    </span>
  );
}

/**
 * A github.com pull request's live state and checks (`Open ✓ 22/22`, `✕ 2`, running), read from
 * the Host's shared snapshot and refreshed by its stream. Renders `fallback` until the snapshot
 * arrives, when the read fails, or where no query client is mounted.
 */
export function PrLiveStatus(props: Props) {
  // A surface rendered outside the app's query provider (a static preview) has nothing to read.
  if (!useContext(QueryClientContext)) return props.fallback ?? null;
  return <LiveStatusRead {...props} />;
}
