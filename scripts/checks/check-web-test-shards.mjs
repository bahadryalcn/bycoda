import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createVitest } from "vitest/node";
import { verifyShardCoverage } from "./vitest-ci-sequencer.mjs";

const count = Number(process.argv[2]);
assert(Number.isSafeInteger(count) && count > 0, "Usage: node check-web-test-shards.mjs <count>");
process.env.BYCODA_CI_TEST_BALANCE = "1";

const context = await createVitest("test", {
  root: fileURLToPath(new URL("../../", import.meta.url)),
  config: fileURLToPath(new URL("../../vitest.config.ts", import.meta.url)),
  watch: false,
});
try {
  await verifyShardCoverage(context, await context.globTestSpecifications(), count, "Web");
} finally {
  await context.close();
}
