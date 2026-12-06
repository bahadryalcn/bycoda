import assert from "node:assert/strict";
import path from "node:path";
import { BaseSequencer } from "vitest/node";
import timings from "./vitest-ci-timings.json" with { type: "json" };

export function partitionFiles(files, count) {
  const shards = Array.from({ length: count }, () => ({ files: [], duration: 0 }));
  const sorted = [...files].sort((a, b) => b.duration - a.duration || (a.key < b.key ? -1 : 1));
  for (const file of sorted) {
    const shard = shards.reduce((lightest, candidate) =>
      candidate.duration < lightest.duration ||
      (candidate.duration === lightest.duration && candidate.files.length < lightest.files.length)
        ? candidate
        : lightest,
    );
    shard.files.push(file.specification);
    shard.duration += file.duration;
  }
  return shards;
}

export function ciTestSequence(suite) {
  if (process.env.BYCODA_CI_TEST_BALANCE !== "1") return {};
  const group = suite === "web" ? timings.web : (timings[process.platform] ?? timings.linux);
  return {
    sequencer: class DurationSequencer extends BaseSequencer {
      async shard(specifications) {
        const { config } = this.ctx;
        const { index, count } = config.shard;
        const files = specifications.map((specification) => {
          const file = path.relative(config.root, specification.moduleId).replaceAll("\\", "/");
          return {
            key: `${file}\0${specification.project.name}`,
            duration: group.files[file] ?? group.fallbackMs,
            specification,
          };
        });
        return partitionFiles(files, count)[index - 1].files;
      }
    },
  };
}

export async function verifyShardCoverage(context, specifications, count, label) {
  // Vitest's `list --shard` does not filter the collection. Call the production
  // sequencer on the discovered specifications without importing test modules.
  const expected = new Set(specifications.map((specification) => specification.moduleId));
  assert.equal(expected.size, specifications.length, `${label}: duplicate test specifications`);
  assert(count <= expected.size, `${label}: there must be at least one file per shard`);
  const pending = new Set(expected);
  for (let index = 1; index <= count; index++) {
    context.config.shard = { index, count };
    const sequencer = new context.config.sequence.sequencer(context);
    const selected = await sequencer.shard(specifications);
    assert(selected.length > 0, `${label}: shard ${index}/${count} is empty`);
    for (const { moduleId } of selected) {
      assert(pending.delete(moduleId), `${label}: duplicate or unknown test: ${moduleId}`);
    }
    console.log(`${label} shard ${index}/${count}: ${selected.length} files`);
  }
  assert.equal(pending.size, 0, `${label}: shards omitted test files`);
  console.log(`${label} coverage: ${expected.size} files, each selected exactly once`);
  return expected;
}
