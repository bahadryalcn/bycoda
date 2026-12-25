import assert from "node:assert/strict";
import test from "node:test";
import { batchFiles, compareLintCounts } from "./check-lint-baseline.mjs";

const baseline = { "src/a.ts|eslint(no-unused-vars)": 2 };
const compare = (counts) => compareLintCounts({ counts, baseline });

test("an increase over the baseline fails", () => {
  const result = compare({ "src/a.ts|eslint(no-unused-vars)": 3 });
  assert.equal(result.failed, true);
  assert.deepEqual(result.increases, [{ key: "src/a.ts|eslint(no-unused-vars)", added: 1 }]);
});

test("equal and lower counts pass", () => {
  assert.equal(compare({ "src/a.ts|eslint(no-unused-vars)": 2 }).failed, false);
  assert.equal(compare({ "src/a.ts|eslint(no-unused-vars)": 1 }).failed, false);
  assert.equal(compare({}).failed, false);
});

test("batches lint every file exactly once within the command line limit", () => {
  const files = Array.from({ length: 101 }, (_, index) => `src/${"x".repeat(index % 13)}${index}`);
  for (const [workers, maxChars] of [
    [4, 100000],
    [4, 200],
    [8, 40],
  ]) {
    const batches = batchFiles(files, workers, maxChars);
    assert.ok(batches.length >= workers);
    assert.deepEqual(batches.flat().sort(), [...files].sort());
    for (const batch of batches) assert.ok(batch.join(" ").length + 3 <= maxChars);
  }
  assert.deepEqual(batchFiles(["a.ts"], 8, 100), [["a.ts"]]);
});

test("a warning in a file absent from the baseline fails", () => {
  const result = compare({ "src/new.ts|eslint(no-control-regex)": 1 });
  assert.equal(result.failed, true);
  assert.equal(result.increases[0].added, 1);
});
