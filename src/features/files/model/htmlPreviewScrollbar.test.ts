// @vitest-environment happy-dom
import { afterEach, expect, it } from "vitest";
import { readHtmlPreviewScrollbarTheme, withHtmlPreviewScrollbar } from "./htmlPreviewScrollbar";

const theme = {
  size: "6px",
  thumb: "rgb(1 2 3 / 16%)",
  thumbHover: "rgb(1 2 3 / 32%)",
  thumbActive: "rgb(1 2 3 / 42%)",
  always: false,
};

afterEach(() => {
  const root = document.documentElement;
  root.className = "";
  root.removeAttribute("style");
  delete root.dataset.scrollbarVisibility;
});

it("puts the app scrollbar style after the doctype and before the page's own rules", () => {
  const html = withHtmlPreviewScrollbar("<!DOCTYPE html><style>p{}</style>", theme);
  expect(html.startsWith("<!DOCTYPE html><style data-bycoda-scrollbar>")).toBe(true);
  expect(html.indexOf("data-bycoda-scrollbar")).toBeLessThan(html.indexOf("p{}"));
  expect(html).toContain("::-webkit-scrollbar{width:6px;height:6px}");
  expect(html).toContain(":hover::-webkit-scrollbar-thumb,");
  expect(html).toContain("background:rgb(1 2 3 / 32%)");
});

it("shows the resting thumb when the app keeps scrollbars visible", () => {
  const html = withHtmlPreviewScrollbar("<p>x</p>", { ...theme, always: true });
  expect(html).toContain("}::-webkit-scrollbar-thumb,:focus-within");
  expect(html.endsWith("<p>x</p>")).toBe(true);
});

it("cannot break out of the style element", () => {
  const html = withHtmlPreviewScrollbar("", { ...theme, thumb: "red</style><script>" });
  expect(html).not.toContain("</style><script>");
});

it("leaves the page untouched on macOS or without tokens", () => {
  expect(withHtmlPreviewScrollbar("<p>x</p>", null)).toBe("<p>x</p>");
  const root = document.documentElement;
  expect(readHtmlPreviewScrollbarTheme(root)).toBeNull();
  root.style.setProperty("--ui-scrollbar-size", "8px");
  root.style.setProperty("--ui-scrollbar-thumb", "blue");
  root.dataset.scrollbarVisibility = "always";
  expect(readHtmlPreviewScrollbarTheme(root)).toMatchObject({
    size: "8px",
    thumb: "blue",
    always: true,
  });
  root.classList.add("is-mac");
  expect(readHtmlPreviewScrollbarTheme(root)).toBeNull();
});
