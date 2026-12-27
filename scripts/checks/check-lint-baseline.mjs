import { execFile } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { detectChanges } from "./ci-changes.mjs";
import { checkInvariants, formatRegressions } from "./check-invariants.mjs";

// Required CI gate (and `pnpm check:changed` via --files): lint findings may only fall
// per file and rule. Counts for files absent from the baseline start at zero.
// Lint debt is every rule the `lint` block of vite.config.ts reports as a warning; rules set to "error" are the
// code invariants, which check-invariants.mjs ratchets against its own baseline. Both read
// the same oxlint output, so CI passes --invariants and lints once for the two gates.
//
//   --invariants      also fail on code invariants, with one oxlint pass for both
//   --changed <ref>   lint only the files changed since <ref>, or everything when the rules changed
//   --files a.ts b.ts lint only these files
//   --update          rewrite the baseline from the tree
const root = fileURLToPath(new URL("../../", import.meta.url));
const baselinePath = new URL("./lint-baseline.json", import.meta.url);
const LINTABLE = /\.[cm]?[jt]sx?$/;
// Every rule reads one file at a time. Only these inputs can change the findings of a file
// that did not change itself.
const LINT_INPUTS =
  /^(?:scripts\/checks\/(?:oxlint-plugin\/|(?:lint-config|check-lint-baseline|check-invariants|check-ui-drift|ci-changes)\.mjs$|(?:lint|invariants)-baseline\.json$)|vite\.config\.ts$|pnpm-(?:lock|workspace)\.yaml$|patches\/|tsconfig[^/]*\.json$|\.ox)/;

/** The changed files to lint, or null when the whole repository has to be linted. */
export function changedLintFiles({ baseSha, files }) {
  if (!baseSha || files.some((file) => LINT_INPUTS.test(file))) return null;
  return files.filter((file) => LINTABLE.test(file));
}

/**
 * Compare per `file|rule` counts with the baseline.
 * Fails on any increase (absent baseline entry = 0).
 */
export function compareLintCounts({ counts, baseline }) {
  const increases = Object.entries(counts)
    .filter(([key, count]) => count > (baseline[key] ?? 0))
    .map(([key, count]) => ({ key, added: count - (baseline[key] ?? 0) }));
  return { increases, failed: increases.length > 0 };
}

function oxlint(args) {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      ["node_modules/vite-plus/bin/vp", "lint", ...args],
      {
        cwd: root,
        // The React Compiler rule allocates heavily; a larger young generation cuts GC work.
        env: {
          ...process.env,
          NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --max-semi-space-size=64`,
        },
        encoding: "utf8",
        windowsHide: true,
        maxBuffer: 32 * 1024 * 1024,
        timeout: 600000,
      },
      (error, stdout, stderr) => {
        // oxlint exits 1 when a rule set to "error" reports; anything else is a tool failure.
        if (error && error.code !== 1) {
          console.error(stderr || error.message);
          process.exit(1);
        }
        resolve(stdout);
      },
    );
  });
}

/**
 * Deal files round-robin into at least `workers` batches, adding batches until each fits
 * on one command line.
 */
export function batchFiles(files, workers, maxChars) {
  const length = (batch) => batch.reduce((sum, file) => sum + file.length + 3, 0);
  let count = Math.max(workers, Math.ceil(length(files) / maxChars));
  for (; ; count++) {
    const batches = Array.from({ length: Math.min(count, files.length) }, (_, start) =>
      files.filter((_, index) => index % count === start),
    );
    if (count >= files.length || batches.every((batch) => length(batch) <= maxChars))
      return batches;
  }
}

/**
 * The react-hooks-js and bycoda rules are JS plugins, which one oxlint process runs on a
 * single JS thread whatever `--threads` says. Every rule reads one file at a time, so the
 * files are split across processes. `only` limits the run to those files.
 */
export async function lintRepository(only) {
  // oxlint's own list, so ignore files and ignorePatterns select exactly what `vp lint .` does.
  const listed = (await oxlint([".", "--debug=files"])).split(/\r?\n/).filter(Boolean);
  const selected = only && new Set(only);
  const files = selected
    ? listed.filter((file) => selected.has(file.replaceAll("\\", "/").replace(/^\.\//, "")))
    : listed;
  const cores = availableParallelism();
  const workers = Math.min(cores, 8);
  // Windows caps a command line at 32767 characters.
  const pending = batchFiles(files, workers, process.platform === "win32" ? 28000 : 1000000);
  const threads = `--threads=${Math.ceil(cores / workers)}`;
  const diagnostics = [];
  let linted = 0;
  const work = async () => {
    for (let batch = pending.pop(); batch; batch = pending.pop()) {
      const report = JSON.parse(await oxlint([...batch, "--format", "json", threads]));
      linted += report.number_of_files;
      diagnostics.push(...report.diagnostics);
    }
  };
  await Promise.all(Array.from({ length: workers }, work));
  if (linted !== files.length) throw new Error(`Linted ${linted} of ${files.length} files`);
  return diagnostics;
}

async function main(argv) {
  const filesAt = argv.indexOf("--files");
  const files =
    filesAt === -1
      ? null
      : argv
          .slice(filesAt + 1)
          .map((file) => path.relative(root, path.resolve(root, file)).replaceAll("\\", "/"))
          .filter((file) => LINTABLE.test(file) && existsSync(path.join(root, file)));
  if (files && argv.includes("--update")) throw new Error("--files never writes the baseline");
  const changedAt = argv.indexOf("--changed");
  const base = argv[changedAt + 1];
  if (changedAt !== -1 && (!base || base.startsWith("--")))
    throw new Error("--changed needs a Git ref");
  if (changedAt !== -1 && (files || argv.includes("--update")))
    throw new Error("--changed only checks, and does not combine with --files");
  const changed = changedAt === -1 ? null : changedLintFiles(detectChanges({ base }));
  if (changed) console.log(`Linting ${changed.length} changed files.`);
  const counts = {};
  const owners = {};
  const scope = files ?? changed;
  let diagnostics = [];
  if (files?.length)
    diagnostics = JSON.parse(await oxlint([...files, "--format", "json"])).diagnostics;
  else if (scope?.length !== 0) diagnostics = await lintRepository(changed);
  for (const diagnostic of diagnostics) {
    if (diagnostic.severity !== "error") {
      const filename = diagnostic.filename.replaceAll("\\", "/");
      const key = `${filename}|${diagnostic.code}`;
      counts[key] = (counts[key] ?? 0) + 1;
      const parts = filename.split("/");
      const owner = parts[0] === "src" ? parts.slice(0, 3).join("/") : parts[0];
      owners[owner] = (owners[owner] ?? 0) + 1;
    }
  }
  if (argv.includes("--update")) {
    writeFileSync(
      baselinePath,
      JSON.stringify(
        { version: 1, counts: Object.fromEntries(Object.entries(counts).sort()) },
        null,
        2,
      ) + "\n",
    );
    console.log("Updated reviewed lint debt counts; review the baseline diff.");
  } else {
    const baseline = JSON.parse(readFileSync(baselinePath, "utf8")).counts;
    const result = compareLintCounts({ counts, baseline });
    for (const { key, added } of result.increases) console.error(`+${added} ${key}`);
    if (result.failed) process.exitCode = 1;
    console.log(`${result.increases.length} increased file/rule counts.`);
  }
  if (argv.includes("--invariants")) {
    const { regressions } = checkInvariants({ root, diagnostics });
    if (regressions.length) {
      console.error(
        `Code invariants: ${regressions.length} bucket(s) above baseline.` +
          formatRegressions(regressions),
      );
      process.exitCode = 1;
    } else console.log("Code invariants: no new findings.");
  }
  if (!scope)
    for (const [owner, count] of Object.entries(owners).sort((a, b) => b[1] - a[1]))
      console.log(`${count}\t${owner}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href)
  await main(process.argv.slice(2));
