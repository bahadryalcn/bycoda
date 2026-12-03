import { expect, it } from "vitest";
import { callArtworkState } from "./voiceCallArtwork";

it("distinguishes an interrupted connection and preserves shared call states", () => {
  expect(callArtworkState("idle", "off")).toBe("off");
  expect(callArtworkState("connecting", "connecting")).toBe("connecting");
  expect(callArtworkState("reconnecting", "connecting")).toBe("reconnecting");
  expect(callArtworkState("reconnecting", "error")).toBe("error");
  expect(callArtworkState("live", "thinking")).toBe("thinking");
  expect(callArtworkState("live", "muted")).toBe("muted");
  expect(callArtworkState("live", "assistant")).toBe("assistant");
});
