// @vitest-environment happy-dom
import { beforeEach, expect, it } from "vitest";
import { GLASS_BLUR_KEY, GLASS_BLUR_MAX, loadGlassBlur, saveGlassBlur } from "./glassBlur";

const root = document.documentElement;
beforeEach(() => {
  localStorage.clear();
  saveGlassBlur(null);
});

it("follows the theme until chosen, and returns to it on reset", () => {
  expect(loadGlassBlur()).toBeNull();
  expect(root.style.getPropertyValue("--user-glass-blur")).toBe("");
  saveGlassBlur(6);
  expect(localStorage.getItem(GLASS_BLUR_KEY)).toBe("6");
  expect(root.style.getPropertyValue("--user-glass-blur")).toBe("6px");
  expect(root.classList.contains("glass-blur-off")).toBe(false);
  saveGlassBlur(null);
  expect(localStorage.getItem(GLASS_BLUR_KEY)).toBeNull();
  expect(root.style.getPropertyValue("--user-glass-blur")).toBe("");
});

it("drops the floating glass filter at zero and clamps stored values", () => {
  saveGlassBlur(0);
  expect(root.classList.contains("glass-blur-off")).toBe(true);
  saveGlassBlur(999);
  expect(loadGlassBlur()).toBe(GLASS_BLUR_MAX);
  expect(root.classList.contains("glass-blur-off")).toBe(false);
  localStorage.setItem(GLASS_BLUR_KEY, "not json");
  expect(loadGlassBlur()).toBeNull();
});
