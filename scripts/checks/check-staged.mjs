/** Optional index-only format/lint check. Never edits or stages owner files. */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from "node:fs";
import { dirname, join, relative, resolve, isAbsolute } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { checkUiDrift, formatRegressions, scopeOf } from "./check-ui-drift.mjs";
import { lint as lintConfig } from "./lint-config.mjs";

const defaultRoot = fileURLToPath(new URL("../../", import.meta.url));
const supported = /\.(?:[cm]?[jt]sx?|jsonc?|ya?ml|md|css|html|toml|rs)$/;
const code = /\.[cm]?[jt]sx?$/;
const localeInput =
  /^(?:src\/shared\/i18n\/locales\/.*\.json|src\/.*\.tsx?|src-tauri\/src\/menu\.rs)$/;
export function stagedBlobs(root = defaultRoot) {
  const git = (...args) =>
    execFileSync("git", args, { cwd: root, windowsHide: true, maxBuffer: 32 * 1024 * 1024 });
  const paths = git("diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z")
    .toString("utf8")
    .split("\0")
    .filter(Boolean);
  return (
    paths
      // pnpm owns the generated lockfile and validates it with frozen install;
      // `pnpm check:host-contracts` owns the generated host-contracts manifest (over 2 MB).
      .filter(
        (file) =>
          supported.test(file) &&
          !file.startsWith("vendor/") &&
          file !== "pnpm-lock.yaml" &&
          !file.startsWith("src/shared/model/host-contracts/generated/"),
      )
      .map((file) => {
        if (isAbsolute(file) || file.split(/[\\/]/).includes(".."))
          throw new Error("Invalid staged path");
        const entry = git("ls-files", "--stage", "-z", "--", file)
          .toString("utf8")
          .split("\0")
          .filter(Boolean);
        if (entry.length !== 1) throw new Error(`Unmerged/ambiguous staged file: ${file}`);
        const match = /^100(?:644|755) ([a-f0-9]{40}) 0\t/.exec(entry[0]);
        if (!match) throw new Error(`Only regular resolved files can be checked: ${file}`);
        const bytes = git("cat-file", "blob", match[1]);
        if (bytes.includes(0) || bytes.length > 2 * 1024 * 1024)
          throw new Error(`Binary/oversized staged source needs separate review: ${file}`);
        return { file, text: bytes.toString("utf8") };
      })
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
export function checkStaged({ root = defaultRoot, runTool, checkDrift = checkUiDrift } = {}) {
  const blobs = stagedBlobs(root);
  if (!blobs.length) return { evidence: "staged-source-only", checked: [], success: true };
  const require = createRequire(join(root, "package.json"));
  const tool = (resolver, name, binName) => {
    const manifestPath = resolver.resolve(`${name}/package.json`);
    const { bin } = resolver(manifestPath);
    return resolve(dirname(manifestPath), typeof bin === "string" ? bin : bin[binName]);
  };
  const cache = join(root, "temp/build");
  mkdirSync(cache, { recursive: true });
  const snapshot = mkdtempSync(join(cache, "staged-check-"));
  const location = relative(realpathSync(cache), realpathSync(snapshot));
  if (!location || location.startsWith("..") || isAbsolute(location))
    throw new Error("Unsafe staged snapshot location");
  const checked = [];
  try {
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
            timeout: 30_000,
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
    return {
      evidence: "staged-source-only",
      checked,
      success: true,
      excluded: "Full tests, typecheck, builds, installed/live acceptance",
    };
  } finally {
    rmSync(snapshot, { recursive: true, force: true });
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
