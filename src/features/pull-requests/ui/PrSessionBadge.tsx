import { useFormat, useT, type t as appT } from "../../../shared/i18n";
import type { ChecksSummary } from "../../../shared/model/host-contracts/pull-requests";
import type { SessionPullRequestSummary } from "../model/sessionBadge";
import type { FormatNumber } from "../model/watchSummary";
import { Text } from "../../../shared/ui/Text";
import {
  Check,
  Clock,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft,
  X,
} from "../../../shared/ui/icons";
import { prLiveStatus } from "./PrLiveStatus";

type Translate = typeof appT;

const NO_CHECKS: ChecksSummary = {
  state: "none",
  total: 0,
  running: 0,
  passed: 0,
  failed: 0,
  awaitingApproval: 0,
  requiredTotal: 0,
  failing: [],
};

function badgeStatus(
  pullRequest: SessionPullRequestSummary | undefined,
  t: Translate,
  formatNumber: FormatNumber,
) {
  if (!pullRequest?.state) return null;
  return prLiveStatus(
    {
      state: pullRequest.state,
      isDraft: !!pullRequest.isDraft,
      checks: pullRequest.checks ?? NO_CHECKS,
    },
    t,
    formatNumber,
  );
}

/**
 * The state and checks a session row badge says aloud (`Open, 22 of 22 checks passed`), for the
 * badge button's accessible name. Empty until the Host has read the pull request.
 */
export function prSessionBadgeLabel(
  pullRequest: SessionPullRequestSummary | undefined,
  t: Translate,
  formatNumber: FormatNumber,
): string {
  const status = badgeStatus(pullRequest, t, formatNumber);
  if (!status) return "";
  const base = status.checks ? `${status.state.label}, ${status.checks.label}` : status.state.label;
  return pullRequest?.stale ? `${base}, ${t("Out of date")}` : base;
}

const STATE_MARK = {
  open: { Icon: GitPullRequest, tone: "success" },
  draft: { Icon: GitPullRequestDraft, tone: "secondary" },
  merged: { Icon: GitMerge, tone: "accent" },
  closed: { Icon: GitPullRequestClosed, tone: "danger" },
} as const;

/**
 * Content of a session row's pull request badge: a state-toned pull request glyph, `#N`, and one
 * checks glyph (✓ passed, ✕ failed, clock while running). The row owns the button, its tooltip
 * and its accessible name (see `prSessionBadgeLabel`). Before the Host's first read it shows the
 * plain glyph and number.
 */
export function PrSessionBadge({
  number,
  pullRequest,
}: {
  number: number;
  pullRequest?: SessionPullRequestSummary;
}) {
  const t = useT();
  const { formatNumber } = useFormat();
  const status = badgeStatus(pullRequest, t, formatNumber);
  const mark = !pullRequest?.state
    ? null
    : STATE_MARK[pullRequest.state === "open" && pullRequest.isDraft ? "draft" : pullRequest.state];
  const Icon = mark?.Icon ?? GitPullRequest;
  const checks = status?.checks?.status;
  return (
    <Text
      as="span"
      size="inherit"
      tone={mark?.tone}
      className="flex items-center gap-0.5"
      data-pr-session-badge={pullRequest?.state ?? ""}
    >
      <Icon className="icon-xs shrink-0" strokeWidth={1.5} />
      <span>#{number}</span>
      {checks === "failed" ? (
        <X className="icon-xs shrink-0" tone="danger" strokeWidth={1.5} data-pr-checks="failed" />
      ) : checks === "running" ? (
        <Clock
          className="icon-xs shrink-0"
          tone="accent"
          strokeWidth={1.5}
          data-pr-checks="running"
        />
      ) : checks === "done" ? (
        <Check
          className="icon-xs shrink-0"
          tone="success"
          strokeWidth={1.5}
          data-pr-checks="done"
        />
      ) : null}
    </Text>
  );
}
