import { expect, it, vi } from "vitest";
import {
  clearTranscriptJump,
  dropTranscriptJump,
  LOADED_JUMP_WAIT_MS,
  peekTranscriptJump,
  requestLoadedTranscriptJump,
  requestTranscriptJump,
  subscribeTranscriptJump,
  viewLoadedTranscriptJump,
} from "./transcriptJump";

it("keeps the newest requested message until its navigation completes", () => {
  const listener = vi.fn();
  const unsubscribe = subscribeTranscriptJump(listener);
  requestTranscriptJump("search-test", "old");
  const old = peekTranscriptJump("search-test")!;
  requestTranscriptJump("search-test", "new");
  const latest = peekTranscriptJump("search-test")!;

  clearTranscriptJump("search-test", old.token);
  expect(peekTranscriptJump("search-test")).toEqual(latest);
  clearTranscriptJump("search-test", latest.token);
  expect(peekTranscriptJump("search-test")).toBeNull();
  expect(listener).toHaveBeenCalledTimes(3);
  unsubscribe();
});

it("ends a jump to a loaded message when its chat never appears, is hidden or is closed", () => {
  vi.useFakeTimers();
  try {
    requestLoadedTranscriptJump("link-test", "reply");
    vi.advanceTimersByTime(LOADED_JUMP_WAIT_MS);
    expect(peekTranscriptJump("link-test")).toBeNull();

    requestLoadedTranscriptJump("link-test", "reply");
    const { token } = peekTranscriptJump("link-test")!;
    const first = viewLoadedTranscriptJump(token);
    const second = viewLoadedTranscriptJump(token);
    // A slow first page does not end it while the chat is on screen.
    vi.advanceTimersByTime(LOADED_JUMP_WAIT_MS * 2);
    first();
    vi.advanceTimersByTime(0);
    expect(peekTranscriptJump("link-test")).not.toBeNull();
    // Mounted again at once: still on screen.
    second();
    const again = viewLoadedTranscriptJump(token);
    vi.advanceTimersByTime(0);
    expect(peekTranscriptJump("link-test")).not.toBeNull();
    again();
    vi.advanceTimersByTime(0);
    expect(peekTranscriptJump("link-test")).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

it("drops only the jump with that token", () => {
  requestLoadedTranscriptJump("link-test", "old");
  const old = peekTranscriptJump("link-test")!;
  expect(old).toMatchObject({ blockId: "old", loadedOnly: true });
  requestTranscriptJump("link-test", "new");
  dropTranscriptJump(old.token);
  const latest = peekTranscriptJump("link-test")!;
  expect(latest.blockId).toBe("new");
  expect(latest.loadedOnly).toBeUndefined();
  dropTranscriptJump(latest.token);
  expect(peekTranscriptJump("link-test")).toBeNull();
});
