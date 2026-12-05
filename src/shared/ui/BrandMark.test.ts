import { describe, expect, it } from "vitest";
import { PRODUCT_IDENTITY } from "../lib/productIdentity";
import { brandSrc } from "./BrandMark";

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
