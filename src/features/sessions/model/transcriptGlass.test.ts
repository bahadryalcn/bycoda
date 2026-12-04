import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { isLinuxWebKit } from "./transcriptGlass";

const webkit = { webkitConvertPointFromPageToNode() {} };

it("flattens the transcript glass only for WebKit on Linux", () => {
  expect(isLinuxWebKit(true, webkit)).toBe(true);
  // Chromium on Linux, and WebKit or Chromium elsewhere, keep the per-message glass.
  expect(isLinuxWebKit(true, {})).toBe(false);
  expect(isLinuxWebKit(false, webkit)).toBe(false);
  expect(isLinuxWebKit(false, {})).toBe(false);
});

it("drops the per-message blur while an animated scene sits behind the pane", () => {
  const css = readFileSync("src/styles/transcript-surface.css", "utf8");
  const rule = /\.chat-pane-background:has\(> \[data-live-background-rail\]\) \{([^}]*)\}/.exec(
    css,
  )?.[1];
  for (const filter of ["surface", "reply", "column"])
    expect(rule).toContain(`--transcript-${filter}-filter: none;`);
});
