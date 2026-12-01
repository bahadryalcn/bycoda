import { expect, it } from "vitest";
import type { QuickLaunch } from "./quickComposer";
import { keepWorkModeLaunch, quickWorkModeRefusal } from "./quickWorkModes";

const launch = (value: Partial<QuickLaunch>): QuickLaunch => ({
  prompt: "Rebuild the shop",
  cwd: "/repo",
  harness: "codex",
  reveal: false,
  ...value,
});

it.each([
  { intent: "orchestrate" as const },
  { prompt: "/orchestrator Rebuild the shop" },
  { prompt: "  /Orchestrator" },
  { prompt: "/operator Sort the chats" },
  { prompt: "/mono Sort the chats" },
])("refuses a launch that needs a mode: %o", (value) => {
  expect(quickWorkModeRefusal(launch(value))).toMatch(/not available here/);
});

it.each([
  {},
  { intent: "plan" as const },
  { prompt: "Explain /orchestrator" },
  { prompt: "/orchestrators" },
  { prompt: "/orchestrator Later", draft: true },
])("leaves other launches alone: %o", (value) => {
  expect(quickWorkModeRefusal(launch(value))).toBeUndefined();
  expect(keepWorkModeLaunch(launch(value))).toEqual(launch(value));
});

it("turns a waiting launch into a draft that keeps its command, the same way each time", () => {
  const kept = keepWorkModeLaunch(launch({ intent: "orchestrate" }));
  expect(kept).toEqual(launch({ prompt: "/orchestrator Rebuild the shop", draft: true }));
  expect(keepWorkModeLaunch(launch({ intent: "orchestrate" }))).toEqual(kept);
  expect(keepWorkModeLaunch(kept)).toEqual(kept);
  expect(keepWorkModeLaunch(launch({ prompt: "/operator Sort the chats" }))).toEqual(
    launch({ prompt: "/operator Sort the chats", draft: true }),
  );
});
