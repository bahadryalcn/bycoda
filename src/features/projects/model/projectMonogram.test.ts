import { describe, expect, it } from "vitest";
import {
  MONOGRAM_SILHOUETTES,
  assignProjectMonograms,
  cycleProjectMonogramVariant,
  extractHueFromColor,
  hslContrastRatio,
  resolveProjectMonogram,
} from "./projectMonogram";

describe("projectMonogram", () => {
  it("assigns unique codes, distinct hues, varied silhouettes, and WCAG AAA contrast across a project list", () => {
    const names = [
      "clinic",
      "pf-api",
      "bycoda",
      "bycoda-mobile",
      "bycoda-api",
      "hub-admin",
      "clean-ui",
      "promo-web",
      "analytics",
      "blog-cms",
      "center-ops",
      "yaml-kit",
      "builder",
    ];
    const assigned = assignProjectMonograms(names);
    expect(assigned.size).toBe(names.length);

    const codes = new Set<string>();
    const hues = new Set<number>();
    const shapes = new Set<number>();
    const modes = new Set<string>();
    for (const name of names) {
      const item = assigned.get(name)!;
      expect(item).toBeDefined();
      expect(item.code.length).toBeGreaterThanOrEqual(1);
      expect(item.code.length).toBeLessThanOrEqual(2);
      expect(item.firstChar).toBe(item.firstChar.toUpperCase());
      expect(item.secondChar).toBe(item.secondChar.toUpperCase());
      expect(item.contrastRatio).toBeGreaterThanOrEqual(7);
      expect(MONOGRAM_SILHOUETTES[item.shapeIndex]).toBe(item.shapePath);
      codes.add(item.code);
      hues.add(item.hue);
      shapes.add(item.shapeIndex);
      modes.add(item.mode);
    }

    // Zero duplicate letter codes and zero duplicate hues across all 13 projects
    expect(codes.size).toBe(names.length);
    expect(hues.size).toBe(names.length);
    expect(shapes.size).toBeGreaterThanOrEqual(6);
    expect(modes).toEqual(new Set(["deep", "bright", "framed"]));
  });

  it("disambiguates colliding initials cleanly without ever duplicating", () => {
    const names = ["bycoda", "bycoda-app", "bycoda-api", "bycoda-admin", "bycoda-agent"];
    const assigned = assignProjectMonograms(names);
    const codes = names.map((name) => assigned.get(name)!.code);
    expect(new Set(codes).size).toBe(names.length);
    expect(codes[0]).toBe("BY");
    expect(codes[1]).toBe("BA");
  });

  it("re-anchors palette to an explicit color while keeping WCAG >= 7:1 contrast", () => {
    const base = resolveProjectMonogram("clinic", { peers: ["clinic", "pf-api"] });
    const recolored = resolveProjectMonogram("clinic", {
      peers: ["clinic", "pf-api"],
      color: "#eab308",
    });
    expect(recolored.code).toBe(base.code);
    expect(recolored.shapeIndex).toBe(base.shapeIndex);
    expect(recolored.hue).toBe(extractHueFromColor("#eab308"));
    expect(recolored.contrastRatio).toBeGreaterThanOrEqual(7);
  });

  it("extracts hue from hex, hsl, and rgb strings", () => {
    expect(extractHueFromColor("#ff0000")).toBe(0);
    expect(extractHueFromColor("#00ff00")).toBe(120);
    expect(extractHueFromColor("#0000ff")).toBe(240);
    expect(extractHueFromColor("hsl(211, 92%, 62%)")).toBe(211);
    expect(extractHueFromColor("rgb(0, 128, 255)")).toBe(210);
    expect(extractHueFromColor(null)).toBeNull();
  });

  it("cycles shape, mode, and hue on demand while preserving WCAG >= 7:1 contrast", () => {
    const initial = resolveProjectMonogram("bycoda", { peers: ["bycoda"], variant: 0 });
    const nextVariant = cycleProjectMonogramVariant("bycoda");
    expect(nextVariant).toBeGreaterThan(0);
    const next = resolveProjectMonogram("bycoda", { peers: ["bycoda"], variant: nextVariant });
    expect(next.code).toBe(initial.code);
    expect(next.shapeIndex).not.toBe(initial.shapeIndex);
    expect(next.mode).not.toBe(initial.mode);
    expect(next.hue).not.toBe(initial.hue);
    expect(next.contrastRatio).toBeGreaterThanOrEqual(7);
  });

  it("computes accurate WCAG luminance contrast ratios", () => {
    expect(hslContrastRatio([0, 0, 100], [0, 0, 0])).toBeCloseTo(21, 1);
    expect(hslContrastRatio([210, 50, 50], [210, 50, 50])).toBeCloseTo(1, 2);
  });
});
