import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createVitest } from "vitest/node";
import { portableHostTests } from "./host-test-selection.mjs";
import { verifyShardCoverage } from "./vitest-ci-sequencer.mjs";

const count = Number(process.argv[2]);
assert(Number.isSafeInteger(count) && count > 0, "Usage: node check-host-test-shards.mjs <count>");
process.env.BYCODA_CI_TEST_BALANCE = "1";

const root = fileURLToPath(new URL("../../", import.meta.url));
const previousScope = process.env.BYCODA_HOST_TEST_SCOPE;
const scopes = new Map();
try {
  for (const scope of ["all", "portable", "integration"]) {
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
      const shardCount = scope === "portable" ? 1 : count;
      scopes.set(
        scope,
        await verifyShardCoverage(context, specifications, shardCount, `Host ${scope}`),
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
  console.log(
    `Host scopes: ${portable.size} portable once + ${integration.size} integration per OS = ${all.size} files; no omissions or overlap`,
  );
} finally {
  if (previousScope === undefined) delete process.env.BYCODA_HOST_TEST_SCOPE;
  else process.env.BYCODA_HOST_TEST_SCOPE = previousScope;
}
