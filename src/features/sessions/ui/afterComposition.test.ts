// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { afterComposition } from "./afterComposition";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

function setup() {
  const field = document.createElement("textarea");
  const state = { composing: true };
  const run = vi.fn();
  const stop = afterComposition(field, () => state.composing, run);
  const end = () => {
    state.composing = false;
    field.dispatchEvent(new Event("compositionend"));
  };
  return { state, run, stop, end };
}

it("runs at once without IME input", () => {
  const run = vi.fn();
  afterComposition(document.createElement("textarea"), () => false, run);
  afterComposition(null, () => true, run);
  expect(run).toHaveBeenCalledTimes(2);
});

it("waits for the final text, and for input that starts again at once", () => {
  const { state, run, end } = setup();
  end();
  expect(run).not.toHaveBeenCalled();
  state.composing = true;
  vi.runAllTimers();
  expect(run).not.toHaveBeenCalled();
  end();
  vi.runAllTimers();
  end();
  vi.runAllTimers();
  expect(run).toHaveBeenCalledOnce();
});

it("does nothing after it was cancelled", () => {
  const { run, stop, end } = setup();
  end();
  stop();
  end();
  vi.runAllTimers();
  expect(run).not.toHaveBeenCalled();
});
