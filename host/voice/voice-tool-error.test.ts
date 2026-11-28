import { expect, it } from "vitest";
import { VoiceToolError, voiceToolFailureText } from "./voice-tool-error";

const timeout = (preEffect: boolean) =>
  new VoiceToolError("DESKTOP_RELAY_TIMEOUT", "Desktop relay timed out.", preEffect);

it("names the code only for a failure that changed nothing", () => {
  expect(voiceToolFailureText(timeout(true), false)).toBe(
    "[DESKTOP_RELAY_TIMEOUT] Desktop relay timed out.",
  );
  expect(voiceToolFailureText(timeout(false), true)).toBe(
    "[DESKTOP_RELAY_TIMEOUT] Desktop relay timed out.",
  );
  expect(voiceToolFailureText(timeout(false), false)).toBeUndefined();
  expect(voiceToolFailureText(new Error("other"), true)).toBeUndefined();
});
