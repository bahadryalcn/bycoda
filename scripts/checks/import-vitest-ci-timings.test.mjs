import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { buildTimings } from "./import-vitest-ci-timings.mjs";

const options = { heavySuiteCount: 1, typicalAfter: 1 };

// The matrix of a run from before macOS had two shards: counts come from the run.
function download(t, change = () => {}) {
  const directory = mkdtempSync(path.join(tmpdir(), "bycoda-ci-timings-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const artifacts = {};
  const add = (name, folder, durations) => {
    let at = 1000;
    artifacts[name] = {
      success: true,
      startTime: 1000,
      testResults: Object.entries(durations).map(([file, ms]) => {
        const startTime = at + 500;
        at = startTime + ms;
        return { name: `/work/${folder}/${file}.test.ts`, startTime, endTime: at };
      }),
    };
  };
  for (const shard of [1, 2, 3, 4, 5, 6])
    add(`web-test-results-${shard}`, "src", { [`w${shard}`]: shard * 100 });
  add("host-tests-ubuntu-latest-1-of-2", "host", { a: 900, b: 100 });
  add("host-tests-ubuntu-latest-2-of-2", "host", { c: 300 });
  add("host-tests-macos-15-1-of-1", "host", { a: 800, b: 200 });
  add("host-tests-windows-latest-1-of-1", "host", { a: 700, b: 400 });
  change(artifacts);
  for (const [name, report] of Object.entries(artifacts)) {
    mkdirSync(path.join(directory, name));
    writeFileSync(path.join(directory, name, "results.json"), JSON.stringify(report));
  }
  return directory;
}

test("weights follow the recorded shard counts and include each file's load cost", (t) => {
  const weights = buildTimings({ directories: [download(t)], ...options });
  // Shard 1 took 2000 ms on 4 cores for 2 files with 1000 ms of tests, so 3500 ms each;
  // shard 2 took 800 ms for 1 file with 300 ms, so 2900 ms.
  assert.deepEqual(weights.linux, {
    fallbackMs: 200,
    perFileMs: 3200,
    files: { "host/a.test.ts": 900 },
  });
  // macOS runners have 3 cores.
  assert.equal(weights.darwin.perFileMs, 2500);
  assert.equal(weights.web.perFileMs, undefined);
});

test("a file that still exists keeps its weight when the run did not execute it", (t) => {
  const previous = {
    win32: { files: { "host/full-only.test.ts": 5000, "host/deleted.test.ts": 9000 } },
  };
  const weights = buildTimings({
    directories: [download(t)],
    previous,
    exists: (file) => file !== "host/deleted.test.ts",
    ...options,
  });
  assert.deepEqual(Object.keys(weights.win32.files), ["host/full-only.test.ts", "host/a.test.ts"]);
});

test("incomplete and mixed runs are refused", (t) => {
  const refused = (change, message) =>
    assert.throws(() => buildTimings({ directories: [download(t, change)], ...options }), message);
  const move = (artifacts, from, to) => {
    artifacts[to] = artifacts[from];
    delete artifacts[from];
  };
  refused((all) => delete all["host-tests-ubuntu-latest-2-of-2"], /Missing Host artifact/);
  refused((all) => delete all["host-tests-macos-15-1-of-1"], /Missing Host artifacts/);
  refused((all) => delete all["web-test-results-3"], /Missing Web artifact/);
  refused(
    (all) => (all["host-tests-ubuntu-latest-1-of-4"] = all["host-tests-ubuntu-latest-1-of-2"]),
    /Mixed Host shard counts/,
  );
  refused(
    (all) => move(all, "host-tests-macos-15-1-of-1", "host-tests-macos-latest-1-of-1"),
    /Unknown Host artifact/,
  );
  refused(
    (all) => (all["host-tests-ubuntu-latest-2-of-2"] = all["host-tests-ubuntu-latest-1-of-2"]),
    /Duplicate suite/,
  );
  refused((all) => (all["web-test-results-1"].success = false), /Incomplete test report/);
});
