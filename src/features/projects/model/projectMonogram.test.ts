import { describe, expect, it } from "vitest";
import {
  MONOGRAM_MIN_ADJACENT_HUE_GAP,
  MONOGRAM_SHAPE_PATH,
  MONOGRAM_TYPOGRAPHY,
  assignProjectMonograms,
  cycleProjectMonogramVariant,
  extractHueFromColor,
  hslContrastRatio,
  hueDistance,
  resolveProjectMonogram,
} from "./projectMonogram";

const RAIL_NAMES = [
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
  "my-wiki",
  "Work",
  "Personal",
  "docs",
  "gateway",
  "notes",
  "ops",
  "studio",
  "tasks",
  "vault",
];

describe("projectMonogram", () => {
  it("assigns unique uppercase codes, spread solid colors, and WCAG contrast", () => {
    const names = RAIL_NAMES.slice(0, 12);
    const assigned = assignProjectMonograms(names);
    expect(assigned.size).toBe(names.length);

    const codes = new Set<string>();
    const hues = new Set<number>();
    for (const name of names) {
      const item = assigned.get(name)!;
      expect(item).toBeDefined();
      expect(item.code.length).toBeGreaterThanOrEqual(1);
      expect(item.code.length).toBeLessThanOrEqual(2);
      expect(item.firstChar).toBe(item.firstChar.toUpperCase());
      expect(item.secondChar).toBe(item.secondChar.toUpperCase());
      expect(item.contrastRatio).toBeGreaterThanOrEqual(5.2);
      codes.add(item.code);
      hues.add(item.hue);
    }
    expect(codes.size).toBe(names.length);
    expect(hues.size).toBeGreaterThanOrEqual(9);
  });

  it("never gives consecutive rail entries the same or a close hue", () => {
    for (let size = 2; size <= RAIL_NAMES.length; size++) {
      const names = RAIL_NAMES.slice(0, size);
      const assigned = assignProjectMonograms(names);
      const hues = names.map((name) => assigned.get(name.toLowerCase())!.hue);
      for (let index = 1; index < hues.length; index++) {
        expect(hueDistance(hues[index - 1], hues[index])).toBeGreaterThanOrEqual(
          MONOGRAM_MIN_ADJACENT_HUE_GAP,
        );
      }
    }
  });

  it("keeps explicit colors as given and spaces auto neighbors away from them", () => {
    const names = [
      "alpha",
      { name: "beta", color: "#16a34a" },
      "gamma",
      "delta",
      { name: "epsilon", color: "hsl(218, 80%, 45%)" },
      "zeta",
    ];
    const assigned = assignProjectMonograms(names);
    const hue = (name: string) => assigned.get(name)!.hue;
    expect(hue("beta")).toBe(extractHueFromColor("#16a34a"));
    expect(hue("epsilon")).toBe(218);
    const order = ["alpha", "beta", "gamma", "delta", "epsilon", "zeta"];
    for (let index = 1; index < order.length; index++) {
      expect(hueDistance(hue(order[index - 1]), hue(order[index]))).toBeGreaterThanOrEqual(
        MONOGRAM_MIN_ADJACENT_HUE_GAP,
      );
    }
  });

  it("uses one rounded-square shape and one typography treatment for every badge", () => {
    const assigned = assignProjectMonograms([...RAIL_NAMES, "x", "a-b-c", "ŞÖ-test"]);
    expect(assigned.size).toBeGreaterThan(20);
    for (const item of assigned.values()) {
      expect(item.shapePath).toBe(MONOGRAM_SHAPE_PATH);
      expect(item.fontSize).toBe(MONOGRAM_TYPOGRAPHY.fontSize);
      expect(item.letterSpacing).toBe(MONOGRAM_TYPOGRAPHY.letterSpacing);
    }
    expect(MONOGRAM_TYPOGRAPHY.fontWeight).toBeLessThanOrEqual(700);
    expect(MONOGRAM_SHAPE_PATH).not.toMatch(/L/);
    const recolored = resolveProjectMonogram("clinic", { peers: ["clinic"], color: "#eab308" });
    expect(recolored.shapePath).toBe(MONOGRAM_SHAPE_PATH);
    expect(recolored.fontSize).toBe(MONOGRAM_TYPOGRAPHY.fontSize);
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
    expect(recolored.hue).toBe(extractHueFromColor("#eab308"));
    expect(recolored.contrastRatio).toBeGreaterThanOrEqual(5.2);
  });

  it("cycles to another well-separated solid hue on demand while keeping readable contrast", () => {
    const peers = ["clinic", "bycoda", "pf-api"];
    const initial = resolveProjectMonogram("bycoda", { peers, variant: 0 });
    const nextVariant = cycleProjectMonogramVariant("bycoda");
    expect(nextVariant).toBeGreaterThan(0);
    const next = resolveProjectMonogram("bycoda", { peers, variant: nextVariant });
    const before = resolveProjectMonogram("clinic", { peers, variant: 0 });
    expect(next.code).toBe(initial.code);
    expect(next.shapePath).toBe(initial.shapePath);
    expect(next.hue).not.toBe(initial.hue);
    expect(hueDistance(next.hue, before.hue)).toBeGreaterThanOrEqual(MONOGRAM_MIN_ADJACENT_HUE_GAP);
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
