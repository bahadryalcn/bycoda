/**
 * Fast local guard against drift between canonical `packages/account-contracts`
 * and its sibling copies (`mobile/src/features/account/contracts` and
 * `../bycoda-cloud/packages/account-contracts`).
 *
 * Uses plain `node:fs` reads only and never executes code from adjacent
 * checkouts. Absent checkouts (e.g. public CI or single-repo clones) are
 * skipped cleanly.
 *
 *   node scripts/checks/check-account-contracts-sync.mjs          check present copies
 *   node scripts/checks/check-account-contracts-sync.mjs --json   emit JSON report
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const defaultRoot = fileURLToPath(new URL("../../", import.meta.url));
export const CANONICAL_PREFIX = "packages/account-contracts/";
const CONTRACT_VERSION_PATTERN = /CONTRACT_VERSION\s*=\s*"([^"]+)"/;

const sha256 = (text) => createHash("sha256").update(text).digest("hex");
const normalizeText = (input) =>
  (typeof input === "string" ? input : input.toString("utf8")).replace(/\r\n/g, "\n");
const isMobileShipped = (relative) => relative.endsWith(".ts") && !relative.endsWith(".test.ts");

/** True when a repo-relative path can change synced account-contracts output. */
export function isAccountContractInput(file) {
  const normalized = String(file ?? "").replaceAll("\\", "/");
  return (
    normalized === "packages/account-contracts/package.json" ||
    normalized.startsWith("packages/account-contracts/src/")
  );
}

function listFiles(root, filter = () => true) {
  const found = [];
  const walk = (directory) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) continue;
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) found.push(path.relative(root, full).split(path.sep).join("/"));
    }
  };
  if (fs.existsSync(root)) walk(root);
  return found.filter(filter).sort();
}

function readTree(root, filter = () => true) {
  return new Map(
    listFiles(root, filter).map((relative) => [
      relative,
      normalizeText(fs.readFileSync(path.join(root, relative))),
    ]),
  );
}

function describeFiles(files) {
  const hashes = {};
  for (const [relative, text] of [...files].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    hashes[relative] = sha256(text);
  }
  const overall = sha256(
    Object.entries(hashes)
      .map(([file, hash]) => `${file}\n${hash}\n`)
      .join(""),
  );
  return { hashes, overall };
}

function extractContractVersion(text) {
  return CONTRACT_VERSION_PATTERN.exec(text ?? "")?.[1] ?? null;
}

/** Exact `package.json` transform from `../bycoda-cloud/scripts/sync-contracts.mjs`. */
export function transformCloudPackageJson(text) {
  const manifest = JSON.parse(text);
  delete manifest.scripts;
  delete manifest.devDependencies;
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

function readManifest(manifestPath) {
  if (!fs.existsSync(manifestPath)) return { status: "missing", data: null };
  try {
    if (fs.lstatSync(manifestPath).isSymbolicLink()) return { status: "invalid", data: null };
    const parsed = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    if (
      !parsed ||
      typeof parsed !== "object" ||
      Array.isArray(parsed) ||
      !parsed.files ||
      typeof parsed.files !== "object" ||
      Array.isArray(parsed.files)
    ) {
      return { status: "invalid", data: null };
    }
    return { status: "ok", data: parsed };
  } catch {
    return { status: "invalid", data: null };
  }
}

function loadCanonical(root, canonicalFiles) {
  const sourceRoot = path.join(root, "packages", "account-contracts");
  const files = new Map();
  if (canonicalFiles) {
    for (const [relative, text] of canonicalFiles) {
      const normalizedKey = relative.replaceAll("\\", "/");
      if (normalizedKey === "package.json" || normalizedKey.startsWith("src/")) {
        files.set(normalizedKey, normalizeText(text));
      }
    }
  } else {
    const packageJsonPath = path.join(sourceRoot, "package.json");
    if (fs.existsSync(packageJsonPath)) {
      files.set("package.json", normalizeText(fs.readFileSync(packageJsonPath)));
    }
    const srcDir = path.join(sourceRoot, "src");
    for (const [relative, text] of readTree(srcDir)) {
      files.set(`src/${relative}`, text);
    }
  }
  if (!files.has("package.json")) {
    throw new Error(`Canonical account-contracts package.json not found under ${sourceRoot}`);
  }
  if (!files.has("src/index.ts")) {
    throw new Error(`Canonical account-contracts src/index.ts not found under ${sourceRoot}`);
  }
  const version = extractContractVersion(files.get("src/version.ts"));
  if (!version) {
    throw new Error(
      `Missing CONTRACT_VERSION in canonical packages/account-contracts/src/version.ts`,
    );
  }
  return { files, version };
}

function checkMobileTarget({ canonical, root, mobileRoot }) {
  const destRoot = path.join(mobileRoot, "src", "features", "account", "contracts");
  const manifestPath = path.join(destRoot, "CONTRACT_SOURCE.json");
  const defaultMobileRoot = path.resolve(root, "mobile");
  const isDefaultLocation = path.resolve(mobileRoot) === defaultMobileRoot;
  const updateCommand = isDefaultLocation
    ? "node mobile/scripts/sync-account-contracts.mjs"
    : `BYCODA_CONTRACTS_DIR=${JSON.stringify(path.join(path.resolve(root), "packages", "account-contracts"))} node ${JSON.stringify(path.join(mobileRoot, "scripts", "sync-account-contracts.mjs"))}`;
  const present =
    fs.existsSync(mobileRoot) &&
    (fs.existsSync(destRoot) || fs.existsSync(path.join(mobileRoot, "package.json")));
  if (!present) {
    return { name: "mobile", status: "absent", root: mobileRoot, problems: [], updateCommand };
  }

  const expected = new Map();
  for (const [relative, text] of canonical.files) {
    if (!relative.startsWith("src/")) continue;
    const stripped = relative.slice("src/".length);
    if (isMobileShipped(stripped)) expected.set(stripped, text);
  }
  const actual = readTree(destRoot, isMobileShipped);
  const manifest = readManifest(manifestPath);
  const problems = [];

  if (manifest.status === "missing") problems.push("missing   CONTRACT_SOURCE.json");
  else if (manifest.status === "invalid") problems.push("invalid   CONTRACT_SOURCE.json");

  const recorded = manifest.data;
  const expectedDesc = describeFiles(expected);
  const actualDesc = describeFiles(actual);

  if (recorded) {
    const actualVersion = extractContractVersion(actual.get("version.ts"));
    if (
      !actualVersion ||
      recorded.contractVersion !== actualVersion ||
      recorded.contractVersion !== canonical.version
    ) {
      problems.push("stale     contractVersion");
    }
    if (
      actualDesc.overall !== recorded.overallSha256 ||
      expectedDesc.overall !== recorded.overallSha256
    ) {
      problems.push("stale     overallSha256");
    }
    for (const relative of Object.keys(recorded.files)) {
      if (!expected.has(relative)) problems.push(`obsolete manifest entry   ${relative}`);
    }
  }

  for (const [relative, text] of expected) {
    if (!actual.has(relative)) problems.push(`missing   ${relative}`);
    else if (actual.get(relative) !== text) problems.push(`stale     ${relative}`);
    else if (recorded && sha256(actual.get(relative)) !== recorded.files[relative]) {
      problems.push(`modified  ${relative}`);
    }
  }
  for (const relative of actual.keys()) {
    if (!expected.has(relative)) problems.push(`extra     ${relative}`);
  }

  return {
    name: "mobile",
    status: problems.length ? "drifted" : "ok",
    root: mobileRoot,
    problems,
    updateCommand,
  };
}

function checkCloudTarget({ canonical, root, cloudRoot }) {
  const destRoot = path.join(cloudRoot, "packages", "account-contracts");
  const manifestPath = path.join(destRoot, "CONTRACT_SOURCE.json");
  const defaultCloudRoot = path.resolve(root, "..", "bycoda-cloud");
  const isDefaultLocation = path.resolve(cloudRoot) === defaultCloudRoot;
  const updateCommand = isDefaultLocation
    ? "node ../bycoda-cloud/scripts/sync-contracts.mjs"
    : `MONOCODE_DIR=${JSON.stringify(path.resolve(root))} node ${JSON.stringify(path.join(cloudRoot, "scripts", "sync-contracts.mjs"))}`;
  const present =
    fs.existsSync(cloudRoot) &&
    (fs.existsSync(destRoot) || fs.existsSync(path.join(cloudRoot, "package.json")));
  if (!present) {
    return {
      name: "bycoda-cloud",
      status: "absent",
      root: cloudRoot,
      problems: [],
      updateCommand,
    };
  }

  const expected = new Map();
  expected.set("package.json", transformCloudPackageJson(canonical.files.get("package.json")));
  for (const [relative, text] of [...canonical.files].sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  )) {
    if (relative.startsWith("src/")) expected.set(relative, text);
  }

  const actual = new Map();
  const destPackageJson = path.join(destRoot, "package.json");
  if (fs.existsSync(destPackageJson) && !fs.lstatSync(destPackageJson).isSymbolicLink()) {
    actual.set("package.json", normalizeText(fs.readFileSync(destPackageJson)));
  }
  const destSrcDir = path.join(destRoot, "src");
  for (const [relative, text] of readTree(destSrcDir)) {
    actual.set(`src/${relative}`, text);
  }

  const problems = [];
  for (const [relative, text] of expected) {
    if (!actual.has(relative)) problems.push(`missing   ${relative}`);
    else if (actual.get(relative) !== text) problems.push(`stale     ${relative}`);
  }
  for (const relative of actual.keys()) {
    if (!expected.has(relative)) problems.push(`extra     ${relative}`);
  }

  const expectedDesc = describeFiles(expected);
  const manifest = readManifest(manifestPath);
  if (manifest.status === "missing") {
    problems.push("missing   CONTRACT_SOURCE.json");
  } else if (manifest.status === "invalid") {
    problems.push("invalid   CONTRACT_SOURCE.json");
  } else {
    const recorded = manifest.data;
    const expectedKeys = Object.keys(expectedDesc.hashes);
    const recordedKeys = Object.keys(recorded.files);
    const hashesMatch =
      expectedKeys.length === recordedKeys.length &&
      expectedKeys.every((key) => recorded.files[key] === expectedDesc.hashes[key]);
    if (
      recorded.overallSha256 !== expectedDesc.overall ||
      recorded.contractVersion !== canonical.version ||
      !hashesMatch
    ) {
      problems.push("stale     CONTRACT_SOURCE.json");
    }
  }

  return {
    name: "bycoda-cloud",
    status: problems.length ? "drifted" : "ok",
    root: cloudRoot,
    problems,
    updateCommand,
  };
}

/**
 * Compares canonical `packages/account-contracts` against present sibling copies
 * (`mobile` and `../bycoda-cloud`) using plain `fs` reads.
 */
export function checkAccountContractsSync({
  root = defaultRoot,
  mobileRoot = path.join(root, "mobile"),
  cloudRoot = path.resolve(root, "..", "bycoda-cloud"),
  canonicalFiles,
} = {}) {
  const canonical = loadCanonical(root, canonicalFiles);
  const targets = [
    checkMobileTarget({ canonical, root, mobileRoot }),
    checkCloudTarget({ canonical, root, cloudRoot }),
  ];
  return {
    contractVersion: canonical.version,
    targets,
    success: targets.every((target) => target.status !== "drifted"),
  };
}

export function formatAccountContractsSyncFailure(report) {
  const lines = [`Account contracts drift detected (canonical ${report.contractVersion}):`];
  for (const target of report.targets) {
    if (target.status !== "drifted") continue;
    lines.push(
      `- ${target.name} (${target.problems.length} mismatch${target.problems.length === 1 ? "" : "es"}):`,
    );
    for (const problem of target.problems) lines.push(`    ${problem}`);
    lines.push(`  Run: ${target.updateCommand}`);
  }
  return lines.join("\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const json = args.length === 1 && args[0] === "--json";
  if (args.length > 0 && !json) {
    throw new Error("Usage: node scripts/checks/check-account-contracts-sync.mjs [--json]");
  }
  const mobileRoot = process.env.BYCODA_MOBILE_DIR
    ? path.resolve(process.env.BYCODA_MOBILE_DIR)
    : path.join(defaultRoot, "mobile");
  const cloudRoot = process.env.BYCODA_CLOUD_DIR
    ? path.resolve(process.env.BYCODA_CLOUD_DIR)
    : path.resolve(defaultRoot, "..", "bycoda-cloud");
  const report = checkAccountContractsSync({ root: defaultRoot, mobileRoot, cloudRoot });
  if (json) {
    console.log(JSON.stringify(report, null, 2));
  } else if (report.success) {
    const summary = report.targets.map((target) => `${target.name}=${target.status}`).join(", ");
    console.log(`Account contracts sync ok (${report.contractVersion}): ${summary}.`);
  } else {
    console.error(formatAccountContractsSyncFailure(report));
  }
  if (!report.success) process.exitCode = 1;
}
