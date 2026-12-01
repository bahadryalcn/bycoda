import { expect, it } from "vitest";
import { secondOpinionFits, secondOpinionMeta, shownSecondOpinion } from "./second-opinion-meta";

const meta = { from: "claude", to: "codex", files: 2 };
const source = { sessionId: "source-chat", blockId: "reply", title: "Shop search" };

it("keeps the link back with the message but does not show it there", () => {
  const sent = secondOpinionMeta({ ...meta, source })!;
  expect(sent).toEqual({ ...meta, source });
  expect(shownSecondOpinion(sent)).toEqual(meta);
  expect(secondOpinionMeta(meta)).toEqual(meta);
});

it("keeps the model with the message but does not show it there", () => {
  const sent = secondOpinionMeta({ ...meta, model: "codex:chosen" })!;
  expect(sent).toEqual({ ...meta, model: "codex:chosen" });
  expect(shownSecondOpinion(sent)).toEqual(meta);
  for (const model of ["", " ", 1, null, "x".repeat(201)])
    expect(() => secondOpinionMeta({ ...meta, model })).toThrow(/second opinion/);
});

it("fits only the provider and model it asks, under either spelling of the id", () => {
  const sent = { from: "codex", to: "claude", model: "claude:opus-4.6" } as const;
  const fits = (harness: string, model: string) => secondOpinionFits(sent, { harness, model });
  expect(fits("claude", "claude:opus-4.6")).toBe(true);
  expect(fits("claude", "claude:opus-4-6")).toBe(true);
  expect(fits("claude", "claude:sonnet-4-6")).toBe(false);
  expect(fits("codex", "claude:opus-4.6")).toBe(false);
});

it("checks only the provider when an older app names no model", () => {
  const sent = { from: "codex", to: "claude" } as const;
  expect(secondOpinionFits(sent, { harness: "claude", model: "claude:any" })).toBe(true);
  expect(secondOpinionFits(sent, { harness: "codex", model: "codex:any" })).toBe(false);
});

it("refuses a damaged link", () => {
  for (const damaged of [
    null,
    "source-chat",
    { ...source, title: " " },
    { ...source, sessionId: "x".repeat(129) },
    { ...source, blockId: "a\0b" },
    { ...source, extra: true },
  ])
    expect(() => secondOpinionMeta({ ...meta, source: damaged })).toThrow(/second opinion/);
});
