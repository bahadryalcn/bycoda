import {
  queryOptions,
  skipToken,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { featureHost } from "../../connections/public/hostFeatureClient";
import {
  PULL_REQUESTS_GUIDE_CAPABILITY,
  type PullRequestRef,
  type PullRequestsResult,
  type ReviewGuideSettings,
} from "../../../shared/model/host-contracts/pull-requests";
import { watchGuideRun } from "../model/guideRuns";
import { pullRequestRequest } from "../model/pullRequestClient";
import {
  PULL_REQUEST_QUERY_ROOT,
  pullRequestGuideQuery,
  pullRequestKeys,
} from "../model/pullRequestQueries";
import { usePullRequestInterest } from "./usePullRequestInterest";

/** The review guide of a pull request and its run state; the stream says when a run ends. */
export function useReviewGuide(
  cwd: string | undefined,
  ref: PullRequestRef | undefined,
  enabled = true,
) {
  usePullRequestInterest(cwd, ref, enabled);
  return useQuery(pullRequestGuideQuery({ cwd, ref, enabled }));
}

/**
 * Starts a guide for the head the owner sees, or joins the run already writing it. The answer
 * replaces the cached guide at once, and a started run is watched until it ends so the owner
 * hears about it wherever they are.
 */
export function useWriteReviewGuide() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { cwd: string; ref: PullRequestRef; headSha?: string }) =>
      pullRequestRequest(input.cwd, "pullRequests.guide.write", {
        ref: input.ref,
        ...(input.headSha ? { expectedHeadSha: input.headSha } : {}),
      }),
    onSuccess: (result, input) => {
      client.setQueryData(pullRequestKeys.part(input.cwd, "guide", input.ref), result);
      if (result.run?.state === "running") watchGuideRun(client, input.cwd, input.ref);
    },
  });
}

type GuideSettingsPair = PullRequestsResult<"pullRequests.guide.settings.get">;
/** Guide settings of a checkout's Host, or that the Host cannot write guides at all. */
export type ReviewGuideAvailability =
  | { supported: false }
  | ({ supported: true } & GuideSettingsPair);

function guideSettingsKey(cwd: string) {
  return [PULL_REQUEST_QUERY_ROOT, cwd, "guideSettings"] as const;
}

/** Whether the Host serves review guides, and its global and project settings when it does. */
export function pullRequestGuideSettingsQuery(cwd: string | undefined, enabled = true) {
  return queryOptions({
    queryKey: guideSettingsKey(cwd ?? ""),
    queryFn:
      enabled && cwd
        ? async (): Promise<ReviewGuideAvailability> => {
            try {
              await featureHost(cwd, PULL_REQUESTS_GUIDE_CAPABILITY);
            } catch {
              // An older Host (or none reachable): the guide surfaces stay hidden.
              return { supported: false };
            }
            const settings = await pullRequestRequest(cwd, "pullRequests.guide.settings.get", {});
            return { supported: true, ...settings };
          }
        : skipToken,
    staleTime: 60_000,
  });
}

/** The settings that apply to a project: its own when it has them, else the global ones. */
export function effectiveGuideSettings(pair: GuideSettingsPair): ReviewGuideSettings {
  return pair.project ?? pair.global;
}

export function useReviewGuideSettings(cwd: string | undefined, enabled = true) {
  return useQuery(pullRequestGuideSettingsQuery(cwd, enabled));
}

/** Saves the global settings or this project's own (null returns it to the global ones). */
export function useSaveReviewGuideSettings(cwd: string | undefined) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      cwd: string;
      scope: "global" | "project";
      settings: ReviewGuideSettings | null;
    }) =>
      pullRequestRequest(input.cwd, "pullRequests.guide.settings.set", {
        scope: input.scope,
        settings: input.settings,
      }),
    // Saves run in order, so a later switch never lands before an earlier one.
    scope: { id: `pullRequests.guide.settings:${cwd ?? ""}` },
    onSuccess: (result, input) =>
      client.setQueryData<ReviewGuideAvailability>(guideSettingsKey(input.cwd), {
        supported: true,
        ...result,
      }),
  });
}
