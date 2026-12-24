import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

const hostArtifacts = {
  ubuntu: { platform: "linux", count: 4 },
  macos: { platform: "darwin", count: 2 },
  windows: { platform: "win32", count: 6 },
};
const samples = { web: new Map(), linux: new Map(), darwin: new Map(), win32: new Map() };
const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return Math.round((sorted[middle] + sorted[Math.floor((sorted.length - 1) / 2)]) / 2);
};

const downloads = process.argv.slice(2);
assert(downloads.length, "Pass one or more complete GitHub CI artifact download directories");
for (const directory of downloads) {
  const artifacts = readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
  const web = artifacts.includes("web-test-results")
    ? ["web-test-results"]
    : [1, 2, 3, 4].map((shard) => `web-test-results-${shard}`);
  const groups = {
    web,
    ...Object.fromEntries(
      Object.entries(hostArtifacts).map(([runner, { platform, count }]) => [
        platform,
        Array.from(
          { length: count },
          (_, index) => `host-tests-${runner}-latest-${index + 1}-of-${count}`,
        ),
      ]),
    ),
  };
  for (const [group, artifactNames] of Object.entries(groups)) {
    const selected = new Set();
    for (const artifact of artifactNames) {
      const report = JSON.parse(
        readFileSync(path.join(directory, artifact, "results.json"), "utf8"),
      );
      assert(
        report.success === true && report.testResults?.length,
        `Incomplete test report: ${artifact}`,
      );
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
        const times = samples[group].get(key) ?? [];
        times.push(duration);
        samples[group].set(key, times);
      }
    }
  }
}

const heavySuiteCount = 40;
const weights = Object.fromEntries(
  Object.entries(samples).map(([group, files]) => {
    const measured = [...files].map(([file, durations]) => [file, median(durations)]);
    measured.sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
    assert(measured.length > heavySuiteCount, `Insufficient timing data for ${group}`);
    const heavy = measured.slice(0, heavySuiteCount);
    const remainder = measured.slice(heavySuiteCount);
    const totalMs = remainder.reduce((total, [, duration]) => total + duration, 0);
    const fallbackMs = Math.max(1, Math.round(totalMs / remainder.length));
    return [group, { fallbackMs, files: Object.fromEntries(heavy) }];
  }),
);
console.log(JSON.stringify(weights, null, 2));
