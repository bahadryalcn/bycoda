/**
 * Desktop apps compiled while CI still checks the version commit (`release-prebuild.yml`).
 * The release takes them only after CI passed, for exactly its own source, and signs them
 * itself. Without a usable prebuild the release compiles the app as before.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { api, createReleaseSource, releaseSourceOf } from "./release-candidate.mjs";

const WORKFLOW = ".github/workflows/release-prebuild.yml";
const PLATFORMS = ["windows-x64", "macos-arm64"];
const WAIT_MS = 30 * 60 * 1000;
const POLL_MS = 15 * 1000;
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** Names of the artifacts that a complete prebuild of `sha` keeps. */
export const prebuiltArtifacts = (sha) => [
  `release-common-${sha}`,
  ...PLATFORMS.map((platform) => `prebuilt-app-${platform}-${sha}`),
];

/** The newest prebuild of exactly this commit, started by a push to this repository's main. */
export function selectPrebuild({ sha, repository, runs }) {
  return runs
    .filter(
      (run) =>
        run.head_sha === sha &&
        run.event === "push" &&
        run.head_branch === "main" &&
        run.path === WORKFLOW &&
        run.repository?.full_name?.toLowerCase() === repository.toLowerCase() &&
        Number.isSafeInteger(run.id),
    )
    .sort((a, b) => b.id - a.id)[0];
}

/** Waits for a running prebuild. Returns its run id, or null when the release must compile. */
export async function findPrebuild({
  sha,
  repository,
  token,
  request = api,
  wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now = Date.now,
}) {
  const deadline = now() + WAIT_MS;
  for (;;) {
    const { workflow_runs: runs } = await request(
      token,
      `repos/${repository}/actions/workflows/release-prebuild.yml/runs?head_sha=${sha}&event=push&per_page=20`,
    );
    const run = selectPrebuild({ sha, repository, runs: runs ?? [] });
    if (!run) return null;
    if (run.status === "completed") {
      if (run.conclusion !== "success") return null;
      const { artifacts } = await request(
        token,
        `repos/${repository}/actions/runs/${run.id}/artifacts?per_page=100`,
      );
      const kept = new Set(
        (artifacts ?? []).filter((artifact) => !artifact.expired).map((artifact) => artifact.name),
      );
      return prebuiltArtifacts(sha).every((name) => kept.has(name)) ? run.id : null;
    }
    if (now() >= deadline) return null;
    await wait(POLL_MS);
  }
}

function appBytes(file) {
  const stat = lstatSync(file);
  assert(
    stat.isFile() && stat.size > 0 && stat.size <= 512 * 1024 * 1024,
    "Compiled app must be a bounded regular file",
  );
  return readFileSync(file);
}

export function stagePrebuiltApp({ source, platform, app, identity, output }) {
  const { digest: sourceDigest } = releaseSourceOf(source);
  assert(PLATFORMS.includes(platform), "Unsupported prebuild platform");
  assert(!existsSync(output), "Prebuilt app is immutable");
  const bytes = appBytes(app);
  assert(bytes.includes(readFileSync(identity)), "Compiled app does not embed its build identity");
  mkdirSync(output, { recursive: true });
  copyFileSync(app, path.join(output, "app"));
  writeFileSync(
    path.join(output, "manifest.json"),
    `${JSON.stringify({ schemaVersion: 1, kind: "prebuilt-app", sourceDigest, platform, bytes: bytes.length, sha256: digest(bytes) }, null, 2)}\n`,
    { flag: "wx" },
  );
}

/** `identity` is the build identity of the common outputs that this release packages. */
export function restorePrebuiltApp({ candidate, platform, artifact, identity, app }) {
  const { digest: sourceDigest } = releaseSourceOf(candidate);
  const manifest = JSON.parse(readFileSync(path.join(artifact, "manifest.json"), "utf8"));
  const bytes = appBytes(path.join(artifact, "app"));
  assert.deepEqual(
    manifest,
    {
      schemaVersion: 1,
      kind: "prebuilt-app",
      sourceDigest,
      platform,
      bytes: bytes.length,
      sha256: digest(bytes),
    },
    "Prebuilt app belongs to another source or its bytes changed",
  );
  assert(
    bytes.includes(readFileSync(identity)),
    "Prebuilt app and common outputs carry different build identities",
  );
  mkdirSync(path.dirname(app), { recursive: true });
  writeFileSync(app, bytes);
  chmodSync(app, 0o755);
}

const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));
async function main([command, ...args]) {
  const env = process.env;
  const output = (line) => env.GITHUB_OUTPUT && appendFileSync(env.GITHUB_OUTPUT, `${line}\n`);
  if (command === "find") {
    const run = await findPrebuild({
      sha: env.GITHUB_SHA,
      repository: env.GITHUB_REPOSITORY,
      token: env.GH_TOKEN,
    });
    output(`run=${run ?? ""}`);
    console.log(run ? `Using prebuild run ${run}` : "No usable prebuild; this release compiles");
  } else if (command === "source") {
    const sha = execFileSync("git", ["rev-parse", "HEAD"], {
      encoding: "utf8",
      windowsHide: true,
    }).trim();
    assert.equal(sha, env.GITHUB_SHA, "Checkout differs from the pushed commit");
    const source = createReleaseSource({
      repository: env.GITHUB_REPOSITORY,
      sha,
      version: readJson("package.json").version,
      channel: "stable",
    });
    mkdirSync(path.dirname(args[0]), { recursive: true });
    writeFileSync(args[0], `${JSON.stringify(source, null, 2)}\n`);
    output(`version=${source.version}`);
  } else if (command === "stage" || command === "restore") {
    const [platform, sourceFile, app, artifact] = args;
    assert(artifact, `Usage: prebuilt-app.mjs ${command} platform candidate.json app artifact`);
    const identity = "build/build-info.json";
    if (command === "stage")
      stagePrebuiltApp({
        source: readJson(sourceFile),
        platform,
        app,
        identity,
        output: artifact,
      });
    else restorePrebuiltApp({ candidate: readJson(sourceFile), platform, artifact, identity, app });
    console.log(`Prebuilt app ${command}: ${platform}`);
  } else throw new Error("Usage: prebuilt-app.mjs find|source|stage|restore");
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href)
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
