import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  findPrebuild,
  prebuiltArtifacts,
  restorePrebuiltApp,
  stagePrebuiltApp,
} from "./prebuilt-app.mjs";
import { createCandidate, createReleaseSource, releaseSourceOf } from "./release-candidate.mjs";

const sha = "a".repeat(40);
const repository = "owner/project";
const source = createReleaseSource({ repository, sha, version: "1.2.3", channel: "stable" });
const candidate = createCandidate({
  sha,
  repository,
  version: "1.2.3",
  check: {
    runId: 12,
    runAttempt: 1,
    jobId: 34,
    url: "https://github.com/owner/project/actions/runs/12",
  },
});
const run = (overrides = {}) => ({
  id: 7,
  head_sha: sha,
  event: "push",
  head_branch: "main",
  path: ".github/workflows/release-prebuild.yml",
  repository: { full_name: repository },
  status: "completed",
  conclusion: "success",
  ...overrides,
});
const find = (runs, artifacts = prebuiltArtifacts(sha).map((name) => ({ name }))) => {
  let poll = 0;
  let clock = 0;
  return findPrebuild({
    sha,
    repository,
    token: "test",
    now: () => clock,
    wait: async (ms) => void (clock += ms),
    request: async (_token, route) =>
      route.includes("/artifacts")
        ? { artifacts }
        : {
            workflow_runs: Array.isArray(runs[0]) ? runs[Math.min(poll++, runs.length - 1)] : runs,
          },
  });
};

test("a release and its prebuild name the same source without a CI receipt", () => {
  assert.equal(releaseSourceOf(candidate).digest, source.digest);
  assert.throws(() => releaseSourceOf({ ...source, version: "1.2.4" }), /differs from its digest/);
  assert.throws(() => releaseSourceOf({ ...candidate, version: "1.2.4" }), /immutable source/);
});

test("a release waits for the running prebuild of its commit", async () => {
  assert.equal(await find([[run({ status: "in_progress", conclusion: null })], [run()]]), 7);
});

test("a release compiles when no complete, trusted prebuild exists", async () => {
  assert.equal(await find([]), null);
  for (const foreign of [
    { event: "workflow_dispatch" },
    { head_branch: "feature" },
    { head_sha: "b".repeat(40) },
    { path: ".github/workflows/ci.yml" },
    { repository: { full_name: "fork/project" } },
    { conclusion: "failure" },
    { status: "in_progress", conclusion: null },
  ])
    assert.equal(await find([run(foreign)]), null, JSON.stringify(foreign));
  const names = prebuiltArtifacts(sha);
  assert.equal(
    await find(
      [run()],
      names.slice(1).map((name) => ({ name })),
    ),
    null,
  );
  assert.equal(
    await find(
      [run()],
      names.map((name) => ({ name, expired: true })),
    ),
    null,
  );
});

test("a prebuilt app enters only the release of the same source, platform and identity", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "bycoda-prebuilt-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const at = (name) => path.join(root, name);
  writeFileSync(at("identity.json"), '{"buildId":"one"}');
  writeFileSync(at("compiled"), 'machine code {"buildId":"one"} more code');
  const platform = "macos-arm64";
  stagePrebuiltApp({
    source,
    platform,
    app: at("compiled"),
    identity: at("identity.json"),
    output: at("artifact"),
  });
  const restore = (overrides = {}) =>
    restorePrebuiltApp({
      candidate,
      platform,
      artifact: at("artifact"),
      identity: at("identity.json"),
      app: at("target/release/app"),
      ...overrides,
    });
  restore();
  assert.deepEqual(readFileSync(at("target/release/app")), readFileSync(at("compiled")));

  const other = createCandidate({ ...candidate, version: "1.2.4", check: candidate.sourceCheck });
  assert.throws(() => restore({ candidate: other }), /another source/);
  assert.throws(() => restore({ platform: "windows-x64" }), /another source/);
  writeFileSync(at("other.json"), '{"buildId":"two"}');
  assert.throws(() => restore({ identity: at("other.json") }), /different build identities/);
  writeFileSync(at("artifact/app"), 'changed code {"buildId":"one"}');
  assert.throws(() => restore(), /bytes changed/);
  assert.throws(
    () =>
      stagePrebuiltApp({
        source,
        platform,
        app: at("compiled"),
        identity: at("other.json"),
        output: at("second"),
      }),
    /does not embed/,
  );
});
