import { invoke } from "@tauri-apps/api/core";
import { checkDetailsFromLog, pullRequestRequest } from "../../pull-requests/public/panel";
import {
  type CodeHostProvider,
  type GithubPrChecks,
  type GithubPrCheck,
  type GithubCheckDetails,
} from "./githubPrChecks";
import { githubPullRequestRef } from "./pullRequestReads";
export type { CodeHostProvider } from "./githubPrChecks";
/** Providers whose checks stay native; GitHub checks come from the Host's pull request service. */
export type NativeCodeHostProvider = Exclude<CodeHostProvider, "github">;
export async function fetchPrChecks(
  provider: NativeCodeHostProvider,
  repo: string,
  number: number,
): Promise<GithubPrChecks> {
  const command = provider === "gitlab" ? "gitlab_pr_checks" : "azure_devops_pr_checks";
  const result = await invoke<GithubPrChecks>(command, { repo, number });
  return {
    ...result,
    provider,
    checks: result.checks.map((check) => ({
      ...check,
      provider,
      instance: result.instance,
    })),
  };
}
/** GitHub: an Actions job the Host can read; GitLab and Azure DevOps: a native job reference. */
export function hasCheckDetails(check: GithubPrCheck): boolean {
  return check.provider && check.provider !== "github"
    ? Boolean(check.detailsRef)
    : Boolean(check.checkId && check.hasLog);
}
const NO_DETAILS = "This check does not expose job details. Inspect its check URL.";
export async function fetchCheckDetails(
  cwd: string,
  repo: string,
  number: number,
  check: GithubPrCheck,
): Promise<GithubCheckDetails> {
  if (!check.provider || check.provider === "github") {
    const ref = githubPullRequestRef(repo, number);
    if (!ref || !check.checkId || !hasCheckDetails(check))
      return { steps: [], annotations: [], notice: NO_DETAILS };
    return checkDetailsFromLog(
      await pullRequestRequest(cwd, "pullRequests.checkLog", { ref, checkId: check.checkId }),
    );
  }
  const command =
    check.provider === "gitlab" ? "gitlab_check_details" : "azure_devops_check_details";
  if (!check.detailsRef) return { steps: [], annotations: [], notice: NO_DETAILS };
  if (!check.instance) throw new Error("Check instance is missing; reload checks.");
  return invoke<GithubCheckDetails>(command, {
    repo,
    ...check.detailsRef,
    expectedInstance: check.instance,
  });
}

/**
 * Translates the fixed English notices the native check-detail commands, the Host log adapter
 * (`checkDetailsFromLog`) and the fallbacks above return. Azure DevOps joins several notices with a space, so each known sentence is replaced
 * inside the text; anything else (for example a GitLab failure reason) is shown as received.
 */
export function localizeCheckNotice(notice: string, t: (message: string) => string): string {
  const known: [string, string][] = [
    ["Showing the last 64 KiB of the job log.", t("Showing the last 64 KiB of the job log.")],
    ["Job log truncated.", t("Job log truncated.")],
    ["A failing task log is unavailable.", t("A failing task log is unavailable.")],
    [
      "This check does not expose job details. Inspect its check URL.",
      t("This check does not expose job details. Inspect its check URL."),
    ],
  ];
  return known.reduce((text, [english, local]) => text.replace(english, () => local), notice);
}
