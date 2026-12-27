import { expect, it, vi } from "vitest";
import { narrationWanted, retireNarrationOutput } from "./voiceNarrationLifecycle";

it("runs the narration pump for reminders unless proactive speech is off", () => {
  expect(narrationWanted(undefined)).toBe(false);
  expect(narrationWanted({ voiceNarration: false, proactiveSpeech: "return" })).toBe(true);
  expect(narrationWanted({ proactiveSpeech: "important" })).toBe(true);
  expect(narrationWanted({ voiceNarration: false, proactiveSpeech: "never" })).toBe(false);
  expect(narrationWanted({ voiceNarration: true, proactiveSpeech: "never" })).toBe(true);
});

it("aborts active output and waits for its settlement before privacy retirement", async () => {
  const abort = new AbortController();
  let finish!: () => void;
  const playback = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const onAbort = vi.fn();
  abort.signal.addEventListener("abort", onAbort);
  let retired = false;
  const closing = retireNarrationOutput(abort, playback, async () => {}).then(() => {
    retired = true;
  });
  expect(onAbort).toHaveBeenCalledOnce();
  await Promise.resolve();
  expect(retired).toBe(false);
  finish();
  await closing;
  expect(retired).toBe(true);
  expect(abort.signal.aborted).toBe(true);
});
