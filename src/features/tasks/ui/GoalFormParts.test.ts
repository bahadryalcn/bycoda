// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GoalConcurrencyOption } from "./GoalFormParts";

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});
function input() {
  return container.querySelector<HTMLInputElement>('input[type="number"]')!;
}
async function type(value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input(), value);
    input().dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it("accepts epic concurrency above eight and preserves zero as machine inheritance", async () => {
  const onChange = vi.fn();
  const onValidityChange = vi.fn();
  await act(async () =>
    root.render(createElement(GoalConcurrencyOption, { value: 99, onChange, onValidityChange })),
  );
  expect(input().value).toBe("99");
  expect(input().max).toBe("");
  await type("123");
  expect(onChange).toHaveBeenLastCalledWith(123);
  await type("0");
  expect(onChange).toHaveBeenLastCalledWith(0);
  onChange.mockClear();
  await type(String(Number.MAX_SAFE_INTEGER + 1));
  expect(onChange).not.toHaveBeenCalled();
  expect(onValidityChange).toHaveBeenLastCalledWith(false);
  expect(input().getAttribute("aria-invalid")).toBe("true");
  await type("0");
  expect(onValidityChange).toHaveBeenLastCalledWith(true);
  expect(input().hasAttribute("aria-invalid")).toBe(false);
});
