import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import {
  hostTestSelection,
  macosHostTests,
  portableHostTests,
  windowsHostTests,
} from "./host-test-selection.mjs";

test("only unchanged reviewed graphs move out of all-OS integration coverage", () => {
  const root = mkdtempSync(join(tmpdir(), "bycoda-host-selection-"));
  try {
    mkdirSync(join(root, "host"));
    const source = "export const value = 1;\n";
    const hash = createHash("sha256").update(source).digest("hex");
    writeFileSync(join(root, "host/pure.test.ts"), source.replaceAll("\n", "\r\n"));
    writeFileSync(join(root, "host/pure.ts"), source);
    const manifest = {
      schemaVersion: 1,
      tests: [
        {
          file: "host/pure.test.ts",
          sources: {
            "host/pure.test.ts": hash,
            "host/pure.ts": hash,
          },
        },
      ],
    };
    assert.deepEqual(portableHostTests(root, manifest), ["host/pure.test.ts"]);
    assert.deepEqual(hostTestSelection("portable", root, manifest).include, ["host/pure.test.ts"]);
    assert.deepEqual(hostTestSelection("integration", root, manifest).exclude, [
      "host/pure.test.ts",
    ]);
    // A new OS import anywhere in the reviewed graph invalidates the review.
    writeFileSync(join(root, "host/pure.ts"), 'import os from "node:os";\n');
    assert.deepEqual(portableHostTests(root, manifest), []);
    assert.deepEqual(hostTestSelection("integration", root, manifest).exclude, []);
    rmSync(join(root, "host/pure.ts"));
    assert.deepEqual(portableHostTests(root, manifest), []);
    assert.deepEqual(hostTestSelection("all", root, manifest), {
      include: ["host/**/*.test.ts"],
      exclude: [],
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the macOS scope keeps tests that name macOS or import a Host source branching on darwin", () => {
  const root = mkdtempSync(join(tmpdir(), "bycoda-host-macos-"));
  const write = (file, text) => writeFileSync(join(root, file), text);
  try {
    mkdirSync(join(root, "host/feature/node_modules/pkg"), { recursive: true });
    mkdirSync(join(root, "host/folder"));
    mkdirSync(join(root, "src"));
    write("host/plain.ts", "export const plain = 1;\n");
    write("host/branch.ts", 'export const mac = process.platform === "darwin";\n');
    write("host/folder/index.ts", "export const open = process.platform === 'darwin';\n");
    write("host/deep.ts", 'export { mac } from "./branch.js";\n');
    write("src/shared.ts", 'export type Platform = "darwin" | "linux";\n');
    write("host/plain.test.ts", 'import { plain } from "./plain";\n');
    write("host/named.test.ts", 'import { plain } from "./plain";\n// reads the Keychain\n');
    write("host/feature/js.test.ts", 'import { mac } from "../branch.js";\n');
    write("host/feature/dynamic.test.ts", 'const load = () => import("../folder");\n');
    write("host/feature/mocked.test.ts", 'vi.mock("../branch", () => ({}));\n');
    write("host/feature/node_modules/pkg/pkg.test.ts", "// darwin\n");
    // Only a test's own imports count, and only Host sources.
    write("host/deep.test.ts", 'import { mac } from "./deep";\n');
    write("host/shared.test.ts", 'import type { Platform } from "../src/shared";\n');
    write("host/portable.test.ts", "// launchd\n");
    const selected = [
      "host/feature/dynamic.test.ts",
      "host/feature/js.test.ts",
      "host/named.test.ts",
      "host/portable.test.ts",
    ];
    assert.deepEqual(macosHostTests(root), selected);
    const text = "// launchd\n";
    const manifest = {
      schemaVersion: 1,
      tests: [
        {
          file: "host/portable.test.ts",
          sources: { "host/portable.test.ts": createHash("sha256").update(text).digest("hex") },
        },
      ],
    };
    // macOS runs integration after the merge, so the subset never adds a portable file.
    assert.deepEqual(hostTestSelection("macos", root, manifest), {
      include: selected.slice(0, 3),
      exclude: [],
    });
    for (const file of selected.slice(0, 3)) write(file, "export {};\n");
    assert.deepEqual(hostTestSelection("macos", root, manifest).include, [
      "host/__no_macos_specific_tests__.test.ts",
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the maintained macOS and Windows scopes are real, bounded subsets of the Host tests", () => {
  const { include: macosInclude, exclude: macosExclude } = hostTestSelection("macos");
  assert.deepEqual(macosExclude, []);
  assert(macosInclude.includes("host/native-authority/deployment.test.ts"));
  assert(macosInclude.every((file) => /^host\/.+\.test\.ts$/.test(file)));
  // The scope exists to spare the scarce macOS runners; past this it no longer does.
  assert(
    macosInclude.length > 40 && macosInclude.length < 400,
    `macOS scope: ${macosInclude.length} files`,
  );

  const { include: winInclude, exclude: winExclude } = hostTestSelection("windows");
  assert.deepEqual(winExclude, []);
  assert(winInclude.every((file) => /^host\/.+\.test\.ts$/.test(file)));
  assert(
    winInclude.length > 100 && winInclude.length < 600,
    `Windows scope: ${winInclude.length} files`,
  );
  assert.deepEqual(
    windowsHostTests().filter((file) => !portableHostTests().includes(file)),
    winInclude,
  );
});

test("invalid scopes and ambiguous or escaping review entries fail closed", () => {
  assert.throws(() => hostTestSelection("integation"), /Unknown/);
  assert.throws(() => portableHostTests(".", { schemaVersion: 2, tests: [] }), /Invalid/);
  const entry = { file: "host/x.test.ts", sources: { "host/x.test.ts": "digest" } };
  assert.throws(
    () => portableHostTests(".", { schemaVersion: 1, tests: [entry, entry] }),
    /duplicate/,
  );
  assert.throws(
    () =>
      portableHostTests(".", {
        schemaVersion: 1,
        tests: [
          {
            file: "host/x.test.ts",
            sources: { "../outside": "digest", "host/x.test.ts": "digest" },
          },
        ],
      }),
    /escapes/,
  );
});

test("the maintained manifest selects only unique Host test paths", () => {
  const selected = portableHostTests();
  assert(selected.every((file) => /^host\/.+\.test\.ts$/.test(file)));
  assert.equal(new Set(selected).size, selected.length);
});
