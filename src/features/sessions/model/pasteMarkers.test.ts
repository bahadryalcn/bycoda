import { afterEach, expect, it } from "vitest";
import { runNow } from "./markdownScan";
import {
  findCopy,
  followEdit,
  holdMarkers,
  type MarkerHold,
  pendingPasteCount,
  releaseCopy,
  releaseMarkers,
  trackCopy,
  uniqueMarkers,
} from "./pasteMarkers";

const holds: MarkerHold[] = [];

function hold() {
  const next = holdMarkers();
  holds.push(next);
  return next;
}

function marker(of: MarkerHold, draft = "") {
  return runNow(runNow(uniqueMarkers(of, () => draft))("Image", "a.png", true)).marker;
}

afterEach(() => {
  holds.splice(0).forEach(releaseMarkers);
  expect(pendingPasteCount()).toBe(0);
});

it("never gives a pending paste's marker to another paste", () => {
  const first = hold();
  expect(marker(first)).toBe("[Image not attached: a.png]");
  expect(marker(hold())).toBe("[Image not attached: a.png (2)]");
  releaseMarkers(first);
  expect(marker(hold())).toBe("[Image not attached: a.png]");
});

it("skips the markers that are in the draft", () => {
  expect(marker(hold(), "See [Image not attached: a.png]")).toBe("[Image not attached: a.png (2)]");
});

it("knows a paste's own copy of the same text", () => {
  const field = { isConnected: true };
  const [first, second] = [{}, {}];
  const land = (value: string, at: number, owner: object) => {
    followEdit({ field, value, start: at, end: at }, "shop");
    trackCopy({ field, value, start: at, end: at }, "shop", owner);
    return value.slice(0, at) + "shop" + value.slice(at);
  };
  let value = `${land("", 0, first)} and `;
  value = land(value, value.length, second);
  expect(value).toBe("shop and shop");
  expect([findCopy(first, value), findCopy(second, value)]).toEqual([0, 9]);
  // One of the two is gone, and nobody knows which.
  expect([findCopy(first, "shop"), findCopy(second, "shop")]).toEqual([-1, -1]);
  releaseCopy(first);
  expect([findCopy(first, value), findCopy(second, value)]).toEqual([-1, 9]);
  releaseCopy(second);
  expect(findCopy(second, value)).toBe(-1);
});

it("gives the place of a deleted copy to the paste that replaced it", () => {
  const field = { isConnected: true };
  const [first, second] = [{}, {}];
  const empty = { field, value: "", start: 0, end: 0 };
  for (const owner of [first, second]) {
    followEdit(empty, "shop");
    trackCopy(empty, "shop", owner);
  }
  expect([findCopy(first, "shop"), findCopy(second, "shop")]).toEqual([-1, 0]);
  releaseCopy(first);
  releaseCopy(second);
});
