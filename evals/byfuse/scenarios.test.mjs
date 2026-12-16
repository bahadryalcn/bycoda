import { it, expect } from "vitest";
import { scenarios, prompt, assess, containsAnswer } from "./scenarios.mjs";
import { terra } from "./terra.mjs";
import { model as sonnet } from "./measure.mjs";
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
