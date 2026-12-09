import { useQuery } from "@tanstack/react-query";
import { PULL_REQUESTS_SERVICE_CAPABILITY } from "../../../shared/model/host-contracts/pull-requests";
import { hostSupport, type HostSupport } from "../model/pullRequestClient";
import { pullRequestCapabilityQuery } from "../model/pullRequestQueries";

/**
 * Whether the checkout's Host serves `capability` (the pull request service unless named).
 * Reads wait for `"supported"`; `"unsupported"` is an outdated Host whose pull request surfaces
 * step aside. A projectless chat (`~`) never asks.
 */
export function usePullRequestSupport(
  cwd: string | undefined,
  enabled = true,
  capability: string = PULL_REQUESTS_SERVICE_CAPABILITY,
): HostSupport {
  const probe = useQuery(pullRequestCapabilityQuery(cwd, capability, enabled));
  return hostSupport(probe);
}
