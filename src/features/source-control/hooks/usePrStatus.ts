import { useQueryClient } from "@tanstack/react-query";
import type { GitPr } from "../../../platform/tauri/fs";
import { pullRequestKeys } from "../../pull-requests/public/panel";
import {
  pullRequestErrorMessage,
  usePullRequestForBranch,
} from "../../pull-requests/public/snapshot";

/**
 * The open (or latest) pull request for `branch`, read only while `enabled`. The Host's pull
 * request service finds it and its refresh stream keeps it current, so nothing here polls
 * GitHub; `reload` asks the Host again, for example after a push or a new pull request.
 */
export function usePrStatus(cwd: string, branch: string | null | undefined, enabled: boolean) {
  const active = enabled && !!cwd && cwd !== "~" && !!branch;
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
    loading: active && query.isPending,
    // A failed refresh keeps the pull request it already found on screen.
    error: active && query.error && !snapshot ? pullRequestErrorMessage(query.error) : null,
    reload: () => {
      if (!active) return;
      // A lookup already running may predate the push or pull request this reload follows.
      void client
        .cancelQueries({ queryKey: pullRequestKeys.part(cwd, "forBranch") })
        .then(() => refetch())
        .catch(() => {});
    },
  };
}
