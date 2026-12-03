// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { syncTranscriptViewport } from "./transcriptScroll";

function transcript(height: number) {
  const scroller = document.createElement("div");
  const inner = document.createElement("div");
  const earlier = document.createElement("div");
  const anchored = document.createElement("div");
  anchored.className = "transcript-turn transcript-turn-anchor";
  inner.append(earlier, anchored);
  scroller.append(inner);
  document.body.append(scroller);
  let current = height;
  Object.defineProperty(scroller, "clientHeight", { configurable: true, get: () => current });
  return { scroller, earlier, anchored, resize: (next: number) => (current = next) };
}

it("skips layout measurement when no turn reserves viewport space", () => {
  const { scroller, anchored } = transcript(600);
  anchored.classList.remove("transcript-turn-anchor");
  const height = vi.spyOn(scroller, "clientHeight", "get");
  syncTranscriptViewport(scroller, true);
  expect(height).not.toHaveBeenCalled();
});

it("sizes the anchored turn without restyling the whole transcript", () => {
  const { scroller, earlier, anchored, resize } = transcript(600);

  syncTranscriptViewport(scroller);
  expect(anchored.style.getPropertyValue("--transcript-viewport")).toBe("600px");

  resize(420);
  syncTranscriptViewport(scroller, true);
  expect(anchored.style.getPropertyValue("--transcript-viewport")).toBe("420px");

  // A custom property on the scroller is inherited by every element of the
  // transcript, so a panel drag restyled all of it on each frame.
  expect(scroller.style.getPropertyValue("--transcript-viewport")).toBe("");
  expect(earlier.style.getPropertyValue("--transcript-viewport")).toBe("");
});

it("sizes a turn that became the anchor after the last resize", () => {
  const { scroller, earlier } = transcript(600);
  syncTranscriptViewport(scroller);

  earlier.className = "transcript-turn transcript-turn-anchor";
  syncTranscriptViewport(scroller);

  expect(earlier.style.getPropertyValue("--transcript-viewport")).toBe("600px");
});

it("reserves only the space the rest of the run leaves after a steer", () => {
  const { scroller, earlier, anchored } = transcript(600);
  const top = (node: HTMLElement, value: number) =>
    (node.getBoundingClientRect = () => ({ top: value }) as DOMRect);
  earlier.dataset.transcriptTurn = "prompt";
  anchored.dataset.transcriptRun = "prompt";
  top(earlier, 40);
  top(anchored, 260);

  syncTranscriptViewport(scroller);
  expect(anchored.style.getPropertyValue("--transcript-viewport")).toBe("380px");

  // The run is taller than the view, or its first turn is not mounted: nothing is reserved.
  top(anchored, 900);
  syncTranscriptViewport(scroller);
  expect(anchored.style.getPropertyValue("--transcript-viewport")).toBe("0px");
  top(anchored, 260);
  earlier.dataset.transcriptTurn = "other";
  syncTranscriptViewport(scroller);
  expect(anchored.style.getPropertyValue("--transcript-viewport")).toBe("0px");
});
