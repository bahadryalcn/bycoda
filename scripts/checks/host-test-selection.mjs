import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve, relative, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";

export const hostTestRoot = fileURLToPath(new URL("../../", import.meta.url));
const reviewed = JSON.parse(
  readFileSync(new URL("./host-portable-tests.json", import.meta.url), "utf8"),
);

export function portableHostTests(root = hostTestRoot, manifest = reviewed) {
  if (manifest.schemaVersion !== 1 || !Array.isArray(manifest.tests))
    throw new Error("Invalid reviewed Host test manifest");
  const portable = [];
  const seen = new Set();
  for (const entry of manifest.tests) {
    if (
      !/^host\/.+\.test\.ts$/.test(entry.file) ||
      seen.has(entry.file) ||
      !entry.sources?.[entry.file]
    )
      throw new Error(`Invalid or duplicate reviewed Host test: ${entry.file}`);
    seen.add(entry.file);
    const unchanged = Object.entries(entry.sources).every(([file, expected]) => {
      const source = resolve(root, file);
      const local = relative(root, source);
      if (
        isAbsolute(local) ||
        local === ".." ||
        local.startsWith("../") ||
        local.startsWith("..\\")
      )
        throw new Error(`Reviewed Host input escapes repository: ${file}`);
      try {
        // Git checkouts may use CRLF. Line endings do not change this review.
        const text = readFileSync(source, "utf8").replace(/\r\n/g, "\n");
        return createHash("sha256").update(text).digest("hex") === expected;
      } catch {
        return false;
      }
    });
    if (unchanged) portable.push(entry.file);
  }
  return portable.sort();
}

// A test names macOS behaviour itself, or directly imports a Host source that
// branches on the platform. Both patterns are broad on purpose: a false match only
// costs runtime. Following the whole import graph selects four files in five (the
// store reaches everything), so only the test's own imports count.
const macosTestMarker = /darwin|mac ?os|launchd|launchctl|keychain|fsevents|apfs|osascript/i;
const darwinBranch = /["'`]darwin["'`]/;
const windowsTestMarker =
  /win32|windows|powershell|pwsh|icacls|conpty|crlf|backslash|cmd\.exe|taskkill|named ?pipe|schtasks|appdata|pathext|guardian|symlink|junction/i;
const win32Branch = /["'`]win32["'`]/;
const relativeImport =
  /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)["'](\.{1,2}\/[^"']*|\.{1,2})["']/g;

const sourceExtensions = [".ts", ".tsx", ".mts", ".mjs", ".js"];

function platformHostTests(root, testMarker, branchPattern) {
  const host = join(root, "host");
  // One directory listing answers every import lookup without a stat per candidate.
  const files = new Set(
    readdirSync(host, { recursive: true })
      .filter((entry) => !/(^|[\\/])node_modules[\\/]/.test(entry))
      .map((entry) => join(host, entry)),
  );
  const branches = new Map();
  const branchesOnPlatform = (file) => {
    if (!branches.has(file)) branches.set(file, branchPattern.test(readFileSync(file, "utf8")));
    return branches.get(file);
  };
  const imported = (test, specifier) => {
    const base = resolve(dirname(test), specifier);
    const stem = base.replace(/\.[cm]?js$/, "");
    return [
      ...(sourceExtensions.some((extension) => base.endsWith(extension)) ? [base] : []),
      ...sourceExtensions.map((extension) => stem + extension),
      ...sourceExtensions.map((extension) => join(base, `index${extension}`)),
    ].find((candidate) => files.has(candidate));
  };
  return [...files]
    .filter((file) => file.endsWith(".test.ts"))
    .filter((test) => {
      const text = readFileSync(test, "utf8");
      if (testMarker.test(text)) return true;
      for (const [, specifier] of text.matchAll(relativeImport)) {
        const source = imported(test, specifier);
        if (source && branchesOnPlatform(source)) return true;
      }
      return false;
    })
    .map((test) => relative(root, test).replaceAll("\\", "/"))
    .sort();
}

// Pull requests and routine main pushes run these platform-specific subsets on
// macOS and Windows; Linux runs every file, and release/merge-queue/nightly/manual
// runs execute the full integration scope on all three OSes.
export function macosHostTests(root = hostTestRoot) {
  return platformHostTests(root, macosTestMarker, darwinBranch);
}

export function windowsHostTests(root = hostTestRoot) {
  return platformHostTests(root, windowsTestMarker, win32Branch);
}

export const hostTestScopes = ["all", "portable", "integration", "macos", "windows"];

export function hostTestSelection(scope = "all", root = hostTestRoot, manifest = reviewed) {
  if (!hostTestScopes.includes(scope)) throw new Error(`Unknown BYCODA_HOST_TEST_SCOPE: ${scope}`);
  if (scope === "all") return { include: ["host/**/*.test.ts"], exclude: [] };
  const portable = portableHostTests(root, manifest);
  if (scope === "macos") {
    // A subset of integration: reviewed portable graphs stay Linux-only.
    const selected = macosHostTests(root).filter((file) => !portable.includes(file));
    return {
      include: selected.length ? selected : ["host/__no_macos_specific_tests__.test.ts"],
      exclude: [],
    };
  }
  if (scope === "windows") {
    const selected = windowsHostTests(root).filter((file) => !portable.includes(file));
    return {
      include: selected.length ? selected : ["host/__no_windows_specific_tests__.test.ts"],
      exclude: [],
    };
  }
  return scope === "portable"
    ? {
        include: portable.length ? portable : ["host/__no_reviewed_portable_tests__.test.ts"],
        exclude: [],
      }
    : { include: ["host/**/*.test.ts"], exclude: portable };
}
