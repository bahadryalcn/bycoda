import { useEffect } from "react";
import type { PullRequestRef } from "../../../shared/model/host-contracts/pull-requests";
import { projectCheckout, pullRequestRefKey } from "../model/pullRequestClient";
import { pullRequestRefresh } from "../model/refreshStream";

/**
 * Keeps the refresh stream on `cwd` while mounted, and the 60 s snapshot lease on `target`
 * when it is a pull request. `"project"` asks only for the project's stream (links, notices).
 */
export function usePullRequestInterest(
  cwd: string | undefined,
  target: PullRequestRef | "project" | undefined,
  enabled = true,
) {
  const ref = target === "project" ? undefined : target;
  const key = target === "project" ? "project" : ref ? pullRequestRefKey(ref) : "";
  const repo = ref?.repo;
  const number = ref?.number;
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Holds this read's interest in the refresh manager's Host stream and snapshot lease while mounted.
  useEffect(() => {
    // A projectless chat (`~`) has no Host project; asking would only be refused every tick.
    if (!enabled || !cwd || !projectCheckout(cwd) || !key) return;
    if (repo === undefined || number === undefined) return pullRequestRefresh().retain(cwd);
    return pullRequestRefresh().retain(cwd, { host: "github.com", repo, number });
  }, [enabled, cwd, key, repo, number]);
}
