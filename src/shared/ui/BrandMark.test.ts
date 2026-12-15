// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { applyThemePreference } from "../../features/settings/model/appearance";
import { PRODUCT_IDENTITY } from "../lib/productIdentity";
import { BrandMark, brandSrc } from "./BrandMark";

describe("brandSrc", () => {
  it("uses black artwork on light grounds and white artwork on dark", () => {
    expect(brandSrc("mark", "light")).toBe(PRODUCT_IDENTITY.logoSrc);
    expect(brandSrc("mark", "dark")).toBe(PRODUCT_IDENTITY.logoOnDarkSrc);
    expect(brandSrc("smallMark", "light")).toBe(PRODUCT_IDENTITY.smallLogoSrc);
    expect(brandSrc("smallMark", "dark")).toBe(PRODUCT_IDENTITY.smallLogoOnDarkSrc);
    expect(brandSrc("wordmark", "light")).toBe(PRODUCT_IDENTITY.wordmarkSrc);
    expect(brandSrc("wordmark", "dark")).toBe(PRODUCT_IDENTITY.wordmarkOnDarkSrc);
  });

  it("names fixed-colour assets that exist as dedicated files", () => {
    expect(PRODUCT_IDENTITY.logoOnDarkSrc).toBe("/brand/bycoda/mark-white.svg");
    expect(PRODUCT_IDENTITY.smallLogoOnDarkSrc).toBe("/brand/bycoda/mark-small-white.svg");
    expect(PRODUCT_IDENTITY.wordmarkOnDarkSrc).toBe("/brand/bycoda/wordmark-white.svg");
  });
});

describe("BrandMark", () => {
  let container: HTMLDivElement | null = null;
  let root: Root | null = null;

  afterEach(() => {
    if (root) act(() => root!.unmount());
    container?.remove();
    root = null;
    container = null;
    document.documentElement.classList.remove("theme-light");
    localStorage.removeItem("bycoda.colorScheme");
    vi.unstubAllGlobals();
  });

  it("follows the applied dark theme even when system preference is light and storage is unset", () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal(
      "matchMedia",
      vi.fn().mockImplementation((query: string) => ({
        matches: query.includes("light"),
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    );
    applyThemePreference("dark");

    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    act(() =>
      root!.render(
        createElement(
          "div",
          null,
          createElement(BrandMark),
          createElement(BrandMark, { variant: "smallMark" }),
          createElement(BrandMark, { variant: "wordmark" }),
        ),
      ),
    );

    const images = [...container.querySelectorAll("img")].map((img) => img.getAttribute("src"));
    expect(images).toEqual([
      PRODUCT_IDENTITY.logoOnDarkSrc,
      PRODUCT_IDENTITY.smallLogoOnDarkSrc,
      PRODUCT_IDENTITY.wordmarkOnDarkSrc,
    ]);

    act(() => {
      applyThemePreference("light");
    });
    const lightImages = [...container.querySelectorAll("img")].map((img) =>
      img.getAttribute("src"),
    );
    expect(lightImages).toEqual([
      PRODUCT_IDENTITY.logoSrc,
      PRODUCT_IDENTITY.smallLogoSrc,
      PRODUCT_IDENTITY.wordmarkSrc,
    ]);
  });
});
