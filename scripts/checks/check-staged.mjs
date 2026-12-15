/** Optional index-only format/lint check. Never edits or stages owner files. */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from "node:fs";
import { dirname, join, relative, resolve, isAbsolute } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { checkUiDrift, formatRegressions, scopeOf } from "./check-ui-drift.mjs";
import {
  CANONICAL_PREFIX,
  checkAccountContractsSync,
  formatAccountContractsSyncFailure,
} from "./check-account-contracts-sync.mjs";
import { lint as lintConfig } from "./lint-config.mjs";

const defaultRoot = fileURLToPath(new URL("../../", import.meta.url));
const supported = /\.(?:[cm]?[jt]sx?|jsonc?|ya?ml|md|css|html|toml|rs)$/;
const code = /\.[cm]?[jt]sx?$/;
const localeInput =
  /^(?:src\/shared\/i18n\/locales\/.*\.json|src\/.*\.tsx?|src-tauri\/src\/menu\.rs)$/;
function runGit(root, args, input) {
  return execFileSync("git", args, {
    cwd: root,
    input,
    windowsHide: true,
    maxBuffer: 32 * 1024 * 1024,
  });
}

function readIndexBlobs(root, objects) {
  const files = [];
  // Bound each response below maxBuffer for accepted blobs, even when the commit is large.
  for (let index = 0; index < objects.length; index += 12) {
    const batch = objects.slice(index, index + 12);
    const output = runGit(
      root,
      ["cat-file", "--batch"],
      batch.map(({ hash }) => hash).join("\n") + "\n",
    );
    let offset = 0;
    for (const { file, hash } of batch) {
      const lineEnd = output.indexOf(10, offset);
      const [object, type, rawSize] = output.toString("ascii", offset, lineEnd).split(" ");
      const size = Number(rawSize);
      const end = lineEnd + 1 + size;
      if (
        lineEnd < 0 ||
        object !== hash ||
        type !== "blob" ||
        !Number.isSafeInteger(size) ||
        size < 0 ||
        output[end] !== 10
      )
        throw new Error(`Could not read staged blob: ${file}`);
      const bytes = output.subarray(lineEnd + 1, end);
      const isLocaleCatalog = /^src\/shared\/i18n\/locales\/[^/]+\.json$/.test(file);
      if (bytes.includes(0) || (!isLocaleCatalog && size > 2 * 1024 * 1024))
        throw new Error(`Binary/oversized staged source needs separate review: ${file}`);
      files.push({ file, text: bytes.toString("utf8") });
      offset = end + 1;
    }
  }
  return files;
}

function indexHashes(root, pathspecs = []) {
  const args = ["ls-files", "--stage", "-z", ...(pathspecs.length ? ["--", ...pathspecs] : [])];
  const entries = new Map();
  for (const entry of runGit(root, args).toString("utf8").split("\0")) {
    if (!entry) continue;
    const tab = entry.indexOf("\t");
    const file = entry.slice(tab + 1);
    const match = /^100(?:644|755) ([a-f0-9]{40}) 0$/.exec(entry.slice(0, tab));
    entries.set(file, entries.has(file) ? undefined : match?.[1]);
  }
  return entries;
}

export function stagedBlobs(root = defaultRoot) {
  const paths = runGit(root, ["diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z"])
    .toString("utf8")
    .split("\0")
    // Generated files have their own verification commands.
    .filter(
      (file) =>
        supported.test(file) &&
        !file.startsWith("vendor/") &&
        file !== "pnpm-lock.yaml" &&
        !file.startsWith("src/shared/model/host-contracts/generated/"),
    );
  if (!paths.length) return [];
  const entries = indexHashes(root);
  const objects = paths.map((file) => {
    if (isAbsolute(file) || file.split(/[\\/]/).includes(".."))
      throw new Error("Invalid staged path");
    const hash = entries.get(file);
    if (!hash) throw new Error(`Only regular resolved staged files can be checked: ${file}`);
    return { file, hash };
  });
  return readIndexBlobs(root, objects);
}

function stagedContractChangedPaths(root) {
  return runGit(root, [
    "diff",
    "--cached",
    "--name-only",
    "-z",
    "--",
    "packages/account-contracts/src",
    "packages/account-contracts/package.json",
  ])
    .toString("utf8")
    .split("\0")
    .filter(Boolean);
}

function stagedContractFiles(root) {
  const entries = indexHashes(root, [
    "packages/account-contracts/package.json",
    "packages/account-contracts/src",
  ]);
  const objects = [...entries].map(([file, hash]) => {
    if (!hash) throw new Error(`Only regular resolved staged files can be checked: ${file}`);
    return { file, hash };
  });
  return new Map(
    readIndexBlobs(root, objects).map(({ file, text }) => [
      file.slice(CANONICAL_PREFIX.length),
      text,
    ]),
  );
}

/** Error diagnostics per rule from `oxlint --format json`; undefined when the output is not JSON. */
export function lintErrors(output) {
  let parsed;
  try {
    parsed = JSON.parse(output);
  } catch {
    return undefined;
  }
  if (!Array.isArray(parsed?.diagnostics)) return undefined;
  const byRule = new Map();
  for (const diagnostic of parsed.diagnostics) {
    if (diagnostic.severity !== "error") continue;
    const rule = String(diagnostic.code ?? "unknown");
    byRule.set(rule, [...(byRule.get(rule) ?? []), diagnostic]);
  }
  return byRule;
}
function committedText(root, file) {
  try {
    return execFileSync("git", ["show", `HEAD:${file}`], {
      cwd: root,
      windowsHide: true,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 32 * 1024 * 1024,
    });
  } catch {
    return undefined;
  }
}
export function checkStaged({
  root = defaultRoot,
  runTool,
  checkDrift = checkUiDrift,
  checkContractsSync = checkAccountContractsSync,
} = {}) {
  const blobs = stagedBlobs(root);
  const contractPaths = stagedContractChangedPaths(root);
  if (!blobs.length && !contractPaths.length)
    return { evidence: "staged-source-only", checked: [], success: true };
  let snapshot = null;
  const checked = [];
  try {
    if (blobs.length) {
      const require = createRequire(join(root, "package.json"));
      const tool = (resolver, name, binName) => {
        const manifestPath = resolver.resolve(`${name}/package.json`);
        const { bin } = resolver(manifestPath);
        return resolve(dirname(manifestPath), typeof bin === "string" ? bin : bin[binName]);
      };
      const cache = join(root, "temp/build");
      mkdirSync(cache, { recursive: true });
      snapshot = mkdtempSync(join(cache, "staged-check-"));
      const location = relative(realpathSync(cache), realpathSync(snapshot));
      if (!location || location.startsWith("..") || isAbsolute(location))
        throw new Error("Unsafe staged snapshot location");
      let execute = runTool;
      if (!execute) {
        const vp = tool(require, "vite-plus", "vp");
        const viteRequire = createRequire(require.resolve("vite-plus/package.json"));
        const oxlint = tool(viteRequire, "oxlint", "oxlint");
        // Lint from the snapshot root so temp/** does not hide the staged files
        // and the configured path-specific rules match their repository paths.
        writeFileSync(
          join(snapshot, ".oxlintrc.json"),
          JSON.stringify({
            ...lintConfig,
            jsPlugins: lintConfig.jsPlugins.map((plugin) => ({
              ...plugin,
              specifier: require.resolve(plugin.specifier),
            })),
          }),
        );
        execute = (name, args, input) => {
          if (name === "rustfmt") {
            return spawnSync("rustfmt", args, {
              cwd: root,
              input,
              encoding: "utf8",
              windowsHide: true,
              timeout: 30_000,
              maxBuffer: 4 * 1024 * 1024,
            });
          }
          if (name === "locales") {
            return spawnSync(process.execPath, args, {
              cwd: root,
              encoding: "utf8",
              windowsHide: true,
              timeout: 60_000,
              maxBuffer: 4 * 1024 * 1024,
            });
          }
          return spawnSync(
            process.execPath,
            [...(name === "oxfmt" ? [vp, "fmt"] : [oxlint]), ...args],
            {
              cwd: name === "oxfmt" ? root : snapshot,
              input,
              encoding: "utf8",
              windowsHide: true,
              timeout: name === "oxfmt" ? 30_000 : 120_000,
              maxBuffer: 4 * 1024 * 1024,
            },
          );
        };
      }
      for (const { file, text } of blobs) {
        if (file.endsWith(".rs")) {
          const format = execute("rustfmt", ["--edition", "2021", "--check"], text);
          if (format.error || format.status !== 0)
            throw new Error(
              `Staged Rust formatting failed: ${file}: ${format.error?.message || format.stderr || format.stdout || "run cargo fmt"}`,
            );
          checked.push(file);
          continue;
        }
        const format = execute("oxfmt", ["--stdin-filepath", file], text);
        if (format.error || format.status !== 0)
          throw new Error(
            `Staged formatting failed: ${file}: ${format.error?.message ?? format.stderr}`,
          );
        if (format.stdout !== text)
          throw new Error(
            `Format the staged version of ${file}; working files and index were not changed`,
          );
        if (code.test(file)) {
          const copy = resolve(snapshot, file);
          const within = relative(snapshot, copy);
          if (within.startsWith("..") || isAbsolute(within))
            throw new Error("Staged snapshot escaped its root");
          mkdirSync(dirname(copy), { recursive: true });
          const lintText = (source) => {
            writeFileSync(copy, source);
            return execute("oxlint", [
              "--no-ignore",
              "--format",
              "json",
              "--tsconfig",
              join(root, "tsconfig.json"),
              file,
            ]);
          };
          const lint = lintText(text);
          if (lint.error || lint.status !== 0) {
            const failure = new Error(
              `Staged lint failed: ${file}: ${lint.error?.message || lint.stderr || lint.stdout || "lint error"}`,
            );
            const staged = lint.error ? undefined : lintErrors(lint.stdout);
            if (!staged) throw failure;
            // Errors the committed version already has are debt the invariant and lint
            // baselines ratchet; only errors this change adds block the commit.
            const committed = committedText(root, file);
            const before =
              committed === undefined ? new Map() : lintErrors(lintText(committed).stdout);
            if (!before) throw failure;
            const added = [...staged].filter(
              ([rule, list]) => list.length > (before.get(rule)?.length ?? 0),
            );
            if (added.length)
              throw new Error(
                `Staged lint failed: ${file}: errors above the committed version:\n${added
                  .flatMap(([rule, list]) =>
                    list.map((d) => `  ${rule} ${d.labels?.[0]?.span?.line ?? "?"}: ${d.message}`),
                  )
                  .join("\n")}`,
              );
          }
        }
        checked.push(file);
      }
      // UI drift ratchet over the staged text of src files only; the rest of src supplies the
      // variable definitions. Counts above ui-drift-baseline.json fail.
      const ui = blobs.filter(({ file }) => scopeOf(file));
      if (ui.length) {
        const drift = checkDrift({
          root,
          overrides: new Map(ui.map(({ file, text }) => [file, text])),
          files: ui.map(({ file }) => file),
        });
        if (!drift.success)
          throw new Error(
            `Staged UI drift (above the baseline):${formatRegressions(drift.regressions)}`,
          );
      }
      if (
        blobs.some(({ file }) => localeInput.test(file)) &&
        existsSync(join(root, "scripts/i18n/check-locales.mjs"))
      ) {
        const locales = execute("locales", [join(root, "scripts/i18n/check-locales.mjs")]);
        if (locales.error || locales.status !== 0)
          throw new Error(
            `Staged locales check failed: ${locales.error?.message || locales.stderr || locales.stdout || "locale error"}`,
          );
      }
    }
    if (contractPaths.length) {
      const sync = checkContractsSync({
        root,
        canonicalFiles: stagedContractFiles(root),
      });
      if (!sync.success) throw new Error(formatAccountContractsSyncFailure(sync));
    }
    return {
      evidence: "staged-source-only",
      checked,
      success: true,
      excluded: "Full tests, typecheck, builds, installed/live acceptance",
    };
  } finally {
    if (snapshot) rmSync(snapshot, { recursive: true, force: true });
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.argv.length > 2)
    throw new Error("Usage: node scripts/checks/check-staged.mjs (read-only)");
  try {
    console.log(JSON.stringify(checkStaged(), null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
