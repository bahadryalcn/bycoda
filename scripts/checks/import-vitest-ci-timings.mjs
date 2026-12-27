/** Turns downloaded CI test reports into the shard weights in vitest-ci-timings.json. */
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { repositoryRoot } from "./ci-changes.mjs";
import { hostMatrix, jobs } from "./ci-results.mjs";
import { hostRunnerCores } from "./vitest-ci-sequencer.mjs";

// Runner labels come from the Host matrix, so a renamed image needs no edit here.
// Shard counts come from the run itself: it may predate the current matrix.
const hostRunners = () => [
  ...new Set(
    ["pull_request", "workflow_dispatch"].flatMap((event) =>
      hostMatrix(event).map((row) => row.os),
    ),
  ),
];
const platformOf = (runner) => {
  const platform = { ubuntu: "linux", macos: "darwin", windows: "win32" }[runner.split("-")[0]];
  assert(platform, `No platform for Host runner: ${runner}`);
  return platform;
};
const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return Math.round((sorted[middle] + sorted[Math.floor((sorted.length - 1) / 2)]) / 2);
};

/** The artifact names of each group in one download; throws on a missing or mixed set. */
function artifactGroups(directory) {
  const artifacts = readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
  const complete = (names, label) => {
    for (const name of names)
      assert(artifacts.includes(name), `Missing ${label} artifact in ${directory}: ${name}`);
    return names;
  };
  const webShards = jobs.web.variants.length;
  const web = artifacts.filter((name) => name.startsWith("web-test-results"));
  const groups = {
    web: complete(
      web.length === 1 && web[0] === "web-test-results"
        ? web
        : Array.from({ length: webShards }, (_, index) => `web-test-results-${index + 1}`),
      "Web",
    ),
  };
  assert.equal(web.length, groups.web.length, `Mixed Web artifacts in ${directory}`);
  const runners = hostRunners();
  const found = new Map(runners.map((runner) => [runner, []]));
  for (const name of artifacts.filter((entry) => entry.startsWith("host-tests-"))) {
    const match = /^host-tests-(.+)-([1-9]\d*)-of-([1-9]\d*)$/.exec(name);
    assert(match && found.has(match[1]), `Unknown Host artifact in ${directory}: ${name}`);
    found.get(match[1]).push({ name, shard: Number(match[2]), count: Number(match[3]) });
  }
  for (const [runner, shards] of found) {
    assert(shards.length, `Missing Host artifacts in ${directory}: ${runner}`);
    const { count } = shards[0];
    assert(
      shards.every((entry) => entry.count === count && entry.shard <= count),
      `Mixed Host shard counts in ${directory}: ${runner}`,
    );
    groups[platformOf(runner)] = complete(
      Array.from({ length: count }, (_, index) => `host-tests-${runner}-${index + 1}-of-${count}`),
      "Host",
    );
    assert.equal(shards.length, count, `Mixed Host artifacts in ${directory}: ${runner}`);
  }
  return groups;
}

/**
 * `previous` keeps the weight of a file that still exists but that these runs did not
 * execute, such as a full-integration file absent from a pull request subset.
 */
export function buildTimings({
  directories,
  previous = {},
  exists = () => true,
  heavySuiteCount = 150,
  typicalAfter = 40,
}) {
  assert(directories.length, "Pass one or more complete GitHub CI artifact download directories");
  const samples = {};
  const overheads = {};
  for (const directory of directories) {
    for (const [group, artifactNames] of Object.entries(artifactGroups(directory))) {
      const selected = new Set();
      samples[group] ??= new Map();
      for (const artifact of artifactNames) {
        const report = JSON.parse(
          readFileSync(path.join(directory, artifact, "results.json"), "utf8"),
        );
        assert(
          report.success === true && report.testResults?.length,
          `Incomplete test report: ${artifact}`,
        );
        let testMs = 0;
        let endedAt = 0;
        for (const { name, startTime, endTime } of report.testResults) {
          const key = name
            .replaceAll("\\", "/")
            .match(/(?:^|\/)((?:host|src|packages)\/.+\.test\.[cm]?[jt]sx?)$/)?.[1];
          assert(
            key && (group === "web" ? !key.startsWith("host/") : key.startsWith("host/")),
            `Unexpected suite path: ${name}`,
          );
          assert(!selected.has(key), `Duplicate suite in ${directory}: ${key}`);
          selected.add(key);
          const duration = endTime - startTime;
          if (!Number.isFinite(duration) || duration <= 0) continue;
          testMs += duration;
          endedAt = Math.max(endedAt, endTime);
          const times = samples[group].get(key) ?? [];
          times.push(duration);
          samples[group].set(key, times);
        }
        // A Host shard keeps every core busy until its last files, so the core time
        // outside the tests is what each file costs to load. Web tests wait for each
        // other's module transforms, which makes the same sum meaningless.
        if (group !== "web" && Number.isFinite(report.startTime)) {
          const coreMs = (endedAt - report.startTime) * hostRunnerCores[group];
          const overhead = (coreMs - testMs) / report.testResults.length;
          (overheads[group] ??= []).push(Math.max(0, overhead));
        }
      }
    }
  }
  return Object.fromEntries(
    ["web", "linux", "darwin", "win32"].map((group) => {
      const measured = [...samples[group]].map(([file, durations]) => [file, median(durations)]);
      measured.sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
      // A file without a weight, such as a new one, gets the mean of everything
      // but the few slowest files, however many weights are stored.
      assert(measured.length > typicalAfter, `Insufficient timing data for ${group}`);
      const remainder = measured.slice(typicalAfter);
      const totalMs = remainder.reduce((total, [, duration]) => total + duration, 0);
      const fallbackMs = Math.max(1, Math.round(totalMs / remainder.length));
      const kept = Object.entries(previous[group]?.files ?? {}).filter(
        ([file]) => !samples[group].has(file) && exists(file),
      );
      const files = [...measured.slice(0, heavySuiteCount), ...kept].sort(
        (a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1),
      );
      return [
        group,
        {
          fallbackMs,
          ...(overheads[group] ? { perFileMs: median(overheads[group]) } : {}),
          files: Object.fromEntries(files),
        },
      ];
    }),
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const previous = JSON.parse(
    readFileSync(new URL("./vitest-ci-timings.json", import.meta.url), "utf8"),
  );
  const weights = buildTimings({
    directories: process.argv.slice(2),
    previous,
    exists: (file) => existsSync(path.join(repositoryRoot, file)),
  });
  console.log(JSON.stringify(weights, null, 2));
}
