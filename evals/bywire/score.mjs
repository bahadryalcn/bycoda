import { readFileSync } from "node:fs";
import { strict as assert } from "node:assert";
import { cases, fingerprints } from "./cases.mjs";
import { createHash } from "node:crypto";
const report = JSON.parse(readFileSync(process.argv[2], "utf8"));
assert.equal(report.version, 1);
assert.equal(report.model, "claude-sonnet-5-5");
assert.equal(report.effort, "high");
assert.equal(report.codeMode, "0.5.9");
assert.equal(report.runs.length, 27, "Incomplete benchmark");
assert.equal(
  new Set(report.runs.map((r) => r.cliVersion)).size,
  1,
  "CLI version changed between runs",
);
const modes = ["raw", "cf", "bywire"];
const scores = [];
const inputTokens = ({ usage }) =>
  usage.inputTokens + usage.cacheCreationInputTokens + usage.cacheReadInputTokens;
const median = (values) => values.sort((a, b) => a - b)[1];
for (const c of cases) {
  const runs = report.runs.filter((r) => r.id === c.id);
  assert.equal(new Set(runs.map((r) => r.prompt)).size, 1);
  const digest = createHash("sha256")
    .update(JSON.stringify([runs[0].prompt, c.tables]))
    .digest("hex");
  assert.equal(digest, fingerprints[c.id]);
  const required = Object.entries(c.tables).flatMap(([name, t]) =>
    t.pages.map((_, i) => name + ":" + i),
  );
  for (const mode of modes) {
    const rows = runs.filter((r) => r.mode === mode);
    assert.equal(
      new Set(rows.map((row) => row.toolHash)).size,
      1,
      "Tool definitions changed between rounds",
    );
    assert.deepEqual(
      rows.map((r) => r.round),
      [0, 1, 2],
    );
    for (const row of rows) {
      assert.equal(row.hash, digest);
      assert.deepEqual(row.expected, c.expected);
      assert.equal(row.usage?.canonicalModel, report.model);
      for (const key of ["inputTokens", "cacheCreationInputTokens", "cacheReadInputTokens"]) {
        assert.ok(Number.isSafeInteger(row.usage[key]) && row.usage[key] >= 0, key);
      }
      assert.ok(inputTokens(row) > 0);
      assert.ok(Number.isFinite(row.wallMs) && row.wallMs > 0);
      assert.ok(Number.isSafeInteger(row.usage.outputTokens) && row.usage.outputTokens > 0);
      if (row.verified) {
        assert.deepEqual(row.answer, c.expected);
        assert.equal(row.exitCode, 0);
        assert.ok(required.every((k) => row.reads.includes(k)));
        assert.ok(row.calls.some((call) => !call.error));
      }
    }
    const mid = (fn) => median(rows.map(fn));
    scores.push({
      task: c.id,
      mode,
      correct: rows.filter((r) => r.verified).length,
      ms: mid((r) => r.wallMs),
      output: mid((r) => r.usage.outputTokens),
      input: mid(inputTokens),
      ...(rows.every((r) => Number.isSafeInteger(r.firstInput))
        ? { firstInput: mid((r) => r.firstInput) }
        : {}),
      ...(rows.every((r) => r.calls.every((call) => Number.isSafeInteger(call.resultBytes)))
        ? { resultBytes: mid((r) => r.calls.reduce((sum, call) => sum + call.resultBytes, 0)) }
        : {}),
      newInput: mid((r) => r.usage.inputTokens + r.usage.cacheCreationInputTokens),
      cacheRead: mid((r) => r.usage.cacheReadInputTokens),
      bytes: mid((r) => r.responseBytes),
      schema: mid((r) => r.toolBytes),
      calls: mid((r) => r.calls.length),
      reads: mid((r) => r.reads.length),
      errors: rows.flatMap((r) => r.calls).filter((x) => x.error).length,
      toolMs: mid((r) => r.calls.reduce((sum, call) => sum + call.ms, 0)),
      ...(rows.every((r) => r.calls.every((call) => Number.isInteger(call.argumentBytes)))
        ? { argumentBytes: mid((r) => r.calls.reduce((sum, call) => sum + call.argumentBytes, 0)) }
        : {}),
    });
  }
}
const gates = cases.map(({ id }) => {
  const [, cf, b] = scores.filter((x) => x.task === id);
  const pairs = [0, 1, 2].map((round) => {
    const runs = report.runs.filter((r) => r.id === id && r.round === round);
    const candidate = runs.find((r) => r.mode === "bywire");
    const reference = runs.find((r) => r.mode === "cf");
    const ms = candidate.wallMs - reference.wallMs;
    const output = candidate.usage.outputTokens - reference.usage.outputTokens;
    const input = inputTokens(candidate) - inputTokens(reference);
    return { round, ms, output, input, win: candidate.verified && ms < 0 && output < 0 };
  });
  const pairedWins = pairs.filter((p) => p.win).length;
  const pass = b.correct === 3 && b.ms < cf.ms && b.output < cf.output;
  return {
    task: id,
    pass,
    pairedWins,
    tripleWins: pairs.filter((p) => p.win && p.input < 0).length,
    inputPct: Math.round((b.input / cf.input - 1) * 1000) / 10,
    pairs,
    wallPct: Math.round((b.ms / cf.ms - 1) * 1000) / 10,
    outputPct: Math.round((b.output / cf.output - 1) * 1000) / 10,
  };
});
console.log(JSON.stringify({ scores, gates }, null, 2));
if (process.argv.includes("--gate") && gates.some((g) => !g.pass)) process.exitCode = 1;
if (process.argv.includes("--strict") && gates.some((g) => g.pairedWins !== 3))
  process.exitCode = 1;
