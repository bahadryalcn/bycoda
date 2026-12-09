import { errorText } from "../../../shared/lib/errors";
import { formatDate, t } from "../../../shared/i18n/core";
import {
  PULL_REQUEST_ERROR_REASONS,
  type PullRequestErrorReason,
} from "../../../shared/model/host-contracts/pull-requests";

export type PullRequestFailure = {
  /** Null for a failure that did not come from the pull request service. */
  reason: PullRequestErrorReason | null;
  /** The Host's own text after the prefix, or the whole message. */
  detail: string;
  /** Epoch ms GitHub accepts requests again, for `RATE_LIMITED`. */
  retryAt?: number;
};

/**
 * Reads `PULL_REQUEST_<REASON>: detail` anywhere in an error message: transports may put their
 * own words in front of the Host's text.
 */
export function parsePullRequestFailure(error: unknown): PullRequestFailure {
  const message = errorText(error);
  const match = /PULL_REQUEST_([A-Z_]+):\s*([\s\S]*)$/.exec(message);
  const reason = match?.[1] as PullRequestErrorReason | undefined;
  if (!match || !reason || !PULL_REQUEST_ERROR_REASONS.includes(reason))
    return { reason: null, detail: message };
  const detail = match[2]!.trim();
  if (reason !== "RATE_LIMITED") return { reason, detail };
  const at = Date.parse(/retry at (\S+)$/.exec(detail)?.[1] ?? "");
  return Number.isFinite(at) ? { reason, detail, retryAt: at } : { reason, detail };
}

/**
 * The user-facing text of a pull request failure, in the app language. `FAILED` and foreign
 * failures keep the Host's detail, which is GitHub's or the transport's own wording.
 */
export function pullRequestErrorMessage(
  error: unknown,
  translate: typeof t = t,
  formatTime: (at: number) => string = (at) =>
    formatDate(at, { hour: "numeric", minute: "2-digit" }),
): string {
  const failure = parsePullRequestFailure(error);
  switch (failure.reason) {
    case null:
      return failure.detail;
    case "UNAUTHENTICATED":
      return translate(
        "Sign in to GitHub with gh auth login on the project's computer, then try again.",
      );
    case "MISSING_CLI":
      return translate("Install GitHub CLI on the project's computer to read pull requests.");
    case "FORBIDDEN":
      return translate("GitHub refused this request. Check your access to the repository.");
    case "NOT_FOUND":
      return translate("GitHub could not find this pull request.");
    case "TIMEOUT":
      return translate("GitHub did not answer in time. Try again.");
    case "NETWORK":
      return translate("Could not reach GitHub. Check the connection, then try again.");
    case "HEAD_MOVED":
      return translate("New commits arrived. Review the latest changes, then try again.");
    case "UNSUPPORTED":
      return translate("This pull request does not support that action.");
    case "RATE_LIMITED":
      return failure.retryAt === undefined
        ? translate("GitHub is limiting requests. Try again later.")
        : translate("GitHub is limiting requests. Try again at {p0}.", {
            p0: formatTime(failure.retryAt),
          });
    case "FAILED":
      return translate("GitHub could not complete the request: {p0}", { p0: failure.detail });
  }
}
