import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { classifyChanges, detectChanges, gates, optionsFromArguments } from "./ci-changes.mjs";
import { localOptions, localPlan, localSourceIdentity, scriptTestFiles } from "./check-local.mjs";
import { inventoryRepository } from "./repository-graph.mjs";

/** A hook's GIT_DIR would point these fixture commands at the real repository. */
const fixtureGitEnv = () =>
  Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !/^GIT_(DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|PREFIX)$/i.test(key),
    ),
  );

test("docs are inert; shared application/native/fixture inputs keep their real dependents", () => {
  assert(gates.every((gate) => !classifyChanges(["docs/guides/chat.md"]).gates[gate]));
  for (const file of ["docs/guides/privacy-policy.md", "LICENSE", "CHANGELOG.md"]) {
    const result = classifyChanges([file]);
    for (const gate of ["web", "browser", "scripts"])
      assert.equal(result.gates[gate], true, `${file}: ${gate}`);
  }
  for (const file of [
    "src/shared/model/host-contracts/generated/manifest.json",
    "src/features/social/model/socialClient.ts",
    "host/windows-acl.ps1",
  ]) {
    const result = classifyChanges([file]);
    for (const gate of ["web", "host", "native", "rpm", "browser"])
      assert.equal(result.gates[gate], true, `${file}: ${gate}`);
  }
  assert.equal(classifyChanges(["src-tauri/src/remote.rs"]).gates.native, true);
  assert.equal(classifyChanges(["src-tauri/src/remote.rs"]).gates.scripts, true);
  assert.equal(classifyChanges(["tests/browser/notes/notes.spec.ts"]).gates.browser, true);
  assert.equal(classifyChanges(["scripts/local-update/local_update.py"]).gates.python, true);
  assert(gates.every((gate) => classifyChanges(["pnpm-lock.yaml"]).gates[gate]));
  assert(gates.every((gate) => classifyChanges([".github/workflows/ci.yml"]).gates[gate]));
  for (const file of ["src/app/shell/Sidebar.tsx", "public/brand/logo.svg"]) {
    const result = classifyChanges([file]);
    assert.equal(result.gates.web, true);
    assert.equal(result.gates.host, true);
    assert.equal(result.gates.browser, true);
    assert.equal(result.gates.native, false, file);
    assert.equal(result.gates.rpm, false, file);
  }
  const hostOnly = classifyChanges(["host/notes.ts"]);
  assert.equal(hostOnly.gates.host, true);
  assert.equal(hostOnly.gates.scripts, true);
  assert.equal(hostOnly.gates.web, false);
  assert.equal(hostOnly.gates.browser, false);
  assert.equal(hostOnly.gates.native, false);
  assert.equal(hostOnly.gates.rpm, false);

  const hostTestOnly = classifyChanges(["host/providers/provider-transport.test.ts"]);
  assert.equal(hostTestOnly.gates.host, true);
  assert.equal(hostTestOnly.gates.web, false);
  assert.equal(hostTestOnly.gates.browser, false);
  assert.equal(hostTestOnly.gates.scripts, false);

  const hostWorkspace = classifyChanges(["host/workspaces/workspace-contracts.ts"]);
  assert.equal(hostWorkspace.gates.host, true);
  assert.equal(hostWorkspace.gates.web, true);
  assert.equal(hostWorkspace.gates.browser, true);

  const hostBrowser = classifyChanges(["host/sync/stream-delta.ts"]);
  assert.equal(hostBrowser.gates.host, true);
  assert.equal(hostBrowser.gates.browser, true);
  assert.equal(hostBrowser.gates.web, false);
});

test("desktop styles and Web unit tests skip Host while keeping Web, Browser and Scripts", () => {
  const webOnly = [
    "src/features/sessions/ui/SubagentRow.module.css",
    "src/shared/ui/Button.module.css",
    "src/styles/base.css",
    "src/features/workspace/model/workspaceTabGroups.test.ts",
  ];
  const pr = { pullRequest: true };
  for (const options of [pr, {}]) {
    const selection = classifyChanges(webOnly, options).gates;
    assert.equal(selection.host, false);
    for (const gate of ["web", "browser", "scripts"]) assert.equal(selection[gate], true);
  }
  for (const file of [
    "host/sessions/store.ts",
    "src/app/model/appUiControl.ts",
    "src/features/connections/ui/ServerSnippets.tsx",
    "src/features/sessions/ui/wireAdapter.ts",
    "src/shared/model/host-contracts/generated/manifest.json",
    "src/shared/i18n/locales/tr.json",
    "public/brand/bycoda/logo-horizontal-black.svg",
    "unknown-input",
  ])
    assert.equal(classifyChanges([...webOnly, file], pr).gates.host, true, file);
});

test("Host dependency and Rust include inventories keep required CI jobs selected", () => {
  const { edges, nativeEmbeds } = inventoryRepository(undefined, { includeHostTests: true });
  for (const embed of nativeEmbeds) {
    if (!embed.to || embed.to.startsWith("src-tauri/")) continue;
    const result = classifyChanges([embed.to], { pullRequest: true });
    assert.equal(result.gates.native, true, `${embed.from} -> ${embed.to}`);
    assert.equal(result.gates.rpm, true, `${embed.from} -> ${embed.to}`);
  }
  const imports = new Map();
  for (const { from, to } of edges) {
    if (!imports.has(from)) imports.set(from, []);
    imports.get(from).push(to);
  }
  const pending = [...imports.keys()].filter((file) => file.startsWith("host/"));
  const checked = new Set();
  while (pending.length) {
    const file = pending.pop();
    if (checked.has(file)) continue;
    checked.add(file);
    assert.equal(classifyChanges([file], { pullRequest: true }).gates.host, true, file);
    pending.push(...(imports.get(file) ?? []));
  }
  for (const { from, to } of edges) {
    if (from.startsWith("src/") && to.startsWith("host/")) {
      const result = classifyChanges([to]);
      assert.equal(result.gates.web, true, `${from} -> ${to}`);
      assert.equal(result.gates.browser, true, `${from} -> ${to}`);
    }
  }
});

test("the shared physical store crate selects its Host and Native dependents", () => {
  for (const file of [
    "packages/physical-store-admission/Cargo.toml",
    "packages/physical-store-admission/src/os.rs",
    "packages/physical-store-admission/tests/coordination.rs",
    "packages/physical-store-admission-node/src/lib.rs",
    "packages/physical-store-admission-node/index.mjs",
    "packages/physical-store-admission-node/package.json",
    "packages/provider-process-guardian/Cargo.toml",
    "packages/provider-process-guardian/src/runtime.rs",
    "packages/provider-process-guardian/src/windows_job.rs",
    "packages/provider-process-guardian/package.json",
  ]) {
    const result = classifyChanges([file]);
    assert.equal(result.full, false, file);
    for (const gate of ["web", "host", "native", "rpm", "scripts"])
      assert.equal(result.gates[gate], true, `${file}: ${gate}`);
    assert.equal(result.gates.browser, false, file);
    assert.equal(result.gates.python, false, file);
  }
});

test("tooling selects only the jobs that run it; shared job inputs keep full coverage", () => {
  for (const [file, expected] of [
    ["scripts/build/boot-preload.test.mjs", ["scripts"]],
    ["scripts/setup/windows-runner.test.mjs", ["scripts"]],
    [".github/scripts/issue-labels.cjs", ["scripts"]],
    [".github/workflows/preview.yml", ["scripts"]],
    ["scripts/checks/lint-baseline.json", ["web", "scripts"]],
    ["scripts/release/release-candidate.mjs", ["host", "scripts"]],
    ["scripts/setup/bykit.mjs", ["host", "scripts"]],
    ["scripts/setup/agent-desktop.d.mts", ["host", "scripts"]],
    ["scripts/i18n/check-locales.mjs", ["web", "host", "scripts"]],
    ["scripts/setup/install-linux-deps-debian.sh", ["native", "rpm", "scripts"]],
    ["scripts/setup/install-linux-deps-fedora.sh", ["native", "rpm", "scripts"]],
    ["scripts/build/build-info.mjs", ["web", "host", "browser", "scripts"]],
    ["scripts/checks/check-local.mjs", ["web", "host", "browser", "scripts"]],
    ["scripts/checks/test-remote-ssh.py", ["web", "host", "browser", "scripts"]],
  ]) {
    const result = classifyChanges([file]);
    assert.equal(result.full, false, file);
    assert.deepEqual(
      gates.filter((gate) => result.gates[gate]),
      gates.filter((gate) => expected.includes(gate)),
      file,
    );
  }
  for (const file of [
    ".github/workflows/ci.yml",
    ".github/actions/setup-deps/action.yml",
    "scripts/checks/ci-changes.mjs",
    "scripts/checks/ci-results.mjs",
    "scripts/checks/browser-ci.mjs",
    "scripts/checks/browser-test-support.mjs",
    "scripts/checks/windows-runner-policy.mjs",
    "scripts/checks/windows-runner-trust.mjs",
    "scripts/checks/task-cache.mjs",
    "scripts/setup/windows-runner.ps1",
    "scripts/setup/git-hooks.mjs",
    "scripts/update-local.txt",
    "vendor/example/file.js",
    ".cargo/config.toml",
    "patches/example.patch",
  ]) {
    const result = classifyChanges([file]);
    assert.equal(result.full, true, file);
    assert(
      gates.every((gate) => result.gates[gate]),
      file,
    );
  }
  // One full-coverage input in the change keeps every job, whatever accompanies it.
  assert(
    gates.every(
      (gate) =>
        classifyChanges(["scripts/setup/bykit.mjs", ".github/workflows/ci.yml"]).gates[gate],
    ),
  );
  assert.equal(classifyChanges(["scripts/local-update/test_local_update.py"]).gates.python, true);
});

test("unknown, malformed or unavailable changes fail open; mobile stays independent", () => {
  for (const input of [
    null,
    42,
    "not-a-file-list",
    ["new-domain/schema.json"],
    ["../escape"],
    ["/absolute"],
    ["C:/absolute"],
    [null],
  ]) {
    assert(gates.every((gate) => classifyChanges(input).gates[gate]));
  }
  assert(gates.every((gate) => !classifyChanges(["mobile/src/example.test.ts"]).gates[gate]));
  assert(gates.every((gate) => classifyChanges([], { full: true }).gates[gate]));
});

test("Git detection includes renamed old/new paths, deleted files, staged and untracked work", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "bycoda-ci-diff-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync("git", args, {
      cwd: root,
      encoding: "utf8",
      windowsHide: true,
      env: fixtureGitEnv(),
    });
  git("init", "-q");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.test");
  git("config", "commit.gpgsign", "false");
  mkdirSync(path.join(root, "docs"));
  mkdirSync(path.join(root, "host"));
  writeFileSync(path.join(root, "docs", "before name.md"), "fixture");
  writeFileSync(path.join(root, "host", "deleted.ts"), "fixture");
  git("add", ".");
  git("commit", "-qm", "fixture baseline");
  const base = git("rev-parse", "HEAD").trim();
  assert.deepEqual(localSourceIdentity(root), { sourceSha: base, sourceDirty: false });
  renameSync(path.join(root, "docs", "before name.md"), path.join(root, "host", "after name.ts"));
  rmSync(path.join(root, "host", "deleted.ts"));
  git("add", "-A");
  writeFileSync(path.join(root, "host", "untracked.ts"), "fixture");
  assert.deepEqual(localSourceIdentity(root), { sourceSha: base, sourceDirty: true });
  const result = detectChanges({ root, base });
  assert.deepEqual(result.files, [
    "docs/before name.md",
    "host/after name.ts",
    "host/deleted.ts",
    "host/untracked.ts",
  ]);
  assert.equal(result.gates.host, true);
  assert.equal(result.sourceSha, base);
  const failedDiff = detectChanges({ root, base: "missing-reference" });
  git("commit", "-qm", "fixture push");
  const pushed = detectChanges({ root, ci: true, event: "push", base });
  const newBranch = detectChanges({ root, ci: true, event: "push", base: "0".repeat(40) });
  const manual = detectChanges({ root, ci: true, event: "workflow_dispatch", base });
  assert(gates.every((gate) => failedDiff.gates[gate]));
  assert.equal(pushed.full, false);
  assert.equal(pushed.gates.host, true);
  assert.equal(pushed.gates.rpm, false);
  assert.deepEqual(pushed.files, ["docs/before name.md", "host/after name.ts", "host/deleted.ts"]);
  assert(gates.every((gate) => newBranch.gates[gate]));
  assert(gates.every((gate) => manual.gates[gate]));

  const cssBase = git("rev-parse", "HEAD").trim();
  mkdirSync(path.join(root, "src", "styles"), { recursive: true });
  writeFileSync(path.join(root, "src", "styles", "base.css"), "/* fixture */\n");
  git("add", "src/styles/base.css");
  git("commit", "-qm", "desktop stylesheet only");
  const css = { root, base: cssBase, ci: true };
  assert.equal(detectChanges({ ...css, event: "pull_request" }).gates.host, false);
  assert.equal(detectChanges({ ...css, event: "push" }).gates.host, false);
  assert(gates.every((gate) => detectChanges({ ...css, event: "merge_group" }).gates[gate]));
});

test("adjacent package and tsx tests run in the web Vitest step", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "bycoda-local-plan-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const file of [
    "packages/core/src/concurrent.ts",
    "packages/core/src/concurrent.test.ts",
    "src/shared/ui/Thing.tsx",
    "src/shared/ui/Thing.test.tsx",
    "node_modules/vite-plus/package.json",
    "node_modules/tsrs/package.json",
    "node_modules/vitest/package.json",
  ]) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(
      path.join(root, file),
      file.endsWith("package.json")
        ? JSON.stringify({ bin: { vp: "bin/vp", tsrs: "bin/tsrs", vitest: "bin/vitest" } })
        : "x",
    );
  }
  const plan = localPlan({
    root,
    decision: classifyChanges(["packages/core/src/concurrent.ts", "src/shared/ui/Thing.tsx"]),
  });
  const web = plan.steps.find((step) => step.name === "Adjacent web behavior tests");
  assert(web?.args.includes("packages/core/src/concurrent.test.ts"));
  assert(web?.args.includes("src/shared/ui/Thing.test.tsx"));
});

test("bounded local plans share classification but never promise full acceptance or install dependencies", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "bycoda-local-plan-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [file, content] of Object.entries({
    "scripts/release/candidate.mjs": "export const value = 1;",
    "scripts/release/candidate.test.mjs": "fixture test",
    "scripts/release/candidate.failure.test.mjs": "fixture test",
    ".github/scripts/issue.test.cjs": "fixture test",
    "node_modules/vite-plus/package.json": JSON.stringify({ bin: { vp: "bin/vp" } }),
  })) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), content);
  }
  const decision = classifyChanges(["scripts/release/candidate.mjs"]);
  const plan = localPlan({ root, decision, limit: 1 });
  assert.equal(plan.selectedTests.length, 1);
  assert(plan.deferred.some((message) => message.includes("exceed --max-tests=1")));
  assert(plan.deferred.some((message) => message.includes("installed/live")));
  assert(!plan.steps.some((step) => step.args.includes("install") || step.args.includes("build")));
  assert.deepEqual(scriptTestFiles(root), [
    ".github/scripts/issue.test.cjs",
    "scripts/release/candidate.failure.test.mjs",
    "scripts/release/candidate.test.mjs",
  ]);
  assert.equal(localPlan({ root, decision, scripts: true }).steps.length, 1);
  assert.equal(localOptions([]).run, undefined);
  assert.throws(() => localOptions(["--timeout-ms", "0"]));
  assert.throws(() => localOptions(["--max-tests", "1000"]));
});

test("argument mistakes are rejected instead of silently narrowing coverage", () => {
  assert.throws(() => optionsFromArguments(["--base"]));
  assert.throws(() => optionsFromArguments(["--unknown"]));
  assert.deepEqual(optionsFromArguments(["--base", "HEAD", "--ci", "--json"]), {
    base: "HEAD",
    ci: true,
    json: true,
  });
});

test("changed Rust, application and browser files select the matching cheap CI gates", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "bycoda-local-gates-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const changed = [
    "src-tauri/src/lib.rs",
    "src/features/voice/model/parser.ts",
    "tests/browser/notes/notes.spec.ts",
  ];
  for (const [file, content] of Object.entries({
    ...Object.fromEntries(changed.map((file) => [file, "// fixture"])),
    "node_modules/vite-plus/package.json": JSON.stringify({ bin: { vp: "bin/vp" } }),
    "node_modules/tsrs/package.json": JSON.stringify({ bin: { tsrs: "./bin/tsrs" } }),
    "node_modules/vitest/package.json": JSON.stringify({ bin: { vitest: "./vitest.mjs" } }),
  })) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), content);
  }
  const names = (files) =>
    localPlan({ root, decision: classifyChanges(files) }).steps.map((step) => step.name);
  const all = names(changed);
  for (const expected of [
    "Rust formatting (CI preflight)",
    "Evaluation harness types (CI scripts)",
    "Browser manifest ownership (CI browser)",
    "Browser fixture types (CI browser)",
  ])
    assert(all.includes(expected), expected);
  const rust = localPlan({ root, decision: classifyChanges(["src-tauri/src/lib.rs"]) }).steps.find(
    (step) => step.name === "Rust formatting (CI preflight)",
  );
  assert.deepEqual([rust.command, ...rust.args], ["cargo", "fmt", "--all", "--check"]);
  const format = localPlan({ root, decision: classifyChanges(changed) }).steps.find((step) =>
    step.name.startsWith("Changed-file formatting"),
  );
  // The changed-file run repairs formatting and line endings itself; only the
  // whole-repository preflight still reports them.
  assert(format.args.includes("fmt") && !format.args.includes("--check"));
  const rustOnly = names(["src-tauri/src/lib.rs"]);
  assert(!rustOnly.includes("Evaluation harness types (CI scripts)"));
  assert(!rustOnly.includes("Browser manifest ownership (CI browser)"));
  assert(!rustOnly.includes("Account contracts sibling sync"));

  const contracts = names(["packages/account-contracts/src/api.ts"]);
  assert(contracts.includes("Account contracts sibling sync"));
});
