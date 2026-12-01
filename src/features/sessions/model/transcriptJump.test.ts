import { expect, it, vi } from "vitest";
import {
  clearTranscriptJump,
  dropTranscriptJump,
  peekTranscriptJump,
  requestLoadedTranscriptJump,
  requestTranscriptJump,
  subscribeTranscriptJump,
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
