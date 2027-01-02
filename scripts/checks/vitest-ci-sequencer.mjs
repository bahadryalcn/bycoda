import assert from "node:assert/strict";
import path from "node:path";
import { BaseSequencer } from "vitest/node";
import timings from "./vitest-ci-timings.json" with { type: "json" };

/** `reservedMs[i]` is time shard i + 1 already spends outside its test files. */
export function partitionFiles(files, count, reservedMs = []) {
  const shards = Array.from({ length: count }, (_, index) => ({
    files: [],
    duration: reservedMs[index] ?? 0,
  }));
  const sorted = [...files].sort((a, b) => b.duration - a.duration || (a.key < b.key ? -1 : 1));
  for (const file of sorted) {
    const shard = shards.reduce((lightest, candidate) =>
      candidate.duration < lightest.duration ||
      (candidate.duration === lightest.duration && candidate.files.length < lightest.files.length)
        ? candidate
        : lightest,
    );
    shard.files.push(...(file.specifications ?? [file.specification]));
    shard.duration += file.duration;
  }
  return shards;
}

// Files that need the same expensive runner setup (a Chromium install) stay on one
// shard. check-host-test-shards.mjs fails when a Host browser test is missing here.
export const colocatedFiles = [
  [
    "host/conversation/conversation-visual-tools.test.ts",
    "host/conversation/inline-visual-preview.test.ts",
    "host/headless/headless-real-bykit.test.ts",
  ],
];

// Merges each group into one unit that partitionFiles places as a whole.
export function colocate(files, groups = colocatedFiles) {
  const units = [];
  const merged = new Map();
  for (const entry of files) {
    const file = entry.key.split("\0")[0];
    const group = groups.findIndex((names) => names.includes(file));
    let unit = group === -1 ? undefined : merged.get(group);
    if (!unit) {
      unit = { key: entry.key, duration: 0, specifications: [] };
      units.push(unit);
      if (group !== -1) merged.set(group, unit);
    }
    if (entry.key < unit.key) unit.key = entry.key;
    unit.duration += entry.duration;
    unit.specifications.push(entry.specification);
  }
  return units;
}

// The first Host shard of each OS also runs `node host/package.mjs` (ci.yml).
const hostPackageMs = { linux: 9_000, darwin: 11_000, win32: 49_000 };

/** Cores of the GitHub runner that each Host platform uses; one Host test file runs on each. */
export const hostRunnerCores = { linux: 4, darwin: 3, win32: 4 };

export function hostTestWorkers(env = process.env, platform = process.platform) {
  return env.BYCODA_CI_TEST_BALANCE === "1" ? (hostRunnerCores[platform] ?? 1) : 1;
}

/** Longest first, so no worker starts a slow file after the others have run out of work. */
export function longestFirst(files) {
  return [...files].sort((a, b) => b.duration - a.duration || (a.key < b.key ? -1 : 1));
}

export function ciTestSequence(suite) {
  if (process.env.BYCODA_CI_TEST_BALANCE !== "1") return {};
  const platform = timings[process.platform] ? process.platform : "linux";
  const group = suite === "web" ? timings.web : timings[platform];
  const reserved = suite === "web" ? [] : [hostPackageMs[platform]];
  const weigh = (config, specification) => {
    const file = path.relative(config.root, specification.moduleId).replaceAll("\\", "/");
    return {
      key: `${file}\0${specification.project.name}`,
      // Loading a file costs time too, so many light files are not free.
      duration: (group.files[file] ?? group.fallbackMs) + (group.perFileMs ?? 0),
      specification,
    };
  };
  return {
    sequencer: class DurationSequencer extends BaseSequencer {
      async shard(specifications) {
        const { config } = this.ctx;
        const { index, count } = config.shard;
        const files = specifications.map((specification) => weigh(config, specification));
        return partitionFiles(colocate(files), count, reserved)[index - 1].files;
      }
      async sort(specifications) {
        const files = specifications.map((specification) => weigh(this.ctx.config, specification));
        return longestFirst(files).map((file) => file.specification);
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
