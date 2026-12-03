import { expect, it } from "vitest";
import { VoiceToolError, voiceToolFailure, voiceToolErrorDetails } from "./voice-tool-error";

const timeout = (preEffect: boolean) =>
  new VoiceToolError("DESKTOP_RELAY_TIMEOUT", "Desktop relay timed out.", preEffect);

it("separates the code from the message for a failure that changed nothing", () => {
  const failure = { code: "DESKTOP_RELAY_TIMEOUT", error: "Desktop relay timed out." };
  expect(voiceToolFailure(timeout(true), false)).toEqual(failure);
  expect(voiceToolFailure(timeout(false), true)).toEqual(failure);
  expect(voiceToolFailure(timeout(false), false)).toBeUndefined();
  expect(voiceToolFailure(new Error("other"), true)).toBeUndefined();
});

it("extracts a legacy code without removing recovery details", () => {
  const recovery = "Request file-1 is unconfirmed. Read its status before retrying.";
  expect(
    voiceToolErrorDetails(new Error(`Host rejected request: [DESKTOP_RELAY_TIMEOUT] ${recovery}`)),
  ).toEqual({ code: "DESKTOP_RELAY_TIMEOUT", error: recovery });
});

it("keeps a structured request ID on an uncertain result", () => {
  const error = Object.assign(timeout(false), { requestId: "file-1" });
  expect(voiceToolErrorDetails(error)).toEqual({
    code: "DESKTOP_RELAY_TIMEOUT",
    error: "Desktop relay timed out.",
    requestId: "file-1",
  });
});
