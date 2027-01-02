import { expect, it } from "vitest";
import { approvedRoute, checkPointerGesture, dragRoute } from "./pointer-gesture";

it("refuses a gesture field that its action would silently ignore", () => {
  for (const input of [
    { action: "type", modifiers: ["shift" as const] },
    { action: "double-click", holdMs: 500 },
    { action: "click", button: "right" as const },
    { action: "move", via: [{ x: 0, y: 0 }] },
    { action: "click", modifiers: ["ctrl" as const, "ctrl" as const] },
  ])
    expect(() => checkPointerGesture(input)).toThrow();
  checkPointerGesture({ action: "click", modifiers: ["ctrl", "shift"], holdMs: 500 });
  checkPointerGesture({ action: "press", holdMs: 500 });
});

it("passes every drawn point, ends exactly on the destination and stays short", () => {
  const via = Array.from({ length: 200 }, (_, i) => ({ x: i % 2, y: i / 200 }));
  const end = { x: 0.25, y: 0.75 };
  const route = dragRoute({ x: 0, y: 0 }, via, end);
  for (const point of via) expect(route).toContainEqual(point);
  expect(route.at(-1)).toEqual(end);
  // At 10 ms a step, with the longest hold, this still ends before the 15 s driver deadline.
  expect(route.length).toBeLessThanOrEqual(400);
  expect(dragRoute({ x: 0, y: 0 }, undefined, { x: 1, y: 1 })).toHaveLength(12);
  expect(approvedRoute([{ x: 0.12345, y: 1 }])).toBe("0.1235,1.0000");
});
