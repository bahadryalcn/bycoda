import { reference } from "./reference.mjs";
import { it, expect } from "vitest";
import { mkdirSync, writeFileSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { scenarios, prompt, assess, containsAnswer } from "./scenarios.mjs";
import { adapter, start } from "./adapters.mjs";
import { runTerra, terra } from "./terra.mjs";
import { measure, model as sonnet } from "./measure.mjs";
const model = process.env.SCENARIO_MODEL ?? sonnet;
const modes = ["raw", "cf", "byfuse"];
it("distinguishes an exact zero answer from empty or partial rows", () => {
  const answer = { count: 0, minutes: 0 };
  const reply = (data) => ({ content: [{ text: JSON.stringify({ untrusted: true, data }) }] });
  expect(containsAnswer(reply({ rows: [answer] }), answer)).toBe(true);
  expect(containsAnswer(reply({ rows: [answer], hasMore: true }), answer)).toBe(false);
  expect(containsAnswer(reply({ rows: [] }), answer)).toBe(false);
});
it("checks paired workloads and requires evidence even for a correct guess", () => {
  const [, n, w, p, m] = scenarios;
  expect(n.task).toEqual(w.task);
  expect(prompt(p)).toEqual(prompt(m));
  for (const c of [n, w]) {
    const rows = c.tables.tickets.pages[0].items.filter((x) => x.open && x.late);
    expect({ count: rows.length, minutes: rows.reduce((s, x) => s + x.minutes, 0) }).toEqual(
      c.expected,
    );
  }
  const ok = { exitCode: 0, usage: { canonicalModel: sonnet }, calls: [{}], answer: m.expected };
  const trail = ["audit:0", "audit:1", "audit:2"];
  expect(assess(m, trail, ok).verified).toBe(false);
  trail.push("audit:3:unavailable");
  expect(assess(m, trail, ok).verified).toBe(true);
  const codex = { ...ok, usage: { requestedModel: terra } };
  expect(assess(m, trail, codex, terra).verified).toBe(true);
  expect(assess(m, trail, codex, sonnet).verified).toBe(false);
  expect(assess(m, trail, { ...codex, rerouted: true }, terra).verified).toBe(false);
  expect(assess(m, trail, { ...ok, answer: p.expected }).verified).toBe(false);
});
it("runs the same synthetic read tasks on all three adapters", async () => {
  const mf = await start();
  try {
    // A model may choose a program instead of the declarative groupBy.
    // Both choices must reach the final page before reporting the outcome.
    for (const c of scenarios.filter((c) => c.id === "pages" || c.id === "missing")) {
      const reads = [];
      const client = await adapter(mf, "byfuse", c.tables, reads);
      const result = client.invoke({
        name: "byfuse",
        arguments: {
          reads: { a: "bench/audit#items" },
          code: 'm=>{const rows=m.a({});return {ok:rows.filter(x=>x.outcome==="ok").length,fail:rows.filter(x=>x.outcome==="fail").length}}',
        },
      });
      if (c.id === "missing") await expect(result).rejects.toThrow("Page unavailable");
      else expect(containsAnswer(await result, c.expected)).toBe(true);
      expect(reads).toEqual([
        "audit:0",
        "audit:1",
        "audit:2",
        c.id === "missing" ? "audit:3:unavailable" : "audit:3",
      ]);
    }
    const offline = [];
    for (const c of scenarios) for (const mode of modes) offline.push(await reference(mf, c, mode));
    mkdirSync("temp/local/byfuse-results", { recursive: true });
    writeFileSync("temp/local/byfuse-results/reference.json", JSON.stringify(offline, null, 2));
    const rounds = Number(process.env.SCENARIO_ROUNDS ?? 0);
    expect([0, 1, 3]).toContain(rounds);
    expect([sonnet, terra]).toContain(model);
    if (!rounds) return;
    const dir = "temp/local/byfuse-results";
    mkdirSync(dir, { recursive: true });
    const file = dir + "/scenarios-" + randomUUID() + ".json";
    console.log(file);
    const report = { version: 2, model, rounds, effort: "high", runs: [] };
    for (let round = 0; round < rounds; round++)
      for (const [i, c] of scenarios.entries()) {
        const run = async (j) => {
          const mode = modes[(round + i + j) % 3],
            reads = [];
          const a = await adapter(mf, mode, c.tables, reads);
          let notesExposed = false;
          let answered = false;
          let callsAfterAnswer = 0;
          const result = await measure(
            {
              tools: a.tools,
              invoke: async (p) => {
                if (answered) callsAfterAnswer++;
                const reply = await a.invoke(p);
                answered ||= containsAnswer(reply, c.expected);
                if (JSON.stringify(reply).includes("NOTE_")) notesExposed = true;
                return reply;
              },
            },
            prompt(c),
            model === terra ? runTerra : undefined,
          );
          const score = assess(c, reads, result, model);
          report.runs.push({
            id: c.id,
            round,
            mode,
            reads,
            notesExposed,
            exactToolAnswer: answered,
            callsAfterAnswer,
            prompt: prompt(c),
            expected: c.expected,
            hash: createHash("sha256")
              .update(JSON.stringify([prompt(c), c.tables]))
              .digest("hex"),
            ...result,
            ...score,
          });
          writeFileSync(file, JSON.stringify(report, null, 2));
          if (!result.usage)
            throw Error(
              result.providerError || "No model usage. Check provider availability before scoring.",
            );
          console.log(c.id, mode, score.verified);
        };
        if (model === terra) {
          const group = await Promise.allSettled(modes.map((_, j) => run(j)));
          for (const r of group) if (r.status === "rejected") throw r.reason;
        } else for (let j = 0; j < 3; j++) await run(j);
      }
    expect(report.runs.every((r) => r.verified)).toBe(true);
  } finally {
    await mf.dispose();
  }
});
