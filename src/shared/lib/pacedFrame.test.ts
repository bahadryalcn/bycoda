import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { requestPacedFrame } from "./pacedFrame";

let request: ReturnType<typeof vi.fn>, cancel: ReturnType<typeof vi.fn>;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  request = vi.fn(() => 7);
  cancel = vi.fn();
  vi.stubGlobal("requestAnimationFrame", request);
  vi.stubGlobal("cancelAnimationFrame", cancel);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("sleeps until shortly before the paint is due instead of requesting every frame", () => {
  const paint = vi.fn();
  requestPacedFrame(paint, performance.now() + 33);
  vi.advanceTimersByTime(28);
  expect(request).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(request).toHaveBeenCalledExactlyOnceWith(paint);
});

it("requests the frame directly for a paint that is due, overdue or nearly due", () => {
  for (const due of [-Infinity, performance.now() - 50, performance.now(), performance.now() + 4])
    requestPacedFrame(vi.fn(), due);
  expect(request).toHaveBeenCalledTimes(4);
});

it("cancels the sleeping timer or the requested frame", () => {
  requestPacedFrame(vi.fn(), performance.now() + 33)();
  vi.advanceTimersByTime(100);
  expect(request).not.toHaveBeenCalled();
  const cancelRequested = requestPacedFrame(vi.fn(), performance.now() + 33);
  vi.advanceTimersByTime(29);
  cancelRequested();
  expect(cancel).toHaveBeenCalledExactlyOnceWith(7);
});
