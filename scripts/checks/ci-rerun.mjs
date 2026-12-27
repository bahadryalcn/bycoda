/** Gives the test jobs of a failed CI run one second try and names them (.github/workflows/ci-rerun.yml). */
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

/** More failed jobs than this mean broken code, not bad luck. */
export const maxRerunJobs = 2;
/** Jobs that run tests. The static gates give the same answer every time. */
const testJob = /^(?:host|Web|Browser smoke|Browser full|check|scripts|python)(?: \(|$)/;
const bad = new Set(["failure", "timed_out", "cancelled"]);

export function rerunDecision({ jobs, headSha, tipSha }) {
  // `Check` only repeats the result of the others.
  const failed = jobs
    .filter((job) => job.name !== "Check" && bad.has(job.conclusion))
    .map((job) => job.name)
    .sort();
  const no = (reason) => ({ rerun: false, failed, reason });
  if (!failed.length) return no("No job except Check failed.");
  // A rerun joins the concurrency group of its branch and would cancel the newer run.
  if (tipSha !== headSha) return no("The branch has a newer commit.");
  const fixed = failed.filter((name) => !testJob.test(name));
  if (fixed.length) return no(`A second try cannot change ${fixed.join(", ")}.`);
  if (failed.length > maxRerunJobs)
    return no(`${failed.length} jobs failed; at most ${maxRerunJobs} get a second try.`);
  return { rerun: true, failed, reason: "The failed jobs get one second try." };
}

const api = (args) =>
  execFileSync("gh", ["api", ...args], {
    encoding: "utf8",
    timeout: 60_000,
    maxBuffer: 16 * 1024 * 1024,
    windowsHide: true,
  });

function main() {
  const { REPOSITORY, RUN_ID, HEAD_SHA, HEAD_BRANCH } = process.env;
  const jobs = api([
    "--paginate",
    `repos/${REPOSITORY}/actions/runs/${RUN_ID}/attempts/1/jobs?per_page=100`,
    "--jq",
    ".jobs[] | {name, conclusion}",
  ])
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  const branch = HEAD_BRANCH.split("/").map(encodeURIComponent).join("/");
  // An empty list means the branch is gone, for example after a merge.
  const tipSha = api([
    `repos/${REPOSITORY}/git/matching-refs/heads/${branch}`,
    "--jq",
    `.[] | select(.ref == ${JSON.stringify(`refs/heads/${HEAD_BRANCH}`)}) | .object.sha`,
  ]).trim();
  const decision = rerunDecision({ jobs, headSha: HEAD_SHA, tipSha });
  if (decision.rerun)
    api(["--method", "POST", `repos/${REPOSITORY}/actions/runs/${RUN_ID}/rerun-failed-jobs`]);
  const failed = decision.failed.join(", ") || "none";
  console.log(
    `::${decision.rerun ? "warning" : "notice"} title=Failed on the first try::${failed}. ${decision.reason}`,
  );
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `Failed on the first try: ${failed}\n\n${decision.reason}\n\nhttps://github.com/${REPOSITORY}/actions/runs/${RUN_ID}\n`,
    );
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href)
  main();
