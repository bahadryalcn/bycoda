import { invoke } from "@tauri-apps/api/core";
import {
  fetchGithubPrChecks,
  fetchGithubCheckDetails,
  githubActionsJobId,
  type CodeHostProvider,
  type GithubPrChecks,
  type GithubPrCheck,
  type GithubCheckDetails,
} from "./githubPrChecks";
export type { CodeHostProvider } from "./githubPrChecks";
export async function fetchPrChecks(
  provider: CodeHostProvider,
  cwd: string,
  repo: string,
  number: number,
): Promise<GithubPrChecks> {
  if (provider === "github")
    return {
      ...(await fetchGithubPrChecks(cwd, repo, number)),
      provider,
      instance: "https://github.com",
    };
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
export function hasCheckDetails(check: GithubPrCheck, repo: string): boolean {
  return check.provider && check.provider !== "github"
    ? Boolean(check.detailsRef)
    : Boolean(githubActionsJobId(check.url, repo));
}
export async function fetchCheckDetails(
  cwd: string,
  repo: string,
  check: GithubPrCheck,
): Promise<GithubCheckDetails> {
  if (!check.provider || check.provider === "github") {
    const jobId = githubActionsJobId(check.url, repo);
    if (!jobId)
      return {
        steps: [],
        annotations: [],
        notice: "This check does not expose job details. Inspect its check URL.",
      };
    return fetchGithubCheckDetails(cwd, repo, jobId);
  }
  const command =
    check.provider === "gitlab" ? "gitlab_check_details" : "azure_devops_check_details";
  if (!check.detailsRef)
    return {
      steps: [],
      annotations: [],
      notice: "This check does not expose job details. Inspect its check URL.",
    };
  if (!check.instance) throw new Error("Check instance is missing; reload checks.");
  return invoke<GithubCheckDetails>(command, {
    repo,
    ...check.detailsRef,
    expectedInstance: check.instance,
  });
}

/**
 * Translates the fixed English notices the native check-detail commands and the fallbacks above
 * return. Azure DevOps joins several notices with a space, so each known sentence is replaced
 * inside the text; anything else (for example a GitLab failure reason) is shown as received.
 */
export function localizeCheckNotice(notice: string, t: (message: string) => string): string {
  const known: [string, string][] = [
    [
      "Showing the first 100 annotations. View the full log on GitHub for more.",
      t("Showing the first 100 annotations. View the full log on GitHub for more."),
    ],
    [
      "Could not load error annotations. View the full log on GitHub.",
      t("Could not load error annotations. View the full log on GitHub."),
    ],
    [
      "Error annotations are unavailable. View the full log on GitHub.",
      t("Error annotations are unavailable. View the full log on GitHub."),
    ],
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
