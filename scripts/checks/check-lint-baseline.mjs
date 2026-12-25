import { execFile } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// Required CI gate (and `pnpm check:changed` via --files): lint findings may only fall
// per file and rule. Counts for files absent from the baseline start at zero.
// Lint debt is every rule the `lint` block of vite.config.ts reports as a warning; rules set to "error" are the
// code invariants, which check-invariants.mjs ratchets against its own baseline.
const root = fileURLToPath(new URL("../../", import.meta.url));
const baselinePath = new URL("./lint-baseline.json", import.meta.url);
const LINTABLE = /\.[cm]?[jt]sx?$/;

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
 * whole repository is split across processes.
 */
export async function lintRepository() {
  // oxlint's own list, so ignore files and ignorePatterns select exactly what `vp lint .` does.
  const files = (await oxlint([".", "--debug=files"])).split(/\r?\n/).filter(Boolean);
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

async function lint(files) {
  const diagnostics = files
    ? JSON.parse(await oxlint([...files, "--format", "json"])).diagnostics
    : await lintRepository();
  return diagnostics.filter((diagnostic) => diagnostic.severity !== "error");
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
  const counts = {};
  const owners = {};
  if (files?.length !== 0) {
    for (const diagnostic of await lint(files)) {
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
  if (!files)
    for (const [owner, count] of Object.entries(owners).sort((a, b) => b[1] - a[1]))
      console.log(`${count}\t${owner}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href)
  await main(process.argv.slice(2));
