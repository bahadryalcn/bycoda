// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { blameWidthSetting } from "./EditorBlameResize";

afterEach(() => localStorage.clear());

describe("remembered blame column width", () => {
  it("starts at the compact default and keeps a saved width", () => {
    expect(blameWidthSetting.load()).toBe(120);
    blameWidthSetting.save(200);
    expect(blameWidthSetting.load()).toBe(200);
  });

  it("falls back to the default for widths outside the allowed range or not numbers", () => {
    for (const raw of ["40", "999", "150.5", "wide", ""]) {
      localStorage.setItem("bycoda.editorBlameWidth", raw);
      expect(blameWidthSetting.load()).toBe(120);
    }
  });
});
