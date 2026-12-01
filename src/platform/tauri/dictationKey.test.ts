import { beforeEach, expect, it, vi } from "vitest";

const native = vi.hoisted(() => ({
  invoke: vi.fn(async (_command: string, _args: { id: number }) => {}),
  handlers: new Set<(event: { payload: unknown }) => void>(),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: native.invoke }));
vi.mock("./listenWindow", () => ({
  listenWindow: (_event: string, handler: (event: { payload: unknown }) => void) => {
    native.handlers.add(handler);
    return () => native.handlers.delete(handler);
  },
}));

import { watchDictationKey } from "./dictationKey";

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const send = (id: number, signal: string) =>
  native.handlers.forEach((handler) => handler({ payload: { id, signal } }));

beforeEach(() => {
  native.invoke.mockClear();
  native.handlers.clear();
});

it("delivers only the events of its own request, until it stops", async () => {
  const signals = vi.fn();
  const stop = watchDictationKey("CapsLock", 400, signals, vi.fn());
  await settle();
  const { id } = native.invoke.mock.calls[0][1];
  expect(native.invoke).toHaveBeenCalledWith("dictation_key_watch", {
    trigger: "CapsLock",
    holdMs: 400,
    id,
  });
  send(id - 1, "hold");
  send(id, "press");
  expect(signals.mock.calls).toEqual([["press"]]);
  stop();
  stop();
  send(id, "hold");
  await settle();
  expect(signals).toHaveBeenCalledOnce();
  expect(native.invoke.mock.calls.slice(1)).toEqual([["dictation_key_unwatch", { id }]]);
});

it("keeps requests in order and skips one that stopped before it began", async () => {
  watchDictationKey("CapsLock", 400, vi.fn(), vi.fn())();
  const stop = watchDictationKey("Command+Control", 400, vi.fn(), vi.fn());
  await settle();
  expect(native.invoke.mock.calls.map(([command]) => command)).toEqual([
    "dictation_key_unwatch",
    "dictation_key_watch",
  ]);
  expect(native.invoke.mock.calls[0][1].id).toBeLessThan(native.invoke.mock.calls[1][1].id);
  stop();
  await settle();
});

it("reports a refused key and still accepts the next request", async () => {
  const refused = vi.fn();
  native.invoke.mockRejectedValueOnce("Windows did not allow the dictation key");
  const first = watchDictationKey("CapsLock", 400, vi.fn(), refused);
  await settle();
  expect(refused).toHaveBeenCalledExactlyOnceWith("Windows did not allow the dictation key");
  first();
  const second = watchDictationKey("CapsLock", 400, vi.fn(), vi.fn());
  await settle();
  expect(native.invoke).toHaveBeenLastCalledWith("dictation_key_watch", expect.anything());
  second();
  await settle();
});
