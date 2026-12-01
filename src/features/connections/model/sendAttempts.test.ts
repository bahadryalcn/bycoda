import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fakeLocks } from "./sendAttempts.test-support";

type Attempts = typeof import("./sendAttempts");
/** A window of its own: it shares only the locks. */
const openWindow = async (): Promise<Attempts> => {
  vi.resetModules();
  return import("./sendAttempts");
};

beforeEach(() => vi.stubGlobal("navigator", { locks: fakeLocks() }));
afterEach(() => vi.unstubAllGlobals());

it("lets one window send a message and tells the others when that ends", async () => {
  const first = await openWindow();
  const second = await openWindow();
  const attempt = first.beginSendAttempt("env", "message")!;
  expect(await attempt.owned).toBe(true);
  expect(first.sendAttemptRunning("env", "message")).toBe(true);
  expect(first.beginSendAttempt("env", "message")).toBeUndefined();

  const other = second.beginSendAttempt("env", "message")!;
  expect(await other.owned).toBe(false);
  other.end();

  const ended = vi.fn();
  void second.sendAttemptEnded("env", "message", new AbortController().signal).then(ended);
  await new Promise((resolve) => setTimeout(resolve));
  expect(ended).not.toHaveBeenCalled();
  attempt.end();
  await vi.waitFor(() => expect(ended).toHaveBeenCalledWith(true));
  expect(first.sendAttemptRunning("env", "message")).toBe(false);
  expect(await second.beginSendAttempt("env", "message")!.owned).toBe(true);
});

it("does not wait for a message nobody sends, and keeps computers apart", async () => {
  const { beginSendAttempt, sendAttemptEnded } = await openWindow();
  await beginSendAttempt("env", "message")!.owned;
  const { signal } = new AbortController();
  expect(await sendAttemptEnded("other", "message", signal)).toBe(false);
});

it("sends nothing when the lock cannot be asked for", async () => {
  vi.stubGlobal("navigator", { locks: { request: () => Promise.reject(new Error("Denied")) } });
  const { beginSendAttempt } = await openWindow();
  expect(await beginSendAttempt("env", "message")!.owned).toBe(false);
});
