import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";

// Usage: node evals/byfuse/score-gateway.mjs <report.json> [more reports of the same series]
const reports = process.argv.slice(2).map((file) => JSON.parse(readFileSync(file, "utf8")));
const [{ version, model, rounds, latencyMs }] = reports;
assert.equal(version, 5);
for (const report of reports)
  assert.deepEqual(
    [report.version, report.model, report.rounds, report.latencyMs],
    [version, model, rounds, latencyMs],
  );
// A later report replaces the runs it repeats, for example ByFuse after a fix.
const runs = [
  ...new Map(
    reports
      .flatMap((report) => report.runs)
      .map((run) => [[run.id, run.round, run.mode].join(), run]),
  ).values(),
];
const ids = [...new Set(runs.map((run) => run.id))];
const modes = [...new Set(runs.map((run) => run.mode))];
assert.equal(runs.length, ids.length * modes.length * rounds, "Incomplete series");
assert.equal(new Set(runs.map((run) => run.cliVersion)).size, 1, "Mixed CLI versions");
for (const id of ids)
  assert.equal(new Set(runs.filter((run) => run.id === id).map((run) => run.hash)).size, 1);

const input = ({ usage }) =>
  (usage?.inputTokens ?? 0) +
  (usage?.cacheReadInputTokens ?? 0) +
  (usage?.cacheCreationInputTokens ?? 0);
const median = (values) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
function summary(group) {
  const mid = (read) => median(group.map(read));
  return {
    correct: `${group.filter((run) => run.verified).length}/${group.length}`,
    seconds: Math.round(mid((run) => run.wallMs) / 100) / 10,
    input: mid(input),
    output: mid((run) => run.usage?.outputTokens ?? 0),
    usd: Math.round(group.reduce((sum, run) => sum + (run.usage?.costUSD ?? 0), 0) * 1e4) / 1e4,
    calls: mid((run) => run.calls.length),
    upstream: mid((run) => run.upstreamReads),
    errors: group.reduce((n, run) => n + run.calls.filter((call) => call.error).length, 0),
  };
}
const rows = ids.flatMap((id) =>
  modes.map((mode) => ({
    id,
    mode,
    ...summary(runs.filter((run) => run.id === id && run.mode === mode)),
  })),
);
console.log(
  `${model}, ${rounds} round(s), ${latencyMs} ms per upstream call. Medians per run; usd and errors are sums.`,
);
console.table(rows);
const totals = (label, keep) => {
  const kept = runs.filter(keep);
  if (!kept.length) return;
  console.log(label);
  console.table(modes.map((mode) => ({ mode, ...summary(kept.filter((r) => r.mode === mode)) })));
};
totals("All runs", () => true);
// The Host learns reply fields from earlier reads, so its first round is the slow one.
totals("First round (no reply seen yet)", (run) => run.round === 0);
totals("Later rounds", (run) => run.round > 0);
// A task leaves this group as soon as a later report no longer marks it.
const seen = new Set(runs.filter((run) => !run.heldOut).map((run) => run.id));
totals("Held-out tasks", (run) => !seen.has(run.id));
