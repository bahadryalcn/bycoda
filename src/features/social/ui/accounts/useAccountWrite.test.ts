// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useAccountWrite } from "./useAccountWrite";

let element: HTMLDivElement, root: Root;
let card: ReturnType<typeof useAccountWrite>;

function Probe() {
  const state = useAccountWrite("Not saved.");
  return createElement("p", { ref: () => void (card = state) }, state.failureTitle);
}

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  element = document.createElement("div");
  root = createRoot(element);
  await act(async () => root.render(createElement(Probe)));
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

it("says that a second action was not made while the first is saving, but ignores a repeated press", async () => {
  let settle!: () => void;
  await act(async () => {
    void card.write("first", () => new Promise<void>((resolve) => (settle = resolve)));
  });
  const second = vi.fn(async () => {});
  await act(async () => void (await card.write("first", second)));
  expect(element.textContent).toBe("");
  await act(async () => void (await card.write("second", second)));
  expect(second).not.toHaveBeenCalled();
  expect(element.textContent).toContain("Another change was still being saved");
  await act(async () => settle());
  await act(async () => void (await card.write("second", second)));
  expect(second).toHaveBeenCalledOnce();
  expect(element.textContent).toBe("");
});
