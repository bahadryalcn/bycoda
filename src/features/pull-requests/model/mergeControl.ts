import type {
  MergeMethod,
  PullRequestAction,
  PullRequestDetail,
} from "../../../shared/model/host-contracts/pull-requests";

/** Why the primary control cannot do its job yet; the UI shows it as the button description. */
export type MergeBlocker =
  | "conflicts"
  | "draft"
  | "checks-failing"
  | "checks-pending"
  | "changes-requested"
  | "review-required"
  | "behind"
  | "checking"
  | "blocked"
  | "merge-queue"
  | "no-permission"
  | "no-method"
  | "unsupported";

export type MergeControlKind =
  | "resolve-conflicts"
  | "ready"
  | "merge"
  | "enable-auto-merge"
  | "disable-auto-merge"
  | "queued"
  | "merged"
  | "closed";

export type MergeControl = {
  kind: MergeControlKind;
  /** The `pullRequests.action` the primary button sends; null when it opens something else
   * (resolve conflicts asks the session) or does nothing (merged, closed, queued). */
  action: PullRequestAction | null;
  method?: MergeMethod;
  enabled: boolean;
  blocker: MergeBlocker | null;
};

type Input = Pick<
  PullRequestDetail,
  | "state"
  | "isDraft"
  | "mergeability"
  | "mergeState"
  | "reviewDecision"
  | "checks"
  | "autoMerge"
  | "inMergeQueue"
  | "mergeMethods"
  | "autoMergeAllowed"
  | "viewer"
  | "capabilities"
>;

/** Merge states GitHub would merge now. `unstable` means only advisory checks fail. */
const MERGEABLE = new Set<PullRequestDetail["mergeState"]>(["clean", "unstable", "has-hooks"]);

/** What keeps a `blocked` or `behind` pull request from merging, most actionable first. */
function waitReason(detail: Input): MergeBlocker {
  if (detail.reviewDecision === "changes-requested") return "changes-requested";
  if (detail.checks.state === "failing") return "checks-failing";
  if (detail.mergeState === "behind") return "behind";
  if (detail.checks.state === "pending") return "checks-pending";
  if (detail.reviewDecision === "review-required") return "review-required";
  return "blocked";
}

/** Reasons auto-merge resolves by itself; failures and requested changes need a person. */
const AUTO_MERGE_WAITS = new Set<MergeBlocker>([
  "checks-pending",
  "review-required",
  "behind",
  "blocked",
]);

/**
 * The single primary control of a pull request, in the order the panel offers them: resolve
 * conflicts, ready for review, merge, enable auto-merge, then the finished states. `preferred`
 * is the method the owner used last; the repository's first allowed method stands in otherwise.
 */
export function resolveMergeControl(detail: Input, preferred?: MergeMethod): MergeControl {
  if (detail.state === "merged")
    return { kind: "merged", action: null, enabled: false, blocker: null };
  if (detail.state === "closed")
    return { kind: "closed", action: null, enabled: false, blocker: null };
  if (detail.mergeability === "conflicting" || detail.mergeState === "dirty")
    return { kind: "resolve-conflicts", action: null, enabled: true, blocker: "conflicts" };
  if (detail.isDraft)
    return {
      kind: "ready",
      action: "ready",
      enabled: detail.viewer.canUpdate && detail.capabilities.draft,
      blocker: !detail.capabilities.draft
        ? "unsupported"
        : detail.viewer.canUpdate
          ? "draft"
          : "no-permission",
    };
  const method =
    preferred && detail.mergeMethods.includes(preferred) ? preferred : detail.mergeMethods[0];
  const merge = (blocker: MergeBlocker | null): MergeControl => ({
    kind: "merge",
    action: "merge",
    ...(method ? { method } : {}),
    enabled: blocker === null,
    blocker,
  });
  if (detail.inMergeQueue)
    return { kind: "queued", action: null, enabled: false, blocker: "merge-queue" };
  if (detail.autoMerge)
    return {
      kind: "disable-auto-merge",
      action: "disable-auto-merge",
      method: detail.autoMerge.method,
      enabled: detail.capabilities.autoMerge && detail.viewer.canMerge,
      blocker: waitReason(detail),
    };
  if (!detail.capabilities.merge) return merge("unsupported");
  if (!detail.viewer.canMerge) return merge("no-permission");
  if (!method) return merge("no-method");
  if (MERGEABLE.has(detail.mergeState)) return merge(null);
  if (detail.mergeState === "unknown" || detail.mergeability === "unknown")
    return merge("checking");
  const reason = waitReason(detail);
  if (detail.autoMergeAllowed && detail.capabilities.autoMerge && AUTO_MERGE_WAITS.has(reason))
    return {
      kind: "enable-auto-merge",
      action: "enable-auto-merge",
      method,
      enabled: true,
      blocker: reason,
    };
  return merge(reason);
}
