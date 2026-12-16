import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { scenarios, prompt, assess } from "./scenarios.mjs";
import { model as sonnet } from "./measure.mjs";
import { terra } from "./terra.mjs";

const report = JSON.parse(readFileSync(process.argv[2], "utf8"));
const { model, rounds, runs } = report;
const modes = ["raw", "cf", "byfuse"];
assert.equal(report.version, 2);
assert.equal(report.effort, "high");
assert.ok([terra, sonnet].includes(model));
assert.ok([1, 3].includes(rounds));
assert.equal(runs.length, scenarios.length * rounds * modes.length, "Incomplete series");
assert.ok(runs[0].cliVersion);
assert.equal(new Set(runs.map((r) => r.cliVersion)).size, 1, "Mixed CLI versions");
const input = (r) =>
  r.usage.inputTokens +
  r.usage.cacheReadInputTokens +
  (model === terra ? 0 : r.usage.cacheCreationInputTokens);
const output = (r) => r.usage.outputTokens;
// A tool_call may be a wrapper around MCP. Only count additional events
// preceding the first MCP dispatch, never infer a provider's intent or cost.
function extraBeforeRead(r) {
  if (model !== terra || !Array.isArray(r.observedItems)) return null;
  const first = r.observedItems.indexOf("mcp_tool_call");
  if (first < 0) return null;
  const count = r.observedItems.slice(0, first).filter((type) => type === "tool_call").length;
  return Math.max(0, count - 1);
}
function diagnostics(group) {
  const before = group.map(extraBeforeRead);
  return {
    extraBeforeRead: before.includes(null) ? null : before.reduce((a, b) => a + b, 0),
    repeatCalls: group.reduce((n, r) => n + Math.max(0, r.calls.length - 1), 0),
    toolErrors: group.reduce((n, r) => n + r.calls.filter((call) => call.error).length, 0),
  };
}
const metrics = [];
for (const c of scenarios) {
  const hash = createHash("sha256")
    .update(JSON.stringify([prompt(c), c.tables]))
    .digest("hex");
  for (const mode of modes) {
    const group = runs.filter((r) => r.id === c.id && r.mode === mode);
    assert.deepEqual(
      group.map((r) => r.round),
      Array.from({ length: rounds }, (_, i) => i),
    );
    assert.equal(new Set(group.map((r) => r.toolHash)).size, 1);
    for (const r of group) {
      assert.equal(r.hash, hash);
      assert.equal(r.prompt, prompt(c));
      assert.deepEqual(r.expected, c.expected);
      assert.ok(r.usage && !r.rerouted);
      assert.equal(r.usage.canonicalModel ?? r.usage.requestedModel, model);
      for (const n of [input(r), output(r), r.wallMs]) assert.ok(Number.isSafeInteger(n) && n > 0);
      assert.equal(r.verified, assess(c, r.reads, r, model).verified);
    }
    const med = (fn) => group.map(fn).sort((a, b) => a - b)[Math.floor(rounds / 2)];
    metrics.push({
      id: c.id,
      mode,
      correct: group.filter((r) => r.verified).length,
      ms: med((r) => r.wallMs),
      input: med(input),
      uncached: med((r) => r.usage.inputTokens),
      ...diagnostics(group),
      output: med(output),
      bytes: med((r) => r.responseBytes),
      calls: med((r) => r.calls.length),
      reads: med((r) => r.reads.length),
      notes: group.filter((r) => r.notesExposed).length,
      callsAfterAnswer: group.every((r) => Number.isInteger(r.callsAfterAnswer))
        ? group.reduce((sum, r) => sum + r.callsAfterAnswer, 0)
        : null,
    });
  }
}
const totals = modes.map((mode) => {
  const group = runs.filter((r) => r.mode === mode);
  const sum = (fn) => group.reduce((s, r) => s + fn(r), 0);
  return {
    mode,
    correct: sum((r) => Number(r.verified)),
    ms: sum((r) => r.wallMs),
    input: sum(input),
    uncached: sum((r) => r.usage.inputTokens),
    ...diagnostics(group),
    cached: sum((r) => r.usage.cacheReadInputTokens),
    output: sum(output),
    bytes: sum((r) => r.responseBytes),
    calls: sum((r) => r.calls.length),
    reads: sum((r) => r.reads.length),
    notes: sum((r) => Number(r.notesExposed)),
  };
});
// Medians can hide a costly extra turn. Sum matched attempts before comparing.
function compareInput(group) {
  const sum = (mode) => group.filter((r) => r.mode === mode).reduce((n, r) => n + input(r), 0);
  const byfuse = sum("byfuse");
  const codeMode = sum("cf");
  const verified = group.filter((r) => r.mode !== "raw").every((r) => r.verified);
  return { byfuse, codeMode, delta: byfuse - codeMode, verified };
}
const inputComparison = {
  total: compareInput(runs),
  byRound: Array.from({ length: rounds }, (_, round) => ({
    round,
    ...compareInput(runs.filter((r) => r.round === round)),
  })),
  byTask: scenarios.map(({ id }) => ({ id, ...compareInput(runs.filter((r) => r.id === id)) })),
};
for (const grouped of [inputComparison.byRound, inputComparison.byTask]) {
  assert.equal(
    grouped.reduce((s, row) => s + row.delta, 0),
    inputComparison.total.delta,
  );
}
console.log(
  JSON.stringify(
    { model, rounds, cliVersion: runs[0].cliVersion, metrics, totals, inputComparison },
    null,
    2,
  ),
);
