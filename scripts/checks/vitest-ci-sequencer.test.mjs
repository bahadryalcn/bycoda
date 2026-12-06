import assert from "node:assert/strict";
import test from "node:test";
import { partitionFiles } from "./vitest-ci-sequencer.mjs";

test("balances expensive files deterministically without dropping light or new files", () => {
  const files = Object.entries({ a: 100, b: 90, c: 20, d: 10, e: 5, f: 5 }).map(
    ([key, duration]) => ({ key, duration, specification: key }),
  );
  const shards = partitionFiles(files, 2);
  assert.deepEqual(shards, [
    { files: ["a", "d", "e"], duration: 115 },
    { files: ["b", "c", "f"], duration: 115 },
  ]);
  assert.deepEqual(partitionFiles(files.toReversed(), 2), shards);
});
