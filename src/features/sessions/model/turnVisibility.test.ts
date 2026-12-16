import { expect, it } from "vitest";
import type { Block } from "./session";
import type { TurnItem } from "./transcriptActivity";
import { visibleTurnItems } from "./turnVisibility";

const message = (role: Block["role"], id: string): TurnItem => ({
  type: "block",
  block: { id, role, text: id },
});
const calls: TurnItem = {
  type: "activity",
  blocks: ["completed", "failed", "running"].map((status) => ({
    id: status,
    text: status,
    role: "tool",
    tool: { title: "Read", status },
  })),
};
const items = [
  message("user", "prompt"),
  message("assistant", "progress"),
  calls,
  message("assistant", "answer"),
  message("system", "error"),
];
const ids = (rows: TurnItem[]) =>
  rows.flatMap((row) =>
    row.type === "block" ? row.block.id : row.blocks.map((block) => block.id),
  );

it("filters calls without changing the search source", () => {
  expect(ids(visibleTurnItems(items, "hide-successful", false))).toEqual([
    "prompt",
    "progress",
    "failed",
    "running",
    "answer",
    "error",
  ]);
  expect(ids(visibleTurnItems(items, "hide-all", false))).toEqual([
    "prompt",
    "progress",
    "answer",
    "error",
  ]);
  expect(visibleTurnItems(items, "all", false)).toBe(items);
  expect(ids(items)).toContain("completed");
});

it("keeps live progress and the final answer before a steer", () => {
  expect(ids(visibleTurnItems(items, "zen", false))).toEqual([
    "prompt",
    "progress",
    "running",
    "answer",
    "error",
  ]);
  expect(
    ids(
      visibleTurnItems(
        [...items, message("user", "steer"), message("assistant", "second")],
        "zen",
        true,
      ),
    ),
  ).toEqual(["prompt", "answer", "error", "steer", "second"]);
});

it("keeps approval requests even inside an activity group", () => {
  const approval: Block = { id: "ask", text: "Allow?", role: "approval" };
  expect(
    ids(visibleTurnItems([{ type: "activity", blocks: [approval] }], "hide-all", true)),
  ).toEqual(["ask"]);
});
