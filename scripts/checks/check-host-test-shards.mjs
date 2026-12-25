import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { relative } from "node:path";
import { fileURLToPath } from "node:url";
import { createVitest } from "vitest/node";
import { hostTestScopes, portableHostTests } from "./host-test-selection.mjs";
import { colocatedFiles, verifyShardCoverage } from "./vitest-ci-sequencer.mjs";

const count = Number(process.argv[2]);
assert(Number.isSafeInteger(count) && count > 0, "Usage: node check-host-test-shards.mjs <count>");
process.env.BYCODA_CI_TEST_BALANCE = "1";

const root = fileURLToPath(new URL("../../", import.meta.url));
const previousScope = process.env.BYCODA_HOST_TEST_SCOPE;
const scopes = new Map();
try {
  for (const scope of hostTestScopes) {
    process.env.BYCODA_HOST_TEST_SCOPE = scope;
    const context = await createVitest("test", {
      root,
      config: fileURLToPath(new URL("../../host/vitest.config.ts", import.meta.url)),
      watch: false,
    });

    try {
      assert.equal(
        context.config.fileParallelism,
        false,
        "Host files must stay serial within a VM",
      );
      assert.equal(context.config.isolate, true, "Host test files must keep worker isolation");
      const specifications = await context.globTestSpecifications();
      if (scope === "portable" && specifications.length === 0) {
        scopes.set(scope, new Set());
        console.log("Host portable: no unchanged reviewed graphs; integration covers every file");
        continue;
      }
      // The macOS subset runs in up to 2 shards, and the Windows subset in up to 8.
      const shardCount =
        scope === "portable"
          ? 1
          : scope === "macos"
            ? Math.min(count, 2)
            : scope === "windows"
              ? Math.min(count, 8)
              : count;
      scopes.set(
        scope,
        await verifyShardCoverage(context, specifications, shardCount, `Host ${scope}`),
      );
      // Only a shard with a real browser test installs Chromium, so they share one.
      const browserFiles = specifications
        .map((specification) => specification.moduleId)
        .filter((file) => readFileSync(file, "utf8").includes("@playwright/test"));
      if (scope === "all") {
        assert.deepEqual(
          browserFiles.map((file) => relative(root, file).replaceAll("\\", "/")).toSorted(),
          colocatedFiles.flat().toSorted(),
          "Host tests that import @playwright/test must be listed in colocatedFiles",
        );
      }
      const browserShards = [];
      for (let index = 1; index <= shardCount; index++) {
        context.config.shard = { index, count: shardCount };
        const selected = await new context.config.sequence.sequencer(context).shard(specifications);
        if (selected.some(({ moduleId }) => browserFiles.includes(moduleId)))
          browserShards.push(index);
      }
      assert(
        browserShards.length <= 1,
        `Host ${scope}: browser tests span shards ${browserShards.join(", ")}`,
      );
      console.log(
        `Host ${scope} browser tests: ${browserFiles.length} files on shard ${browserShards[0] ?? "none"}`,
      );
    } finally {
      await context.close();
    }
  }
  const all = scopes.get("all");
  const portable = scopes.get("portable");
  const integration = scopes.get("integration");
  assert.equal(
    portable.size,
    portableHostTests().length,
    "Reviewed portable files must all be discoverable",
  );
  for (const file of portable) {
    assert(all.has(file), `Unknown portable file: ${file}`);
    assert(!integration.has(file), `Portable/integration overlap: ${file}`);
  }
  for (const file of integration) assert(all.has(file), `Unknown integration file: ${file}`);
  assert.equal(portable.size + integration.size, all.size, "Host scope partition omitted files");
  // Pull requests run this subset on macOS; it may never select a file that the
  // full macOS scope would not run after the merge.
  const macos = scopes.get("macos");
  for (const file of macos)
    assert(integration.has(file), `macOS file outside integration: ${file}`);
  const windows = scopes.get("windows");
  for (const file of windows)
    assert(integration.has(file), `Windows file outside integration: ${file}`);
  console.log(
    `Host scopes: ${portable.size} portable once + ${integration.size} integration per OS = ${all.size} files; no omissions or overlap; ${macos.size} macOS-specific, ${windows.size} Windows-specific`,
  );
} finally {
  if (previousScope === undefined) delete process.env.BYCODA_HOST_TEST_SCOPE;
  else process.env.BYCODA_HOST_TEST_SCOPE = previousScope;
}
