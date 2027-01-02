import assert from "node:assert/strict";
import test from "node:test";
import {
  colocate,
  colocatedFiles,
  hostTestWorkers,
  longestFirst,
  partitionFiles,
} from "./vitest-ci-sequencer.mjs";

test("starts the longest file first and keeps equal files in a stable order", () => {
  const files = Object.entries({ c: 5, b: 90, d: 5, a: 20 }).map(([key, duration]) => ({
    key,
    duration,
  }));
  assert.deepEqual(
    longestFirst(files).map((file) => file.key),
    ["b", "a", "c", "d"],
  );
});

test("runs Host files in parallel on a CI runner only", () => {
  assert.equal(hostTestWorkers({}, "linux"), 1);
  assert.equal(hostTestWorkers({ BYCODA_CI_TEST_BALANCE: "1" }, "linux"), 4);
  assert.equal(hostTestWorkers({ BYCODA_CI_TEST_BALANCE: "1" }, "darwin"), 3);
});

test("keeps colocated files on one shard and every file on exactly one shard", () => {
  const groups = [["b", "e"]];
  const files = Object.entries({ a: 100, b: 90, c: 20, d: 10, e: 5, f: 5 }).map(
    ([name, duration]) => ({ key: `${name}\0host`, duration, specification: name }),
  );
  // Without the group, "b" and "e" land on different shards.
  const apart = partitionFiles(files, 2);
  assert.notEqual(
    apart.findIndex((shard) => shard.files.includes("b")),
    apart.findIndex((shard) => shard.files.includes("e")),
  );
  for (const count of [2, 3, 4, 6]) {
    const shards = partitionFiles(colocate(files, groups), count);
    assert.deepEqual(shards.flatMap((shard) => shard.files).toSorted(), [
      "a",
      "b",
      "c",
      "d",
      "e",
      "f",
    ]);
    assert.equal(shards.filter((shard) => /[be]/.test(shard.files.join(""))).length, 1);
    assert.equal(
      shards.reduce((total, shard) => total + shard.duration, 0),
      230,
    );
    // The assignment does not depend on discovery order; Vitest orders a shard's files.
    const assignment = (result) => result.map((shard) => shard.files.toSorted());
    assert.deepEqual(
      assignment(partitionFiles(colocate(files.toReversed(), groups), count)),
      assignment(shards),
    );
  }
});

test("gives a shard with other work fewer test files", () => {
  const files = ["a", "b", "c", "d"].map((key) => ({ key, duration: 10, specification: key }));
  assert.deepEqual(
    partitionFiles(files, 2, [20]).map((shard) => shard.files),
    [["c"], ["a", "b", "d"]],
  );
});

test("pins the Host browser tests to one group", () => {
  assert.deepEqual(colocatedFiles, [
    [
      "host/conversation/conversation-visual-tools.test.ts",
      "host/conversation/inline-visual-preview.test.ts",
      "host/headless/headless-real-bykit.test.ts",
    ],
  ]);
});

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
