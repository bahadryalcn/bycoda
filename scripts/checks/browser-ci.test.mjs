import assert from "node:assert/strict";
import test from "node:test";
import { listedCases, manifest, runPlaywright, selectSuites } from "./browser-test-support.mjs";
import {
  browserCiVariants,
  browserSmokeVariants,
  caseShardArguments,
  expectedCiSelection,
  partitionSuites,
  selectionPlan,
} from "./browser-ci.mjs";

test("full CI partitions preserve every suite/browser pair including deliberate fixture variants exactly once", () => {
  const expected = manifest.suites
    .flatMap((suite) => suite.projects.map((project) => `${suite.id}/${project.name}`))
    .sort();
  const actual = browserCiVariants()
    .flatMap((variant) =>
      expectedCiSelection(variant.variant).suites.flatMap((suite) =>
        suite.projects.map((project) => `${suite.id}/${project}`),
      ),
    )
    .sort();
  assert.deepEqual(actual, expected);
  assert.equal(new Set(actual).size, actual.length);
  for (const suite of manifest.suites.filter((suite) => suite.variantOf))
    assert(actual.some((key) => key.startsWith(`${suite.id}/`)));
});

test("the pull-request smoke slices run every case exactly once", async () => {
  const [suite] = selectSuites(["smoke"]);
  const list = async (slice) => {
    const result = await runPlaywright(
      [
        "--config",
        "tests/browser/runner.playwright.config.ts",
        "--project=chromium",
        "--list",
        "--reporter=json",
        ...slice,
      ],
      { env: { BYCODA_BROWSER_SUITE: suite.id }, capture: true },
    );
    assert.equal(result.code, 0, result.stderr);
    // No line numbers: listings that start together on an empty transform cache can report the
    // line of the compiled code. File, title and project already name one case.
    return listedCases(JSON.parse(result.stdout)).map(({ file, title, project }) =>
      JSON.stringify([file, title, project]),
    );
  };
  const [all, ...slices] = await Promise.all([
    list([]),
    ...browserSmokeVariants().map((entry) => list(caseShardArguments(entry))),
  ]);
  assert(all.length > 0 && slices.every((slice) => slice.length > 0));
  assert.deepEqual(slices.flat().sort(), all.sort());
});

test("partition scheduling is deterministic, project-bound and refuses invalid/empty shard ranges", () => {
  const suites = selectSuites(["all"]);
  assert.deepEqual(
    partitionSuites(suites, "chromium", 1, 6),
    partitionSuites([...suites].reverse(), "chromium", 1, 6),
  );
  assert.throws(() => partitionSuites(suites, null, 1, 6));
  assert.throws(() => partitionSuites(suites, "chromium", 0, 6));
  assert.throws(() => partitionSuites(suites, "chromium", 7, 6));
  assert.throws(() => partitionSuites(suites, "chromium", 1, 100));
  assert.notEqual(
    selectionPlan({ filters: ["--grep", "one case"] }).selection.digest,
    selectionPlan().selection.digest,
  );
});

test("measured durations balance elapsed work while preserving every selected owner", () => {
  const suites = ["a", "b", "c"].map((id) => ({
    id,
    files: [`${id}.spec.ts`],
    projects: [{ name: "chromium" }],
  }));
  const scheduling = {
    cases: { a: { chromium: 100 }, b: { chromium: 1 }, c: { chromium: 1 } },
    durationMs: { a: { chromium: 100 }, b: { chromium: 90 }, c: { chromium: 200 } },
    fallbackMsPerCase: 10,
  };
  const first = partitionSuites(suites, "chromium", 1, 2, scheduling);
  const second = partitionSuites(suites, "chromium", 2, 2, scheduling);
  assert.deepEqual(
    first.map((suite) => suite.id),
    ["c"],
  );
  assert.deepEqual([...first, ...second].map((suite) => suite.id).sort(), ["a", "b", "c"]);
  assert.deepEqual(first, partitionSuites([...suites].reverse(), "chromium", 1, 2, scheduling));
  assert.throws(() =>
    partitionSuites(suites, "chromium", 1, 2, {
      ...scheduling,
      durationMs: { a: { chromium: -1 } },
    }),
  );
});
