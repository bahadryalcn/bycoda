import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { sidebarToolColumns, countVisibleSidebarTools } from "../app/shell/SidebarTools";

it("keeps seven tools in two rows of at least 28px at the default rail width", () => {
  const css = readFileSync("src/app/shell/toolNavigation.css", "utf8");
  expect(css).toMatch(
    /grid-template-columns: repeat\(var\(--sidebar-tool-columns\), minmax\(28px, 1fr\)\)/,
  );
  // The 176px rail has 7px padding on each side and 6px at the resize edge.
  const columns = sidebarToolColumns(156, 28);
  expect(countVisibleSidebarTools(7, columns * 2)).toBe(7);
  expect(countVisibleSidebarTools(7, 2 * 2)).toBe(3);
});

it("tolerates subpixel rounding at a column boundary", () => {
  expect(sidebarToolColumns(83.97, 28)).toBe(3);
  expect(sidebarToolColumns(83.5, 28)).toBe(2);
});
