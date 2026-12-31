import { expect, it } from "vitest";
import { TurnHistory } from "./assistant-turn-history";

const long = (name: string, lines = 400) =>
  Array.from({ length: lines }, (_, line) => `${name} ${line} text of this row`).join("\n");
const snapshot = (history: TurnHistory, step: number, treeJson: string, windowId = "w1") => {
  const value = { snapshot: { snapshotId: `s${step}`, app: "Notes", windowId, treeJson } };
  const input = { app: "Notes" };
  history.observe(
    { family: "conversation", action: "desktop.snapshot", input },
    { step, input, requestId: `r${step}`, value },
    value,
  );
};
const lines = (text: string) =>
  text.split("\n").map((line) => JSON.parse(line) as { step?: number });

it("shortens a view that a newer one of the same window replaced and keeps what was used", () => {
  const history = new TurnHistory();
  snapshot(history, 1, `${long("row")}\nTotal 4711 euros\n${long("tail")}`);
  snapshot(history, 2, long("other"), "w2");
  history.answered({ type: "tool", input: { text: "4711" } });
  history.tell({ ownerMessage: "Only the first page" });
  snapshot(history, 3, long("new"));
  const whole = history.whole(1_000_000);
  // One JSON object per entry, in the old order.
  expect(lines(whole).map(({ step }) => step)).toEqual([1, 2, undefined, 3]);
  expect(whole).toContain('"shortened":true');
  expect(whole).toContain("Total 4711 euros");
  expect(whole).not.toContain("row 300 text");
  // Another window, the owner's words and the newest look stay as they were.
  expect(whole).toContain("other 399 text");
  expect(whole).toContain("Only the first page");
  expect(whole).toContain("new 399 text");
  // A provider that keeps the conversation still gets each entry once and complete.
  expect(lines(history.news).map(({ step }) => step)).toEqual([undefined, 3]);
});

it("stays bounded over many long results without dropping an uncertain effect", () => {
  const history = new TurnHistory();
  const value = {
    operation: { state: "unknown", ok: true, delivery: "unknown" },
    text: long("effect"),
  };
  const input = { app: "Notes", action: "click" };
  history.observe(
    { family: "conversation", action: "desktop.pointer", input },
    { step: 0, input, effect: "uncertain", requestId: "lost", value },
    value,
  );
  history.tell({ ownerMessage: "Use the blue one" });
  for (let step = 1; step <= 40; step++) {
    history.answered({});
    snapshot(history, step, long(`page-${step}`, 700), `w${step}`);
  }
  const whole = history.whole(1_000_000);
  expect(whole.length).toBeLessThanOrEqual(96_000);
  expect(lines(whole)).toHaveLength(42);
  expect(lines(whole)[0]).toMatchObject({
    effect: "uncertain",
    requestId: "lost",
    value: { operation: { delivery: "unknown" } },
  });
  expect(whole).toContain("Use the blue one");
  expect(whole).toContain("page-40 699");
});
