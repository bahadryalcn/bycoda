import { expect, it } from "vitest";
import { callArtworkState } from "./voiceCallArtwork";

it("distinguishes an interrupted connection and transcription without overriding mute or failure", () => {
  expect(callArtworkState("idle", "off")).toBe("off");
  expect(callArtworkState("connecting", "connecting")).toBe("connecting");
  expect(callArtworkState("reconnecting", "connecting")).toBe("reconnecting");
  expect(callArtworkState("reconnecting", "error")).toBe("error");
  expect(callArtworkState("live", "thinking", "transcribing")).toBe("transcribing");
  expect(callArtworkState("live", "thinking", "replying")).toBe("thinking");
  expect(callArtworkState("live", "muted", "transcribing")).toBe("muted");
  expect(callArtworkState("live", "assistant", "transcribing")).toBe("assistant");
});

it("shows an action only while the assistant works on it", () => {
  expect(callArtworkState("live", "thinking", "replying", true)).toBe("acting");
  expect(callArtworkState("live", "assistant", "replying", true)).toBe("assistant");
  expect(callArtworkState("live", "user", "speaking", true)).toBe("user");
  expect(callArtworkState("live", "muted", "replying", true)).toBe("muted");
  expect(callArtworkState("reconnecting", "thinking", "replying", true)).toBe("reconnecting");
});
