import { expect, it } from "vitest";
import { readHtmlPreviewHeight, withHtmlHeightReport } from "./htmlPreviewHeight";

it("keeps the doctype first so the page stays in standards mode", () => {
  const html = withHtmlHeightReport("<!doctype html><p>Hi</p>", "test");
  expect(html.startsWith("<!doctype html><script>")).toBe(true);
  expect(html.endsWith("<p>Hi</p>")).toBe(true);
});

it("accepts only a real height on the frame's own channel", () => {
  expect(readHtmlPreviewHeight({ channel: "test", height: 596 }, "test")).toBe(596);
  expect(readHtmlPreviewHeight({ channel: "other", height: 596 }, "test")).toBeNull();
  for (const height of [0, -5, Infinity, NaN, "596", undefined])
    expect(readHtmlPreviewHeight({ channel: "test", height }, "test")).toBeNull();
  // A selection message on the same channel stays a selection.
  expect(readHtmlPreviewHeight({ channel: "test", selection: null }, "test")).toBeNull();
});
