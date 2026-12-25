import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { affectedTests, selectAffectedTests, selectedTestFiles } from "./affected-tests.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));

function select(tree, changed, { suite = "web", packages } = {}) {
  const files = Object.keys(tree).filter((file) => tree[file] !== undefined);
  return selectAffectedTests({
    suite,
    changed,
    files,
    read: (file) => tree[file],
    packages,
  });
}

const tree = {
  "src/a.ts": "export const a = 1;",
  "src/b.ts": 'import { a } from "./a";\nexport const b = a;',
  "src/direct.test.ts": 'import { a } from "./a";',
  "src/indirect.test.ts": 'import { b } from "@/b";',
  "src/lazy.test.ts": 'await import("./b");',
  "src/mocked.test.ts": 'vi.mock("./a", () => ({}));',
  "src/other.test.ts": 'import { c } from "./c";',
  "src/c.ts": "export const c = 1;",
};

test("a change selects every test that reaches it and no other test", () => {
  assert.deepEqual(select(tree, ["src/a.ts"]).tests, [
    "src/direct.test.ts",
    "src/indirect.test.ts",
    "src/lazy.test.ts",
    "src/mocked.test.ts",
  ]);
  assert.deepEqual(select(tree, ["src/c.ts"]).tests, ["src/other.test.ts"]);
  assert.deepEqual(select(tree, ["src/other.test.ts"]).tests, ["src/other.test.ts"]);
  assert.deepEqual(select(tree, ["docs/guides/chat.md"]).tests, []);
});

test("assets, workers, globs, packages and types resolve as Vite resolves them", () => {
  const files = {
    "public/crew/one/sign.svg": "",
    "src/rig.ts": 'import.meta.glob<string>("../public/crew/one/*.svg", {});',
    "src/rig.test.ts": 'import "./rig";',
    "CHANGELOG.md": "",
    "src/notes.ts": 'import text from "../CHANGELOG.md?raw";',
    "src/notes.test.ts": 'import "./notes.js";',
    "src/job.worker.ts": "",
    "src/job.ts": 'new Worker(new NodeURL(\n  "./job.worker.ts", import.meta.url));',
    "src/job.test.ts": 'import "./job";',
    "packages/core/src/index.ts": "",
    "src/core.test.ts": 'import "@bycoda/core";',
    "src/types.ts": "",
    "src/typed.test.ts": 'import type { A } from "./types";',
  };
  const packages = new Map([["@bycoda/core", "packages/core/"]]);
  const chosen = (file) => select(files, [file], { packages }).tests;
  assert.deepEqual(chosen("public/crew/one/sign.svg"), ["src/rig.test.ts"]);
  assert.deepEqual(chosen("CHANGELOG.md"), ["src/notes.test.ts"]);
  assert.deepEqual(chosen("src/job.worker.ts"), ["src/job.test.ts"]);
  assert.deepEqual(chosen("packages/core/src/index.ts"), ["src/core.test.ts"]);
  assert.deepEqual(chosen("src/types.ts"), []);
});

test("a deleted file still selects the tests that name it", () => {
  const files = { "src/kept.test.ts": 'import "./gone";', "src/free.test.ts": "" };
  assert.deepEqual(select(files, ["src/gone.ts"]).tests, ["src/kept.test.ts"]);
});

test("tests that find repository files at run time always run, also through a helper", () => {
  const files = {
    "host/a.ts": "",
    "host/scan.test.ts": 'readFileSync(join(process.cwd(), name), "utf8");',
    "host/built.test.ts": 'join("build", "host", "x")',
    "host/scan.test-support.ts": "new URL(name, import.meta.url);",
    "host/helped.test.ts": 'import "./scan.test-support";',
    // Product code may locate its own files; that alone reads nothing from the repository.
    "host/product.ts": 'new URL(name, import.meta.url);\nimport "./scan.test-support";',
    "host/plain.test.ts": 'import "./product";',
  };
  const { tests, alwaysRun, total } = select(files, ["host/a.ts"], { suite: "host" });
  assert.deepEqual(tests, ["host/built.test.ts", "host/helped.test.ts", "host/scan.test.ts"]);
  assert.deepEqual([alwaysRun, total], [3, 4]);
});

test("shared, unknown and unresolvable input selects the whole suite", () => {
  for (const file of [
    "pnpm-lock.yaml",
    "vitest.config.ts",
    "host/vitest.config.ts",
    "host/build.mjs",
    "packages/core/package.json",
    "tsconfig.json",
    ".github/workflows/ci.yml",
    ".github/actions/setup-deps/action.yml",
    "scripts/checks/affected-tests.mjs",
    "vendor/anything",
    "brand-new-folder/file.ts",
  ])
    assert.equal(select(tree, ["src/a.ts", file]).tests, null, file);
  assert.equal(select(tree, []).tests, null);
  assert.equal(select(tree, undefined).tests, null);
  assert.equal(affectedTests({ suite: "web", base: "no-such-ref" }).tests, null);
});

test("a change to what Vitest loads first selects the whole suite", () => {
  const files = {
    ...tree,
    "tests/browser/support/happy-dom-setup.ts": 'import "../../../src/a";',
  };
  assert.match(select(files, ["src/b.ts"]).reason ?? "", /^$/);
  assert.match(select(files, ["src/a.ts"]).reason, /happy-dom-setup/);
});

test("the Web and Host jobs fetch the base and select tests on pull requests only", () => {
  const workflow = readFileSync(path.join(root, ".github/workflows/ci.yml"), "utf8");
  for (const suite of ["web", "host"]) {
    const job = workflow.split(new RegExp(`^  ${suite}:$`, "m"))[1].split(/^  [\w-]+:$/m)[0];
    // Without the base commit the selection silently falls back to every test.
    assert.match(job, /fetch-depth: 2/, suite);
    const step = job.split("- name: Select the tests this pull request can affect")[1];
    assert.match(step.split("- name:")[0], /if: github\.event_name == 'pull_request'\n/, suite);
    assert.match(step.split("- name:")[0], new RegExp(`affected-tests\\.mjs ${suite} HEAD\\^1 `));
    // The coverage check must still see every file, so it runs before the selection.
    assert(job.indexOf("test-shards.mjs") < job.indexOf("affected-tests.mjs"), suite);
  }
});

test("Vitest runs exactly the selected files of each Host scope", () => {
  const directory = mkdtempSync(path.join(tmpdir(), "bycoda-affected-"));
  const file = path.join(directory, "selection.json");
  try {
    const list = (scope) =>
      JSON.parse(
        execFileSync(
          process.execPath,
          [
            "--input-type=module",
            "-e",
            'const { default: c } = await import("./host/vitest.config.ts"); console.log(JSON.stringify([c.test.include, c.test.passWithNoTests]));',
          ],
          {
            cwd: root,
            encoding: "utf8",
            env: { ...process.env, BYCODA_AFFECTED_TESTS: file, BYCODA_HOST_TEST_SCOPE: scope },
          },
        ),
      );
    // The first test names Windows behaviour, the second does not.
    const tests = ["host/cli.test.ts", "host/social/facebook-private-reply.test.ts"];
    writeFileSync(file, JSON.stringify({ suite: "host", tests }));
    assert.deepEqual(list("all"), [tests, true]);
    assert.deepEqual(list("windows"), [["host/cli.test.ts"], true]);
    writeFileSync(file, JSON.stringify({ suite: "host", tests: null }));
    assert.deepEqual(list("all"), [["host/**/*.test.ts"], false]);
    assert.throws(() => selectedTestFiles("web", { BYCODA_AFFECTED_TESTS: file }), /web/);
    assert.equal(selectedTestFiles("web", {}), undefined);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
