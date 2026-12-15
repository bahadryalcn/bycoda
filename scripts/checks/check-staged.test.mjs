import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { checkStaged, stagedBlobs } from "./check-staged.mjs";

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "bycoda-staged-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync("git", args, {
      cwd: root,
      windowsHide: true,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  git("init", "-q");
  return { root, git };
}
test("reads the index version and never rewrites a partially staged working file", (t) => {
  const { root, git } = fixture(t);
  writeFileSync(join(root, "file.ts"), "export const value = 1;\n");
  writeFileSync(join(root, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
  git("add", "file.ts", "pnpm-lock.yaml");
  writeFileSync(join(root, "file.ts"), "owner's unstaged draft\n");
  const indexBefore = git("write-tree");
  const seen = [];
  const report = checkStaged({
    root,
    runTool(name, args, input) {
      seen.push({ name, args, input });
      return { status: 0, stdout: name === "oxfmt" ? input : "", stderr: "" };
    },
  });
  assert.equal(report.success, true);
  assert.deepEqual(report.checked, ["file.ts"]);
  assert.equal(seen[0].input, "export const value = 1;\n");
  assert.equal(seen[1].args.at(-1), "file.ts");
  assert.equal(readFileSync(join(root, "file.ts"), "utf8"), "owner's unstaged draft\n");
  assert.equal(git("write-tree"), indexBefore);
});
test("reads multiple batches without losing byte boundaries or order", (t) => {
  const { root, git } = fixture(t);
  for (let index = 0; index < 13; index++) {
    const text = index === 0 ? "" : "// TÃ¼rkÃ§e " + index + "\n";
    writeFileSync(join(root, "file-" + index + ".ts"), text);
  }
  git("add", ".");
  const blobs = stagedBlobs(root);
  assert.equal(blobs.length, 13);
  const emptyBlob = blobs.find(({ file }) => file === "file-0.ts");
  assert.deepEqual(emptyBlob, { file: "file-0.ts", text: "" });
  assert.deepEqual(blobs.at(-1), { file: "file-9.ts", text: "// TÃ¼rkÃ§e 9\n" });
});
test("skips the generated host-contracts manifest even when it is oversized", (t) => {
  const { root, git } = fixture(t);
  const dir = join(root, "src/shared/model/host-contracts/generated");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "manifest.json"), JSON.stringify({ pad: "x".repeat(3 * 1024 * 1024) }));
  git("add", "src/shared/model/host-contracts/generated/manifest.json");
  assert.deepEqual(stagedBlobs(root), []);
});
test("formatter changes and lint failures remain honest failures without staging", (t) => {
  const { root, git } = fixture(t);
  writeFileSync(join(root, "file.ts"), "const value=1\n");
  git("add", "file.ts");
  assert.throws(
    () => checkStaged({ root, runTool: () => ({ status: 0, stdout: "const value = 1;\n" }) }),
    /Format the staged/,
  );
  assert.throws(
    () =>
      checkStaged({
        root,
        runTool: (name, args, input) => ({
          status: name === "oxfmt" ? 0 : 1,
          stdout: input,
          stderr: "fixture lint failure",
        }),
      }),
    /Staged lint failed/,
  );
  assert.equal(stagedBlobs(root)[0].text, "const value=1\n");
});
test("lint errors the committed version already has do not block; added ones do", (t) => {
  const { root, git } = fixture(t);
  writeFileSync(join(root, "file.ts"), "export const value = 1;\n");
  git("add", "file.ts");
  git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "base");
  writeFileSync(join(root, "file.ts"), "export const value = 2;\n");
  git("add", "file.ts");
  const diagnostics = (count) =>
    JSON.stringify({
      diagnostics: Array.from({ length: count }, (_, index) => ({
        code: "bycoda(rule)",
        severity: "error",
        message: `finding ${index}`,
        labels: [{ span: { line: index + 1 } }],
      })),
    });
  const run = (stagedCount, committedCount) => {
    const lints = [stagedCount, committedCount];
    return checkStaged({
      root,
      runTool: (name, args, input) =>
        name === "oxfmt"
          ? { status: 0, stdout: input }
          : (() => {
              const count = lints.shift();
              return { status: count ? 1 : 0, stdout: diagnostics(count), stderr: "" };
            })(),
    });
  };
  assert.equal(run(2, 2).success, true);
  assert.throws(
    () => run(2, 1),
    /errors above the committed version:\n {2}bycoda\(rule\) 1: finding 0/,
  );
});
test("checks staged Rust formatting with rustfmt and locales when locale inputs change", (t) => {
  const { root, git } = fixture(t);
  mkdirSync(join(root, "src-tauri/src"), { recursive: true });
  mkdirSync(join(root, "scripts/i18n"), { recursive: true });
  writeFileSync(join(root, "scripts/i18n/check-locales.mjs"), "// fixture\n");
  writeFileSync(join(root, "src-tauri/src/menu.rs"), "fn main() {}\n");
  git("add", "src-tauri/src/menu.rs");
  const seen = [];
  const report = checkStaged({
    root,
    runTool(name, args, input) {
      seen.push({ name, args, input });
      return { status: 0, stdout: "", stderr: "" };
    },
  });
  assert.equal(report.success, true);
  assert.deepEqual(
    seen.map((entry) => entry.name),
    ["rustfmt", "locales"],
  );
  assert.equal(seen[0].input, "fn main() {}\n");
  assert.throws(
    () =>
      checkStaged({
        root,
        runTool: (name) => ({
          status: name === "rustfmt" ? 1 : 0,
          stdout: "",
          stderr: "Diff in stdin",
        }),
      }),
    /Staged Rust formatting failed/,
  );
  assert.throws(
    () =>
      checkStaged({
        root,
        runTool: (name) => ({
          status: name === "locales" ? 1 : 0,
          stdout: "",
          stderr: "Missing source: Hello",
        }),
      }),
    /Staged locales check failed/,
  );
});

test("checks staged account-contracts against present sibling copies and allows absent ones", (t) => {
  const parent = mkdtempSync(join(tmpdir(), "bycoda-staged-contracts-"));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const root = join(parent, "monocode");
  const cloudRoot = join(parent, "bycoda-cloud");
  mkdirSync(join(root, "packages/account-contracts/src"), { recursive: true });
  const git = (...args) =>
    execFileSync("git", args, {
      cwd: root,
      windowsHide: true,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  git("init", "-q");
  const pkg = JSON.stringify(
    {
      name: "@bycoda/account-contracts",
      version: "0.1.0",
      private: true,
      type: "module",
      dependencies: { zod: "4.6.7" },
    },
    null,
    2,
  );
  writeFileSync(join(root, "packages/account-contracts/package.json"), `${pkg}\n`);
  writeFileSync(
    join(root, "packages/account-contracts/src/index.ts"),
    'export * from "./version.ts";\n',
  );
  writeFileSync(
    join(root, "packages/account-contracts/src/version.ts"),
    'export const CONTRACT_VERSION = "0.12.0";\n',
  );
  writeFileSync(join(root, "packages/account-contracts/src/extra.ts"), "export const x = 1;\n");
  writeFileSync(join(root, "unrelated.ts"), "export const ok = true;\n");
  git("add", ".");
  git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "base");

  // Absent siblings (public CI): staged canonical change passes.
  writeFileSync(
    join(root, "packages/account-contracts/src/index.ts"),
    'export * from "./version.ts";\nexport const added = 1;\n',
  );
  git("add", "packages/account-contracts/src/index.ts");
  const passTool = (name, _args, input) => ({
    status: 0,
    stdout: name === "oxfmt" ? input : "",
    stderr: "",
  });
  assert.equal(checkStaged({ root, runTool: passTool }).success, true);

  // Present stale bycoda-cloud sibling: fails with update instruction without mutating index.
  mkdirSync(join(cloudRoot, "packages/account-contracts/src"), { recursive: true });
  writeFileSync(join(cloudRoot, "package.json"), '{"name":"bycoda-cloud","private":true}\n');
  writeFileSync(join(cloudRoot, "packages/account-contracts/package.json"), `${pkg}\n`);
  writeFileSync(
    join(cloudRoot, "packages/account-contracts/src/index.ts"),
    'export * from "./version.ts";\n',
  );
  writeFileSync(
    join(cloudRoot, "packages/account-contracts/src/version.ts"),
    'export const CONTRACT_VERSION = "0.12.0";\n',
  );
  writeFileSync(
    join(cloudRoot, "packages/account-contracts/src/extra.ts"),
    "export const x = 1;\n",
  );
  assert.throws(
    () => checkStaged({ root, runTool: passTool }),
    /Account contracts drift detected[\s\S]*Run: node \.\.\/bycoda-cloud\/scripts\/sync-contracts\.mjs/,
  );

  // Unrelated staged file does not fail even when sibling copy is stale.
  git("reset", "-q", "HEAD", "--", "packages/account-contracts/src/index.ts");
  writeFileSync(join(root, "unrelated.ts"), "export const ok = false;\n");
  git("add", "unrelated.ts");
  assert.equal(checkStaged({ root, runTool: passTool }).success, true);

  // Staged deletion of a canonical contract file still triggers the drift guard.
  git("reset", "-q", "HEAD", "--", "unrelated.ts");
  git("rm", "-q", "packages/account-contracts/src/extra.ts");
  assert.throws(() => checkStaged({ root, runTool: passTool }), /extra {5}src\/extra\.ts/);
});
