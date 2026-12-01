// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { beginSendAttempt, sendAttemptEnded } from "../model/sendAttempts";
import { refreshUnsentMessages } from "../model/unsentMessageStore";
import { useSendAttempts } from "./useSendAttempts";

vi.mock("../model/unsentMessageStore", () => ({ refreshUnsentMessages: vi.fn(async () => {}) }));
vi.mock("../model/sendAttempts", async (original) => ({
  ...(await original<typeof import("../model/sendAttempts")>()),
  sendAttemptEnded: vi.fn(),
}));

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
  vi.mocked(refreshUnsentMessages).mockClear();
});

async function mount(ids: readonly string[]) {
  let running: readonly string[] = [];
  function Probe() {
    running = useSendAttempts("env", ids);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(createElement(Probe)));
  unmount = () => act(async () => root.unmount());
  return () => running;
}

it("offers a message only after another window's attempt ended and the list was read", async () => {
  let end!: (waited: boolean) => void;
  vi.mocked(sendAttemptEnded).mockReturnValueOnce(
    new Promise((resolve) => {
      end = resolve;
    }),
  );
  const running = await mount(["message"]);
  expect(running()).toEqual(["message"]);
  await act(async () => end(true));
  expect(refreshUnsentMessages).toHaveBeenCalledOnce();
  expect(running()).toEqual([]);
});

it("follows this window's own attempts", async () => {
  vi.mocked(sendAttemptEnded).mockResolvedValue(false);
  const running = await mount(["message"]);
  expect(running()).toEqual([]);
  const attempt = await act(async () => beginSendAttempt("env", "message")!);
  expect(running()).toEqual(["message"]);
  await act(async () => attempt.end());
  expect(running()).toEqual([]);
  expect(refreshUnsentMessages).not.toHaveBeenCalled();
});
