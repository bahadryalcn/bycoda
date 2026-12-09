import type {
  PullRequestCheck,
  PullRequestCheckStatus,
  PullRequestDetail,
  PullRequestsResult,
} from "../../../shared/model/host-contracts/pull-requests";
import { pullRequestErrorMessage } from "./prErrors";

/**
 * The shapes the inbox checks list renders (`GithubPrChecks` and `GithubPrChecksView` in
 * `inbox/model/githubPrChecks.ts`). They are restated here because this feature never imports
 * inbox; TypeScript checks the match where inbox passes these values on.
 */
export type ChecksViewState =
  | "pass"
  | "fail"
  | "pending"
  | "approval"
  | "skipping"
  | "cancel"
  | "unknown";
export type ChecksViewCheck = {
  provider: "github";
  name: string;
  workflow: string;
  state: ChecksViewState;
  url: string | null;
  startedAt: string | null;
  completedAt: string | null;
  /** The Host's check id, for `pullRequests.checkLog` and `checksRerun`. */
  checkId: string;
  /** A GitHub Actions job on a provider with `checkLogs`: `pullRequests.checkLog` reads it. */
  hasLog: boolean;
  required: boolean;
};
export type ChecksViewChecks = { provider: "github"; headOid: string; checks: ChecksViewCheck[] };
export type ChecksView = {
  provider: "github";
  checks: ChecksViewChecks | null;
  loading: boolean;
  refreshing: boolean;
  error: string | null;
  stale: boolean;
  refresh: () => void;
};
export type CheckDetailsView = {
  log?: string;
  steps: {
    name: string;
    state: ChecksViewState;
    startedAt: string | null;
    completedAt: string | null;
  }[];
  annotations: { path: string; line: number; message: string; level: string }[];
  notice: string | null;
};

/**
 * Buckets as the GitHub CLI groups them, plus `approval` for a run that waits for a maintainer to
 * approve its workflows (`action-required`): it is not running, the owner has to act.
 */
const STATES: Record<PullRequestCheckStatus, ChecksViewState> = {
  pending: "pending",
  running: "pending",
  "action-required": "approval",
  success: "pass",
  failure: "fail",
  cancelled: "cancel",
  skipped: "skipping",
  neutral: "skipping",
};

export function checkViewState(status: PullRequestCheckStatus): ChecksViewState {
  return STATES[status];
}

function viewCheck(check: PullRequestCheck, checkLogs: boolean): ChecksViewCheck {
  return {
    provider: "github",
    name: check.name,
    workflow: check.workflow ?? "",
    state: STATES[check.status],
    url: check.url ?? null,
    startedAt: check.startedAt ?? null,
    completedAt: check.completedAt ?? null,
    checkId: check.id,
    hasLog: checkLogs && check.jobId !== undefined,
    required: check.required,
  };
}

/** The Host's head and check runs as one list; both come from one read, so heads never mix. */
export function checksFromDetail(detail: PullRequestDetail): ChecksViewChecks {
  const checkLogs = detail.capabilities.checkLogs;
  return {
    provider: "github",
    headOid: detail.headSha,
    checks: detail.checkRuns.map((check) => viewCheck(check, checkLogs)),
  };
}

/** A detail query's state as the checks list's view. */
export function pullRequestChecksView(input: {
  detail: PullRequestDetail | undefined;
  isFetching: boolean;
  error: unknown;
  refresh: () => void;
  translate?: Parameters<typeof pullRequestErrorMessage>[1];
}): ChecksView {
  const { detail, isFetching, error } = input;
  const checks = detail ? checksFromDetail(detail) : null;
  return {
    provider: "github",
    checks,
    loading: !checks && isFetching,
    refreshing: !!checks && isFetching,
    error: error ? pullRequestErrorMessage(error, input.translate) : null,
    stale: !!checks && (detail?.stale === true || !!error),
    refresh: input.refresh,
  };
}

/** A `pullRequests.checkLog` answer as the check drawer's details; the drawer localizes the notice. */
export function checkDetailsFromLog(
  log: PullRequestsResult<"pullRequests.checkLog">,
): CheckDetailsView {
  return {
    log: log.log,
    steps: log.steps.map((step) => ({
      name: step.name,
      state: STATES[step.status],
      startedAt: step.startedAt ?? null,
      completedAt: step.completedAt ?? null,
    })),
    annotations: log.annotations.map((annotation) => ({
      path: annotation.path,
      line: annotation.line,
      message: annotation.title ? `${annotation.title}\n${annotation.message}` : annotation.message,
      level: annotation.level,
    })),
    notice: log.truncated ? "Job log truncated." : null,
  };
}
