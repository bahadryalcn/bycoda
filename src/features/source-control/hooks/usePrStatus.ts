import { useQueryClient } from "@tanstack/react-query";
import { useT } from "../../../shared/i18n";
import type { GitPr } from "../../../platform/tauri/fs";
import { pullRequestKeys } from "../../pull-requests/public/panel";
import {
  pullRequestErrorMessage,
  usePullRequestForBranch,
  usePullRequestSupport,
} from "../../pull-requests/public/snapshot";

/**
 * The open (or latest) pull request for `branch`, read only while `enabled`. The Host's pull
 * request service finds it and its refresh stream keeps it current, so nothing here polls
 * GitHub; `reload` asks the Host again, for example after a push or a new pull request. On a
 * Host without the service `unsupported` is set and nothing is read, so pull request actions
 * never wait on an answer that cannot come.
 */
export function usePrStatus(cwd: string, branch: string | null | undefined, enabled: boolean) {
  const t = useT();
  const wanted = enabled && !!cwd && cwd !== "~" && !!branch;
  const support = usePullRequestSupport(cwd, wanted);
  const active = wanted && support === "supported";
  const query = usePullRequestForBranch(cwd, active, branch ?? "");
  const snapshot = active ? query.data : undefined;
  const pr: GitPr | null = snapshot
    ? {
        number: snapshot.ref.number,
        title: snapshot.title,
        url: snapshot.url,
        state: snapshot.state,
      }
    : null;
  const { refetch } = query;
  const client = useQueryClient();
  return {
    pr,
    // A cached empty answer must not enable Create PR while the branch is being rechecked.
    loading:
      wanted &&
      (support === "pending" || (active && (query.isPending || (!snapshot && query.isFetching)))),
    unsupported: wanted && support === "unsupported",
    // A failed refresh keeps the pull request it already found on screen.
    error: active && query.error && !snapshot ? pullRequestErrorMessage(query.error, t) : null,
    reload: () => {
      if (!active) return;
      // A lookup already running may predate the push or pull request this reload follows.
      void client
        .cancelQueries({
          queryKey: [...pullRequestKeys.part(cwd, "forBranch"), branch],
          exact: true,
        })
        .then(() => refetch())
        .catch(() => {});
    },
  };
}
