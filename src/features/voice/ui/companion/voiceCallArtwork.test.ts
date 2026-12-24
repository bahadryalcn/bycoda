import { expect, it } from "vitest";
import { callArtworkState, callArtworkTone } from "./voiceCallArtwork";

it("distinguishes an interrupted connection and preserves shared call states", () => {
  expect(callArtworkState("idle", "off")).toBe("off");
  expect(callArtworkState("connecting", "connecting")).toBe("connecting");
  expect(callArtworkState("reconnecting", "connecting")).toBe("reconnecting");
  expect(callArtworkState("reconnecting", "error")).toBe("error");
  expect(callArtworkState("live", "thinking")).toBe("thinking");
  expect(callArtworkState("live", "muted")).toBe("muted");
  expect(callArtworkState("live", "assistant")).toBe("assistant");
});

it("tells by colour whether the call is at work, failed or quiet", () => {
  for (const state of ["user", "thinking", "assistant", "connecting", "reconnecting"] as const)
    expect(callArtworkTone(state)).toBe(callArtworkTone("listening"));
  const tones = (["listening", "error", "connected"] as const).map(callArtworkTone);
  expect(new Set(tones).size).toBe(3);
  // A live call with the microphone off must not look like one that listens.
  expect(callArtworkTone("connected")).toBe(callArtworkTone("muted"));
});
