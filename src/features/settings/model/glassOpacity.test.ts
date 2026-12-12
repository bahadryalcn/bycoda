// @vitest-environment happy-dom
import { beforeEach, expect, it } from "vitest";
import {
  GLASS_OPACITY_KEY,
  GLASS_OPACITY_MAX,
  GLASS_OPACITY_MIN,
  loadGlassOpacity,
  saveGlassOpacity,
} from "./glassOpacity";

const root = document.documentElement;
beforeEach(() => {
  localStorage.clear();
  saveGlassOpacity(null);
});

it("follows the theme until chosen, and returns to it on reset", () => {
  expect(loadGlassOpacity()).toBeNull();
  expect(root.style.getPropertyValue("--user-glass-opacity")).toBe("");
  saveGlassOpacity(70);
  expect(localStorage.getItem(GLASS_OPACITY_KEY)).toBe("70");
  expect(root.style.getPropertyValue("--user-glass-opacity")).toBe("70%");
  expect(root.classList.contains("glass-solid-overlay")).toBe(false);
  saveGlassOpacity(null);
  expect(localStorage.getItem(GLASS_OPACITY_KEY)).toBeNull();
  expect(root.style.getPropertyValue("--user-glass-opacity")).toBe("");
});

it("paints floating surfaces solid at the maximum and clamps stored values", () => {
  saveGlassOpacity(GLASS_OPACITY_MAX);
  expect(root.classList.contains("glass-solid-overlay")).toBe(true);
  saveGlassOpacity(5);
  expect(loadGlassOpacity()).toBe(GLASS_OPACITY_MIN);
  expect(root.classList.contains("glass-solid-overlay")).toBe(false);
  localStorage.setItem(GLASS_OPACITY_KEY, "not json");
  expect(loadGlassOpacity()).toBeNull();
});
