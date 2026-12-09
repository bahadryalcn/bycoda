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
  it("assigns unique uppercase codes, distinct solid colors, varied silhouettes, and WCAG contrast", () => {
    const names = [
      "clinic",
      "pf-api",
      "bycoda",
      "bycoda-mobile",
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
    for (const name of names) {
      const item = assigned.get(name)!;
      expect(item).toBeDefined();
      expect(item.code.length).toBeGreaterThanOrEqual(1);
      expect(item.code.length).toBeLessThanOrEqual(2);
      expect(item.firstChar).toBe(item.firstChar.toUpperCase());
      expect(item.secondChar).toBe(item.secondChar.toUpperCase());
      expect(item.contrastRatio).toBeGreaterThanOrEqual(5.2);
      expect(MONOGRAM_SILHOUETTES[item.shapeIndex]).toBe(item.shapePath);
      codes.add(item.code);
      hues.add(item.hue);
      shapes.add(item.shapeIndex);
    }

    // Zero duplicate letter codes and zero duplicate colors across all 12 projects
    expect(codes.size).toBe(names.length);
    expect(hues.size).toBe(names.length);
    expect(shapes.size).toBeGreaterThanOrEqual(6);
  });

  it("scales font size down for wide pairs like MW/WW so letters never crowd or overflow tight shapes", () => {
    const narrow = resolveProjectMonogram("clinic", { peers: ["clinic"], variant: 0 });
    const wide = resolveProjectMonogram("my-wiki", { peers: ["my-wiki"], variant: 0 });
    expect(wide.code).toBe("MW");
    expect(wide.fontSize).toBeLessThan(narrow.fontSize);
    expect(wide.fontSize).toBeLessThanOrEqual(9.0);
  });

  it("disambiguates colliding initials cleanly without ever duplicating", () => {
    const names = ["bycoda", "bycoda-app", "bycoda-api", "bycoda-admin", "bycoda-agent"];
    const assigned = assignProjectMonograms(names);
    const codes = names.map((name) => assigned.get(name)!.code);
    expect(new Set(codes).size).toBe(names.length);
    expect(codes[0]).toBe("BY");
    expect(codes[1]).toBe("BA");
  });

  it("re-anchors solid fill to an explicit color while keeping white ink readable", () => {
    const base = resolveProjectMonogram("clinic", { peers: ["clinic", "pf-api"], variant: 0 });
    const recolored = resolveProjectMonogram("clinic", {
      peers: ["clinic", "pf-api"],
      color: "#eab308",
      variant: 0,
    });
    expect(recolored.code).toBe(base.code);
    expect(recolored.shapeIndex).toBe(base.shapeIndex);
    expect(recolored.hue).toBe(extractHueFromColor("#eab308"));
    expect(recolored.contrastRatio).toBeGreaterThanOrEqual(5.2);
  });

  it("cycles shape and vivid solid color on demand while keeping readable contrast", () => {
    const initial = resolveProjectMonogram("bycoda", { peers: ["bycoda"], variant: 0 });
    const nextVariant = cycleProjectMonogramVariant("bycoda");
    expect(nextVariant).toBeGreaterThan(0);
    const next = resolveProjectMonogram("bycoda", { peers: ["bycoda"], variant: nextVariant });
    expect(next.code).toBe(initial.code);
    expect(next.shapeIndex).not.toBe(initial.shapeIndex);
    expect(next.hue).not.toBe(initial.hue);
    expect(next.contrastRatio).toBeGreaterThanOrEqual(5.2);
  });

  it("extracts hue from hex, hsl, and rgb strings", () => {
    expect(extractHueFromColor("#ff0000")).toBe(0);
    expect(extractHueFromColor("#00ff00")).toBe(120);
    expect(extractHueFromColor("#0000ff")).toBe(240);
    expect(extractHueFromColor("hsl(211, 92%, 62%)")).toBe(211);
    expect(extractHueFromColor("rgb(0, 128, 255)")).toBe(210);
    expect(extractHueFromColor(null)).toBeNull();
  });

  it("computes accurate WCAG luminance contrast ratios", () => {
    expect(hslContrastRatio([0, 0, 100], [0, 0, 0])).toBeCloseTo(21, 1);
    expect(hslContrastRatio([210, 50, 50], [210, 50, 50])).toBeCloseTo(1, 2);
  });
});
