import { expect, it } from "vitest";
import { voiceStatusText } from "./voiceStatusText";

const base = {
  status: "live",
  muted: false,
  playback: false,
  phase: "replying",
  hearingInput: false,
  realtime: true,
} as const;

it("uses one status while recognition and reply processing are pending; audible speech wins", () => {
  expect(voiceStatusText({ ...base, phase: "transcribing" })).toBe("Working…");
  expect(voiceStatusText(base)).toBe("Working…");
  expect(voiceStatusText({ ...base, playback: true })).toBe("Assistant speaking");
  expect(voiceStatusText({ ...base, playback: false })).toBe("Working…");
  expect(voiceStatusText({ ...base, phase: "listening", playback: true })).toBe(
    "Assistant speaking",
  );
  expect(voiceStatusText({ ...base, phase: "listening" })).toBe("Listening");
});

it("shows owner waits immediately during processing and playback", () => {
  expect(voiceStatusText({ ...base, waitingOwner: "question", leftAlone: true })).toBe(
    "Waiting for your answer",
  );
  expect(voiceStatusText({ ...base, waitingOwner: "question", playback: true })).toBe(
    "Waiting for your answer",
  );
  expect(voiceStatusText({ ...base, waitingOwner: "review", phase: "listening" })).toBe(
    "Waiting for your approval",
  );
});

it("reports sound only while listening and keeps connection transitions immediate", () => {
  // Speech that was not for the voice was heard, and the microphone is still open.
  const left = { ...base, phase: "listening", leftAlone: true } as const;
  expect(voiceStatusText(left)).toBe("Heard, not answered");
  expect(voiceStatusText({ ...left, muted: true })).not.toBe("Heard, not answered");
  expect(voiceStatusText({ ...base, phase: "listening", hearingInput: true })).toBe(
    "Microphone is receiving sound",
  );
  expect(voiceStatusText({ ...base, hearingInput: true })).toBe("Working…");
  expect(voiceStatusText({ ...base, status: "reconnecting", waitingOwner: "question" })).toBe(
    "Reconnecting…",
  );
  expect(voiceStatusText({ ...base, status: "ready" })).toBe("Ready. Microphone is off.");
});
