import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import {
  checkAccountContractsSync,
  formatAccountContractsSyncFailure,
  isAccountContractInput,
  transformCloudPackageJson,
} from "./check-account-contracts-sync.mjs";

const sha256 = (text) => createHash("sha256").update(text).digest("hex");

function describe(entries) {
  const hashes = {};
  for (const [file, text] of [...entries].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    hashes[file] = sha256(text.replace(/\r\n/g, "\n"));
  }
  const overall = sha256(
    Object.entries(hashes)
      .map(([file, hash]) => `${file}\n${hash}\n`)
      .join(""),
  );
  return { hashes, overall };
}

function writeTree(base, files) {
  for (const [relative, text] of Object.entries(files)) {
    const full = path.join(base, relative);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, text);
  }
}

function createWorkspace(t, { withMobile = true, withCloud = true } = {}) {
  const parent = mkdtempSync(path.join(tmpdir(), "bycoda-contracts-sync-"));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const root = path.join(parent, "monocode");
  const mobileRoot = path.join(root, "mobile");
  const cloudRoot = path.join(parent, "bycoda-cloud");

  const canonicalPackageJson = `${JSON.stringify(
    {
      name: "@bycoda/account-contracts",
      version: "0.1.0",
      private: true,
      type: "module",
      exports: { ".": "./src/index.ts" },
      scripts: { test: "vitest run" },
      devDependencies: { vitest: "5.1.0" },
      dependencies: { zod: "4.6.7" },
    },
    null,
    2,
  )}\n`;
  const canonicalSrc = {
    "index.ts": 'export * from "./api.ts";\nexport * from "./version.ts";\n',
    "api.ts": 'export const ROUTE = "/v1/me";\n',
    "api.test.ts": 'import { ROUTE } from "./api.ts";\nvoid ROUTE;\n',
    "mock/server.ts": "export const mockServer = true;\n",
    "version.ts": 'export const CONTRACT_VERSION = "0.12.0";\n',
  };

  writeTree(path.join(root, "packages", "account-contracts"), {
    "package.json": canonicalPackageJson,
    ...Object.fromEntries(
      Object.entries(canonicalSrc).map(([file, text]) => [`src/${file}`, text]),
    ),
  });

  if (withMobile) {
    const mobileShipped = Object.entries(canonicalSrc).filter(
      ([file]) => file.endsWith(".ts") && !file.endsWith(".test.ts"),
    );
    const desc = describe(mobileShipped);
    writeTree(mobileRoot, {
      "package.json": '{"name":"bycoda-mobile","private":true}\n',
      // Guard must never execute adjacent checkout scripts.
      "scripts/sync-account-contracts.mjs": 'throw new Error("must never execute");\n',
      ...Object.fromEntries(
        mobileShipped.map(([file, text]) => [`src/features/account/contracts/${file}`, text]),
      ),
      "src/features/account/contracts/CONTRACT_SOURCE.json": `${JSON.stringify(
        {
          note: "Generated",
          source: "packages/account-contracts/src",
          contractVersion: "0.12.0",
          overallSha256: desc.overall,
          files: desc.hashes,
        },
        null,
        2,
      )}\n`,
    });
  }

  if (withCloud) {
    const cloudPackageJson = transformCloudPackageJson(canonicalPackageJson);
    const cloudEntries = [
      ["package.json", cloudPackageJson],
      ...Object.entries(canonicalSrc).map(([file, text]) => [`src/${file}`, text]),
    ];
    const desc = describe(cloudEntries);
    writeTree(cloudRoot, {
      "package.json": '{"name":"bycoda-cloud","private":true}\n',
      "scripts/sync-contracts.mjs": 'throw new Error("must never execute");\n',
      ...Object.fromEntries(
        cloudEntries.map(([file, text]) => [`packages/account-contracts/${file}`, text]),
      ),
      "packages/account-contracts/CONTRACT_SOURCE.json": `${JSON.stringify(
        {
          note: "Generated",
          source: "monocode/packages/account-contracts",
          contractVersion: "0.12.0",
          overallSha256: desc.overall,
          files: desc.hashes,
        },
        null,
        2,
      )}\n`,
    });
  }

  return { parent, root, mobileRoot, cloudRoot, canonicalPackageJson, canonicalSrc };
}

test("passes when both sibling checkouts match and normalizes CRLF vs LF", (t) => {
  const { root, canonicalSrc } = createWorkspace(t);
  writeFileSync(
    path.join(root, "packages", "account-contracts", "src", "api.ts"),
    canonicalSrc["api.ts"].replace(/\n/g, "\r\n"),
  );
  const report = checkAccountContractsSync({ root });
  assert.equal(report.success, true);
  assert.equal(report.contractVersion, "0.12.0");
  assert.deepEqual(
    report.targets.map(({ name, status }) => ({ name, status })),
    [
      { name: "mobile", status: "ok" },
      { name: "bycoda-cloud", status: "ok" },
    ],
  );
});

test("allows absent sibling checkouts for public CI and single-repo clones", (t) => {
  const { root } = createWorkspace(t, { withMobile: false, withCloud: false });
  const report = checkAccountContractsSync({ root });
  assert.equal(report.success, true);
  assert.deepEqual(
    report.targets.map(({ name, status }) => ({ name, status })),
    [
      { name: "mobile", status: "absent" },
      { name: "bycoda-cloud", status: "absent" },
    ],
  );
});

test("catches stale bycoda-cloud copy even when contractVersion stays 0.12.0", (t) => {
  const { root, cloudRoot } = createWorkspace(t);
  writeFileSync(
    path.join(cloudRoot, "packages", "account-contracts", "src", "api.ts"),
    'export const ROUTE = "/v1/old";\n',
  );
  const report = checkAccountContractsSync({ root });
  assert.equal(report.success, false);
  const mobile = report.targets.find((target) => target.name === "mobile");
  const cloud = report.targets.find((target) => target.name === "bycoda-cloud");
  assert.equal(mobile.status, "ok");
  assert.equal(cloud.status, "drifted");
  assert(cloud.problems.some((line) => line.includes("src/api.ts")));
  const formatted = formatAccountContractsSyncFailure(report);
  assert.match(formatted, /bycoda-cloud/);
  assert.match(formatted, /Run: node \.\.\/bycoda-cloud\/scripts\/sync-contracts\.mjs/);
  assert.doesNotMatch(formatted, /mobile\/scripts\/sync-account-contracts\.mjs/);
});

test("catches stale mobile copy and reports mobile sync instruction", (t) => {
  const { root, mobileRoot } = createWorkspace(t);
  writeFileSync(
    path.join(mobileRoot, "src", "features", "account", "contracts", "mock", "server.ts"),
    "export const mockServer = false;\n",
  );
  const report = checkAccountContractsSync({ root });
  assert.equal(report.success, false);
  const mobile = report.targets.find((target) => target.name === "mobile");
  const cloud = report.targets.find((target) => target.name === "bycoda-cloud");
  assert.equal(mobile.status, "drifted");
  assert.equal(cloud.status, "ok");
  assert(mobile.problems.some((line) => line.includes("mock/server.ts")));
  const formatted = formatAccountContractsSyncFailure(report);
  assert.match(formatted, /Run: node mobile\/scripts\/sync-account-contracts\.mjs/);
});

test("enforces mobile vs bycoda-cloud differences for tests and package.json", (t) => {
  const { root, canonicalPackageJson } = createWorkspace(t);

  // Editing scripts/devDependencies in canonical package.json does not affect either copy.
  const manifest = JSON.parse(canonicalPackageJson);
  manifest.scripts.extra = "echo ok";
  manifest.devDependencies.extra = "1.0.0";
  writeFileSync(
    path.join(root, "packages", "account-contracts", "package.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
  );
  assert.equal(checkAccountContractsSync({ root }).success, true);

  // Editing runtime dependencies in canonical package.json affects bycoda-cloud only.
  manifest.dependencies.zod = "4.6.8";
  writeFileSync(
    path.join(root, "packages", "account-contracts", "package.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
  );
  const pkgReport = checkAccountContractsSync({ root });
  assert.equal(pkgReport.success, false);
  assert.equal(pkgReport.targets[0].status, "ok");
  assert.equal(pkgReport.targets[1].status, "drifted");
  assert(pkgReport.targets[1].problems.some((line) => line.includes("package.json")));

  // Restore package.json; edit a canonical .test.ts file -> affects bycoda-cloud only.
  writeFileSync(
    path.join(root, "packages", "account-contracts", "package.json"),
    canonicalPackageJson,
  );
  writeFileSync(
    path.join(root, "packages", "account-contracts", "src", "api.test.ts"),
    "// updated test\n",
  );
  const testReport = checkAccountContractsSync({ root });
  assert.equal(testReport.success, false);
  assert.equal(testReport.targets[0].status, "ok");
  assert.equal(testReport.targets[1].status, "drifted");
  assert(testReport.targets[1].problems.some((line) => line.includes("src/api.test.ts")));
});

test("detects missing, extra, and stale/corrupt CONTRACT_SOURCE.json manifests", (t) => {
  const { root, mobileRoot, cloudRoot } = createWorkspace(t);
  writeFileSync(
    path.join(mobileRoot, "src", "features", "account", "contracts", "extra.ts"),
    "export const extra = 1;\n",
  );
  writeFileSync(
    path.join(cloudRoot, "packages", "account-contracts", "CONTRACT_SOURCE.json"),
    "{broken json",
  );
  const report = checkAccountContractsSync({ root });
  assert.equal(report.success, false);
  assert(report.targets[0].problems.some((line) => line.includes("extra     extra.ts")));
  assert(
    report.targets[1].problems.some((line) => line.includes("invalid   CONTRACT_SOURCE.json")),
  );
});

test("supports index-only canonicalFiles snapshot without reading unstaged working edits", (t) => {
  const { root, canonicalPackageJson, canonicalSrc } = createWorkspace(t);
  const syncedSnapshot = new Map([
    ["package.json", canonicalPackageJson],
    ...Object.entries(canonicalSrc).map(([file, text]) => [`src/${file}`, text]),
  ]);

  // Unstaged working tree edit does not fail an index-only check of the synced snapshot.
  writeFileSync(
    path.join(root, "packages", "account-contracts", "src", "api.ts"),
    'export const ROUTE = "/v1/unstaged-draft";\n',
  );
  assert.equal(checkAccountContractsSync({ root, canonicalFiles: syncedSnapshot }).success, true);

  // Staged canonical change fails even if disk is reverted.
  const driftedSnapshot = new Map(syncedSnapshot);
  driftedSnapshot.set("src/api.ts", 'export const ROUTE = "/v1/staged-change";\n');
  const drifted = checkAccountContractsSync({ root, canonicalFiles: driftedSnapshot });
  assert.equal(drifted.success, false);
  assert.equal(drifted.targets[0].status, "drifted");
  assert.equal(drifted.targets[1].status, "drifted");
});

test("identifies canonical account-contracts inputs accurately", () => {
  assert.equal(isAccountContractInput("packages/account-contracts/src/api.ts"), true);
  assert.equal(isAccountContractInput("packages/account-contracts/src/mock/server.ts"), true);
  assert.equal(isAccountContractInput("packages/account-contracts/package.json"), true);
  assert.equal(isAccountContractInput("packages\\account-contracts\\src\\version.ts"), true);
  assert.equal(isAccountContractInput("packages/account-contracts/tsconfig.json"), false);
  assert.equal(isAccountContractInput("packages/core/src/index.ts"), false);
  assert.equal(isAccountContractInput("src/features/account/model/accountService.ts"), false);
});
