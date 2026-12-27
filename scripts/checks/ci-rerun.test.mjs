import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { maxRerunJobs, rerunDecision } from "./ci-rerun.mjs";

const sha = "a".repeat(40);
const failing = (...names) => [
  { name: "changes", conclusion: "success" },
  { name: "RPM build", conclusion: "skipped" },
  ...names.map((name) => ({ name, conclusion: "failure" })),
  { name: "Check", conclusion: "failure" },
];
const decide = (jobs, tipSha = sha) => rerunDecision({ jobs, headSha: sha, tipSha });

test("one or two failed test jobs get a second try and are named", () => {
  const host = "host (ubuntu-latest, all, 3, 4)";
  const browser = "Browser full (chromium 7/18)";
  assert.deepEqual(decide(failing(host)).failed, [host]);
  assert.equal(decide(failing(host)).rerun, true);
  assert.equal(decide(failing(host, browser)).rerun, true);
  for (const name of ["Web (3/6)", "scripts", "python (windows-latest)", "check (macos-15)"])
    assert.equal(decide(failing(name)).rerun, true, name);
});

test("broken code, a static gate or a newer commit gets no second try", () => {
  const shards = Array.from({ length: maxRerunJobs + 1 }, (_, i) => `Web (${i + 1}/6)`);
  assert.equal(decide(failing(...shards)).rerun, false);
  for (const name of ["repository-hygiene", "lint-baseline", "changes", "Web production boot"])
    assert.equal(decide(failing("scripts", name)).rerun, false, name);
  assert.equal(decide(failing("scripts"), "b".repeat(40)).rerun, false);
  assert.equal(decide(failing()).rerun, false);
});

test("the workflow reruns only the first attempt of this repository's own runs", () => {
  const workflow = readFileSync(
    new URL("../../.github/workflows/ci-rerun.yml", import.meta.url),
    "utf8",
  );
  assert.match(workflow, /workflow_run\.run_attempt == 1/);
  assert.match(workflow, /workflow_run\.conclusion == 'failure'/);
  assert.match(workflow, /head_repository\.full_name == github\.repository/);
  // The job may write to Actions, so it must run the default branch, never the tested code.
  assert.doesNotMatch(workflow, /ref:/);
});
