import assert from "node:assert/strict";
import {
  appendFileSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { gates, repositoryRoot } from "./ci-changes.mjs";
import {
  browserCiVariants,
  browserSmokeVariants,
  expectedCiSelection,
  validateBrowserReceipt,
} from "./browser-ci.mjs";

export function isFullCrossOsEvent(eventName, ref = "") {
  if (typeof ref === "string" && ref.startsWith("refs/heads/release/")) return true;
  return ["merge_group", "workflow_dispatch", "schedule"].includes(eventName);
}

// The one definition of the Host matrix: the workflow runs these rows and Check
// expects exactly their evidence. Reviewed portable graphs run once inside Linux's
// full scope. Pull requests and routine main pushes run the platform-specific
// subsets on macOS (2 shards) and Windows (8 shards); release branches, merge
// queue, nightly schedule and manual runs execute the full integration scope.
export function hostMatrix(eventName, ref = "") {
  const rows = (os, scope, count) =>
    Array.from({ length: count }, (_, index) => ({
      os,
      scope,
      shard: index + 1,
      "shard-count": count,
    }));
  const full = isFullCrossOsEvent(eventName, ref);
  return [
    ...rows("ubuntu-latest", "all", 4),
    // Keep Apple Silicon coverage on a fixed runner image.
    ...rows("macos-15", full ? "integration" : "macos", 2),
    ...(full ? rows("windows-latest", "integration", 6) : rows("windows-latest", "windows", 8)),
  ];
}

// The one definition of the browser-full matrix: routine main pushes run all
// Chromium shards (18); release branches, merge queue, nightly schedule and manual
// runs also include all WebKit shards (4).
export function browserMatrix(eventName, ref = "") {
  const full = isFullCrossOsEvent(eventName, ref);
  return browserCiVariants()
    .filter((entry) => full || entry.project === "chromium")
    .map(({ project, shard, count }) => ({ project, shard, count }));
}

const hostVariantsFor = (eventName, ref) =>
  hostMatrix(eventName, ref).map((row) => `${row.os}-${row.shard}-of-${row["shard-count"]}`);
const browserVariantsFor = (eventName, ref) =>
  browserMatrix(eventName, ref).map((row) => `${row.project}-${row.shard}-of-${row.count}`);
const webVariants = [1, 2, 3, 4, 5, 6].map((shard) => `linux-${shard}-of-6`);
const webBootJob = "web-boot";
export const jobs = {
  changes: { gate: null, variants: [] },
  "repository-hygiene": { gate: null, variants: [] },
  "lint-baseline": { gate: null, variants: [] },
  "web-boot": {
    gate: "web",
    variants: ["linux"],
    requiredFiles: ["temp/test-results/web-ci/boot.json"],
  },
  web: {
    gate: "web",
    variants: webVariants,
    requiredFiles: ["temp/test-results/web-ci/results.json"],
  },
  host: {
    gate: "host",
    // Every variant any event records; `variantsFor` names the set one event must produce.
    variants: [
      ...new Set(["pull_request", "workflow_dispatch"].flatMap((e) => hostVariantsFor(e))),
    ],
    variantsFor: hostVariantsFor,
    requiredFiles: ["temp/test-results/host-ci/results.json"],
  },
  check: { gate: "native", variants: ["ubuntu-latest", "macos-15", "windows-latest"] },
  // No release ships the RPM, so only the nightly schedule and manual runs build it.
  rpm: {
    gate: "rpm",
    events: ["schedule", "workflow_dispatch"],
    variants: ["fedora:43", "almalinux:10"],
  },
  "rpm-clean-install": {
    gate: "rpm",
    events: ["schedule", "workflow_dispatch"],
    variants: ["linux"],
  },
  scripts: {
    gate: "scripts",
    variants: ["linux"],
    requiredFiles: [
      "temp/test-results/scripts-ci/results.json",
      "temp/test-results/scripts-ci/evals.xml",
    ],
  },
  python: {
    gate: "python",
    variants: ["ubuntu-latest", "windows-latest"],
    requiredFiles: ["temp/test-results/python-ci/results.log"],
  },
  browser: {
    gate: "browser",
    events: ["pull_request"],
    variants: browserSmokeVariants().map((entry) => entry.variant),
    requiredFiles: ["temp/test-results/browser-ci/run.json"],
  },
  "browser-full": {
    gate: "browser",
    events: ["push", "workflow_dispatch", "merge_group", "schedule"],
    variants: browserCiVariants().map((entry) => entry.variant),
    variantsFor: browserVariantsFor,
    requiredFiles: ["temp/test-results/browser-full/run.json"],
  },
};
export const expectedVariants = (contract, eventName, ref = "") =>
  contract.variantsFor?.(eventName, ref) ?? contract.variants;
const validResults = new Set(["success", "failure", "cancelled", "skipped"]);
const exactKeys = (value, names) => {
  assert(value && typeof value === "object" && !Array.isArray(value), "Expected an object");
  assert.deepEqual(Object.keys(value).sort(), [...names].sort(), "Unexpected evidence fields");
};

export function validateEvidence(value) {
  exactKeys(value, [
    "schemaVersion",
    "job",
    "variant",
    "sourceSha",
    "runId",
    "runAttempt",
    "result",
    "files",
    ...(["browser", "browser-full"].includes(value?.job) ? ["browser"] : []),
    ...(value?.job === webBootJob ? ["webBoot"] : []),
  ]);
  assert.equal(value.schemaVersion, 1, "Unsupported evidence schema");
  assert(
    Object.hasOwn(jobs, value.job) && jobs[value.job].variants.includes(value.variant),
    "Unknown job variant",
  );
  assert(/^[a-f0-9]{40}$/i.test(value.sourceSha), "Invalid source SHA");
  assert(
    /^[1-9]\d*$/.test(value.runId) && /^[1-9]\d*$/.test(value.runAttempt),
    "Invalid run identity",
  );
  assert(validResults.has(value.result), "Unknown evidence result");
  assert(Array.isArray(value.files), "Evidence files must be an array");
  if (value.job === webBootJob && value.result === "success") {
    assert(
      value.webBoot?.boundary === "native-unavailable" &&
        /^[a-f0-9]{64}$/.test(value.webBoot.artifactDigest) &&
        /^[a-f0-9]{64}$/.test(value.webBoot.sourceFingerprint),
      "Production web mount proof is missing",
    );
  }
  if (["browser", "browser-full"].includes(value.job) && value.result === "success") {
    assert(
      value.browser && typeof value.browser === "object",
      "Browser execution summary is missing",
    );
    const expected = expectedCiSelection(value.variant);
    assert.equal(
      value.browser.selectionDigest,
      expected.digest,
      "Wrong browser partition selection",
    );
    assert.deepEqual(
      value.browser.suites.map((suite) => suite.suite),
      expected.suites.map((suite) => suite.id),
      "Browser partition lost a suite or explicit variant",
    );
    for (const suite of value.browser.suites) {
      assert(
        Number.isSafeInteger(suite.cases) &&
          suite.cases > 0 &&
          suite.passed > 0 &&
          suite.passed + suite.skipped === suite.cases,
        "Incomplete browser result summary",
      );
      assert(
        /^[a-f0-9]{64}$/.test(suite.reportDigest) && /^[a-f0-9]{64}$/.test(suite.discoveryDigest),
        "Unbound browser report summary",
      );
    }
  }
  for (const file of value.files) {
    exactKeys(file, ["path", "bytes"]);
    assert(
      typeof file.path === "string" && file.path.length > 0 && !/[\r\n\0]/.test(file.path),
      "Invalid evidence path",
    );
    assert(Number.isSafeInteger(file.bytes) && file.bytes > 0, "Empty or invalid evidence file");
  }
  return value;
}

export function recordEvidence({
  job,
  variant,
  result,
  sourceSha,
  runId,
  runAttempt,
  files = [],
  browserReceipt,
  webReceipt,
  root = repositoryRoot,
}) {
  let browser;
  let webBoot;
  assert(!webReceipt || job === webBootJob, "Unexpected production web mount receipt");
  if (webReceipt && result === "success") {
    const receipt = JSON.parse(readFileSync(path.resolve(root, webReceipt), "utf8"));
    assert(
      receipt.schemaVersion === 1 &&
        receipt.evidence === "built-web-boot" &&
        receipt.outcome === "passed",
      "Production web boot did not pass",
    );
    assert(
      receipt.source?.sha === sourceSha &&
        receipt.source.dirty === false &&
        /^[a-f0-9]{64}$/.test(receipt.source.sourceFingerprint),
      "Web boot has no exact clean source provenance",
    );
    assert(
      receipt.boundary === "native-unavailable" &&
        receipt.selector === "[data-native-unavailable]" &&
        receipt.runtimeErrors?.length === 0 &&
        receipt.reloadControl === "exercised",
      "Unexpected production web boundary/errors",
    );
    const started = Date.parse(receipt.startedAt),
      completed = Date.parse(receipt.completedAt);
    assert(
      Number.isFinite(started) &&
        completed >= started &&
        completed <= Date.now() + 60000 &&
        completed >= Date.now() - 86400000,
      "Stale web boot receipt",
    );
    assert(
      receipt.artifact?.files > 0 &&
        receipt.artifact?.bytes > 0 &&
        /^[a-f0-9]{64}$/.test(receipt.artifact?.contentDigest),
      "Unbound built web artifact",
    );
    webBoot = {
      boundary: receipt.boundary,
      artifactDigest: receipt.artifact.contentDigest,
      sourceFingerprint: receipt.source.sourceFingerprint,
    };
    files = [...files, webReceipt];
  }
  if (browserReceipt) {
    const receiptFile = path.resolve(root, browserReceipt);
    const stat = lstatSync(receiptFile);
    assert(
      stat.isFile() && stat.size <= 64 * 1024,
      "Browser receipt must be bounded regular JSON data",
    );
    const receipt = JSON.parse(readFileSync(receiptFile, "utf8"));
    if (result === "success") {
      const validated = validateBrowserReceipt(receipt, { sourceSha, variant, root });
      const { files: reports, ...summary } = validated;
      browser = summary;
      files = [...files, ...reports];
    }
    files = [...files, browserReceipt];
  }
  const measuredFiles = files.map((file) => {
    const absolute = path.resolve(root, file);
    const relative = path.relative(root, absolute);
    assert(
      relative && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative),
      "Evidence must belong to this checkout",
    );
    const stat = lstatSync(absolute);
    assert(stat.isFile() && stat.size > 0, `Required evidence is missing or empty: ${file}`);
    return { path: relative.replaceAll("\\", "/"), bytes: stat.size };
  });
  return validateEvidence({
    schemaVersion: 1,
    job,
    variant,
    sourceSha,
    runId: String(runId),
    runAttempt: String(runAttempt),
    result,
    files: measuredFiles,
    ...(["browser", "browser-full"].includes(job) ? { browser: browser ?? null } : {}),
    ...(job === webBootJob ? { webBoot: webBoot ?? null } : {}),
  });
}

export function readEvidence(directory) {
  let names;
  try {
    names = readdirSync(directory);
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
  return names.map((name) => {
    assert(name.endsWith(".json"), "Only JSON evidence manifests may be downloaded here");
    const filename = path.join(directory, name);
    const stat = lstatSync(filename);
    assert(
      stat.isFile() && stat.size <= 64 * 1024,
      "Evidence must be a regular file of at most 64 KiB",
    );
    return validateEvidence(JSON.parse(readFileSync(filename, "utf8")));
  });
}

export function evaluateResults({
  needs,
  evidence = [],
  sourceSha,
  runId,
  runAttempt,
  eventName = "push",
  ref = "",
}) {
  const errors = [];
  const selected = needs?.changes?.outputs ?? {};
  for (const gate of gates)
    if (eventName === "merge_group" && selected[gate] !== "true")
      errors.push(`Merge queue requires full coverage: ${gate}`);
    else if (!["true", "false"].includes(selected[gate]))
      errors.push(`Missing or invalid change gate: ${gate}`);
  if (selected.source_sha !== sourceSha)
    errors.push("Change selection does not match this source SHA");
  const reports = new Map();
  const failedBefore = new Set();
  for (const report of evidence) {
    try {
      validateEvidence(report);
    } catch (error) {
      errors.push(error.message);
      continue;
    }
    const key = `${report.job}/${report.variant}`;
    // A shard another event would run means the matrix and this policy disagree.
    if (!expectedVariants(jobs[report.job], eventName, ref).includes(report.variant))
      errors.push(`Unexpected evidence for ${eventName}: ${key}`);
    const earlier = reports.get(key);
    if (report.result === "failure" && Number(report.runAttempt) < Number(runAttempt))
      failedBefore.add(key);
    if (earlier && earlier.runAttempt === report.runAttempt)
      errors.push(`Duplicate evidence: ${key}`);
    // "Re-run failed jobs" keeps the passing jobs of an earlier attempt of this
    // same run and source; evidence from another run, source or a later attempt
    // is still rejected.
    if (
      report.sourceSha !== sourceSha ||
      report.runId !== String(runId) ||
      Number(report.runAttempt) > Number(runAttempt)
    )
      errors.push(`Stale or foreign evidence: ${key}`);
    // A re-run job's newer attempt supersedes its earlier report.
    if (!earlier || Number(report.runAttempt) > Number(earlier.runAttempt))
      reports.set(key, report);
  }
  for (const [name, contract] of Object.entries(jobs)) {
    const result = needs?.[name]?.result;
    if (contract.events && !contract.events.includes(eventName)) {
      if (result !== "skipped")
        errors.push(`${name}: must explicitly skip outside its event policy`);
      continue;
    }
    if (result === "skipped" && contract.gate && selected[contract.gate] === "false") continue;
    if (result !== "success") {
      errors.push(`${name}: ${result ?? "missing"} (not an explicitly irrelevant skip)`);
      continue;
    }
    for (const variant of expectedVariants(contract, eventName, ref)) {
      const report = reports.get(`${name}/${variant}`);
      if (!report || report.result !== "success")
        errors.push(`Missing successful evidence: ${name}/${variant}`);
      for (const file of contract.requiredFiles ?? [])
        if (!report?.files.some((entry) => entry.path === file && entry.bytes > 0))
          errors.push(`Missing required report: ${name}/${variant}: ${file}`);
    }
  }
  for (const name of Object.keys(needs ?? {}))
    if (!Object.hasOwn(jobs, name)) errors.push(`Unrecognized aggregate dependency: ${name}`);
  // A pass on a second try is a pass, but the test that failed still needs a fix.
  const recovered = [...failedBefore]
    .filter((key) => reports.get(key)?.result === "success")
    .sort();
  return { success: errors.length === 0, errors, recovered };
}

function argumentsFor(args) {
  const options = { files: [] };
  for (let index = 0; index < args.length; index++) {
    const argument = args[index];
    const value = args[++index];
    if (!value || value.startsWith("--")) throw new Error(`Missing value for ${argument}`);
    if (argument === "--require") options.files.push(value);
    else if (argument === "--browser-receipt") options.browserReceipt = value;
    else if (argument === "--web-receipt") options.webReceipt = value;
    else if (["--job", "--variant", "--result", "--directory"].includes(argument))
      options[argument.slice(2)] = value;
    else throw new Error(`Unknown option: ${argument}`);
  }
  return options;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [command, ...args] = process.argv.slice(2);
  const options = argumentsFor(args);
  const identity = {
    sourceSha: process.env.GITHUB_SHA,
    runId: process.env.GITHUB_RUN_ID,
    runAttempt: process.env.GITHUB_RUN_ATTEMPT,
  };
  if (command === "record") {
    const report = recordEvidence({ ...options, ...identity });
    const directory = path.resolve(options.directory);
    mkdirSync(directory, { recursive: true });
    const name = `${report.job}-${report.variant}`.replaceAll(/[^A-Za-z0-9_.-]/g, "_");
    // Merged artifacts from reruns must retain both receipts. The evaluator,
    // rather than download order, chooses the latest attempt for this run/SHA.
    writeFileSync(
      path.join(directory, `${name}-attempt-${report.runAttempt}.json`),
      `${JSON.stringify(report, null, 2)}\n`,
    );
  } else if (command === "check") {
    const result = evaluateResults({
      needs: JSON.parse(process.env.CI_NEEDS ?? "{}"),
      evidence: readEvidence(options.directory),
      ...identity,
      eventName: process.env.GITHUB_EVENT_NAME,
      ref: process.env.GITHUB_REF,
    });
    console.log(JSON.stringify(result, null, 2));
    for (const key of result.recovered)
      console.log(`::warning title=Passed only on a later try::${key} failed first. Fix its test.`);
    if (!result.success) process.exitCode = 1;
  } else if (command === "host-matrix") {
    const matrix = JSON.stringify(
      hostMatrix(process.env.GITHUB_EVENT_NAME, process.env.GITHUB_REF),
    );
    console.log(matrix);
    if (process.env.GITHUB_OUTPUT)
      appendFileSync(process.env.GITHUB_OUTPUT, `host_matrix=${matrix}\n`);
  } else if (command === "browser-matrix") {
    const matrix = JSON.stringify(
      browserMatrix(process.env.GITHUB_EVENT_NAME, process.env.GITHUB_REF),
    );
    console.log(matrix);
    if (process.env.GITHUB_OUTPUT)
      appendFileSync(process.env.GITHUB_OUTPUT, `browser_matrix=${matrix}\n`);
  } else throw new Error("Usage: ci-results.mjs record|check|host-matrix|browser-matrix [options]");
}
