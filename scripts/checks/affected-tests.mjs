/**
 * Selects the Web and Host test files that a pull request can affect. Pushes to main,
 * the schedule, releases and manual runs never use it: they run every file.
 *
 * A wrong extra edge only costs time and a missing one hides a failure until main, so
 * every doubt selects more: each quoted path counts as a dependency, a test that finds
 * repository files at run time always runs, and an unknown input selects everything.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repositoryRoot = fileURLToPath(new URL("../../", import.meta.url));

export const suites = {
  web: {
    test: /^(?:src\/.+\.test\.tsx?|packages\/.+\.test\.ts)$/,
    // Vitest loads these before every test file.
    setup: ["vitest.config.ts", "tests/browser/support/happy-dom-setup.ts"],
  },
  host: { test: /^host\/.+\.test\.ts$/, setup: ["host/vitest.config.ts"] },
};

const source = /\.[cm]?[jt]sx?$/;
const extensions = [
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".mjs",
  ".js",
  ".jsx",
  ".cjs",
  ".json",
  ".d.ts",
  ".d.mts",
];
// Only a change to one of these can be judged by who refers to it. Test files of other
// suites, documents and Rust are read by tests that name them or that always run.
const judged =
  /^(?:src|host|packages|public|docs|\.agents|mobile|src-tauri|tests\/browser)\/|^[^/]+\.md$|^LICENSE$|^scripts\/.+\.test\.(?:mjs|cjs|ts)$|^\.github\/(?:CI\.md$|ISSUE_TEMPLATE\/|scripts\/)/;
const packageInput =
  /(?:^|\/)(?:package\.json|tsconfig[^/]*\.json|vite(?:st)?\.config\.[^/]+|build\.mjs|package\.mjs)$/;
const testSide = /\.test\.|test-?support|\.fixture\.|\/fixtures?\/|^tests\/|^scripts\//i;
// A test-side module that works out where the repository or the built Host is can read
// any file, so the graph cannot see what it depends on.
const readsRepository =
  /import\.meta\.(?:url|dirname|filename|glob)|process\.cwd\(\)|\b__dirname\b|build[/\\"',\s]+host\b|bycoda-host/;
// Types are gone at run time; the type checks still cover the whole project.
const typeOnly =
  /\b(?:import|export)\s+type\s+(?:\{[^}]*\}|\*\s+as\s+[\w$]+|[\w$]+)\s*from\s*["'][^"'\n]+["']/g;
const quotedPath =
  /["'`]((?:\.{1,2}\/|@\/|\/?(?:src|host|public|docs|packages|scripts|tests|src-tauri|\.agents|\.github)\/)[^"'`\n]*)["'`]/g;
const isComputed = /[*{]/;
const quotedPackage = /["'`](@bycoda\/[\w-]+)[^"'`\n]*["'`]/g;
const imported = /\b(?:from|import|require)\s*\(?\s*["']((?:\.{1,2}|@)\/[^"'\n]+)["']/g;
// Product code loads files only these ways. Its other strings are data, not dependencies.
const loads = /(?:\b(?:from|import|require|glob(?:<[^>()]*>)?)|URL)\s*\(?\s*$/;

export function dependencyGraph(files, read, packages = new Map()) {
  const known = new Set(files);
  const underDirectory = (directory) => files.filter((file) => file.startsWith(directory));
  const candidates = (base) => {
    const stem = base.replace(/\.[cm]?jsx?$/, "");
    return [
      base,
      ...extensions.map((extension) => base + extension),
      ...(stem === base ? [] : extensions.map((extension) => stem + extension)),
      ...extensions.map((extension) => `${base}/index${extension}`),
    ].filter((file) => known.has(file));
  };
  const resolve = (from, quoted) => {
    const specifier = quoted.replace(/[?#].*$/, "");
    const relative = specifier.startsWith("@/")
      ? `src/${specifier.slice(2)}`
      : specifier.startsWith(".")
        ? path.posix.join(path.posix.dirname(from), specifier)
        : specifier.replace(/^\//, "");
    const computed = relative.search(isComputed);
    if (computed === -1) return candidates(relative);
    // A glob or a template: everything below its fixed folder.
    const folder = relative.slice(0, relative.lastIndexOf("/", computed) + 1);
    return folder ? underDirectory(folder) : [];
  };
  const dependencies = new Map();
  const imports = new Map();
  const readers = new Set();
  for (const file of files) {
    if (!source.test(file)) continue;
    const text = read(file);
    if (text === undefined) continue;
    const runtime = text.replace(typeOnly, "");
    const targets = new Set();
    const anyPath = testSide.test(file) && !file.startsWith("scripts/");
    for (const { 1: quoted, index } of runtime.matchAll(quotedPath)) {
      const exact = /^[.@]/.test(quoted) && !isComputed.test(quoted);
      if (anyPath || exact || loads.test(runtime.slice(Math.max(0, index - 60), index)))
        for (const target of resolve(file, quoted)) targets.add(target);
    }
    for (const [, name] of runtime.matchAll(quotedPackage))
      for (const target of packages.has(name) ? underDirectory(packages.get(name)) : [])
        targets.add(target);
    targets.delete(file);
    dependencies.set(file, targets);
    imports.set(
      file,
      new Set([...runtime.matchAll(imported)].flatMap(([, quoted]) => resolve(file, quoted))),
    );
    if (testSide.test(file) && readsRepository.test(text)) readers.add(file);
  }
  return { dependencies, imports, readers };
}

/** Every file that reaches one of `targets`, the targets included, through `through` files. */
function dependents(dependencies, targets, through = () => true) {
  const importers = new Map();
  for (const [from, files] of dependencies) {
    if (!through(from)) continue;
    for (const to of files) {
      if (!importers.has(to)) importers.set(to, []);
      importers.get(to).push(from);
    }
  }
  const reached = new Set(targets);
  const queue = [...reached];
  while (queue.length)
    for (const importer of importers.get(queue.pop()) ?? [])
      if (!reached.has(importer)) {
        reached.add(importer);
        queue.push(importer);
      }
  return reached;
}

/** `tests: null` means the whole suite. */
export function selectAffectedTests({ suite, changed, files, read, packages }) {
  const { test, setup } = suites[suite];
  const whole = (reason) => ({ suite, tests: null, reason });
  if (!Array.isArray(changed) || changed.length === 0) return whole("The change is unknown");
  const unknown = changed.find((file) => !judged.test(file) || packageInput.test(file));
  if (unknown) return whole(`Shared input: ${unknown}`);
  // A deleted or moved file stays in the graph, so whatever still names it is selected.
  const all = [...new Set([...files, ...changed])].sort();
  const { dependencies, imports, readers } = dependencyGraph(all, read, packages);
  // Only real imports count here: the shard sequencer also names a few test files.
  const loading = dependents(imports, changed);
  const loadedFirst = setup.find((file) => loading.has(file));
  if (loadedFirst) return whole(`Loaded before every test: ${loadedFirst}`);
  const affected = dependents(dependencies, changed);
  // A test runs its helpers, so it reads what they read. Product code that merely names a
  // fixture does not pass this on.
  const reading = dependents(dependencies, readers, (file) => testSide.test(file));
  const existing = new Set(files);
  const tests = all.filter(
    (file) => test.test(file) && existing.has(file) && (affected.has(file) || reading.has(file)),
  );
  return {
    suite,
    tests,
    total: files.filter((file) => test.test(file)).length,
    alwaysRun: tests.filter((file) => reading.has(file)).length,
  };
}

export function affectedTests({ suite, base, root = repositoryRoot }) {
  if (!suites[suite]) throw new Error(`Unknown test suite: ${suite}`);
  const git = (...args) =>
    execFileSync("git", args, {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      maxBuffer: 16 * 1024 * 1024,
    })
      .split("\0")
      .filter(Boolean);
  let changed;
  try {
    changed = git("diff", "--name-only", "--no-renames", "-z", `${base}^{commit}`, "HEAD", "--");
  } catch {
    return { suite, tests: null, reason: `Git could not compare HEAD with ${base}` };
  }
  const files = git("ls-files", "-z").filter((file) => !file.startsWith("mobile/"));
  const read = (file) => {
    try {
      return readFileSync(path.join(root, file), "utf8");
    } catch (error) {
      if (error.code === "ENOENT") return undefined;
      throw error;
    }
  };
  const packages = new Map(
    files
      .filter((file) => /^packages\/[^/]+\/package\.json$/.test(file))
      .map((file) => [JSON.parse(read(file)).name, file.slice(0, -"package.json".length)]),
  );
  return selectAffectedTests({ suite, changed, files, read, packages });
}

/**
 * The files Vitest may run, or undefined for the whole suite. `BYCODA_AFFECTED_TESTS`
 * names the selection this script wrote for the current checkout.
 */
export function selectedTestFiles(suite, env = process.env) {
  if (!env.BYCODA_AFFECTED_TESTS) return undefined;
  const selection = JSON.parse(readFileSync(env.BYCODA_AFFECTED_TESTS, "utf8"));
  if (selection.suite !== suite) throw new Error(`Expected a ${suite} test selection`);
  return selection.tests ?? undefined;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [suite, base, output] = process.argv.slice(2);
  if (!suite || !base || !output)
    throw new Error("Usage: node affected-tests.mjs <web|host> <base> <output.json>");
  const selection = affectedTests({ suite, base });
  mkdirSync(path.dirname(path.resolve(output)), { recursive: true });
  writeFileSync(output, `${JSON.stringify(selection, null, 2)}\n`);
  console.log(
    selection.tests
      ? `${suite}: ${selection.tests.length} of ${selection.total} test files (${selection.alwaysRun} always run)`
      : `${suite}: every test file. ${selection.reason}`,
  );
}
