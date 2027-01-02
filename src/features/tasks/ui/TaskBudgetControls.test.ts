// @vitest-environment happy-dom
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { TaskRunBudget } from "../model/taskBudget";
import { TaskBudgetControls } from "./TaskBudgetControls";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function type(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

it("preserves intermediate zero text while typing decimal agent minutes", async () => {
  let latest: TaskRunBudget | undefined;
  const validity = vi.fn();
  function Harness() {
    const [budget, setBudget] = useState<TaskRunBudget>();
    latest = budget;
    return createElement(TaskBudgetControls, {
      compact: true,
      budget,
      onChange: setBudget,
      onValidityChange: validity,
    });
  }
  await act(async () => root.render(createElement(Harness)));
  const minutes = container.querySelector<HTMLInputElement>('input[aria-label="Agent minutes"]')!;
  await act(async () => type(minutes, "0"));
  expect(minutes.value).toBe("0");
  expect(latest).toBeUndefined();
  await act(async () => type(minutes, "0.5"));
  expect(minutes.value).toBe("0.5");
  expect(latest).toEqual({ maxAgentMinutes: 0.5 });
  expect(validity).toHaveBeenLastCalledWith(true);
});

it("flags negative and non-integer run limits as invalid", async () => {
  const onChange = vi.fn();
  const validity = vi.fn();
  await act(async () =>
    root.render(
      createElement(TaskBudgetControls, {
        compact: true,
        budget: { maxAttempts: 5 },
        onChange,
        onValidityChange: validity,
      }),
    ),
  );
  const runs = container.querySelector<HTMLInputElement>('input[aria-label="Maximum agent runs"]')!;
  const minutes = container.querySelector<HTMLInputElement>('input[aria-label="Agent minutes"]')!;
  await act(async () => type(runs, "1.5"));
  expect(runs.getAttribute("aria-invalid")).toBe("true");
  expect(validity).toHaveBeenLastCalledWith(false);
  expect(onChange).not.toHaveBeenCalled();

  await act(async () => type(runs, "3"));
  expect(runs.getAttribute("aria-invalid")).toBeNull();
  expect(validity).toHaveBeenLastCalledWith(true);
  expect(onChange).toHaveBeenLastCalledWith({ maxAttempts: 3 });

  await act(async () => type(minutes, "-1"));
  expect(minutes.getAttribute("aria-invalid")).toBe("true");
  expect(validity).toHaveBeenLastCalledWith(false);
});
