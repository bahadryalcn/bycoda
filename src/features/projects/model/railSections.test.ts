// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";
import {
  applyShownSectionOrder,
  isDefaultRailSectionOrder,
  loadRailSectionOrder,
  loadRailSectionCollapse,
  toggleRailSectionCollapse,
  moveRailSection,
  normalizeRailSectionOrder,
  resetRailSectionOrder,
  saveRailSectionOrder,
  type RailSectionId,
} from "./railSections";

const DEFAULT: RailSectionId[] = ["last-sessions", "no-project", "pinned", "projects", "crews"];

describe("normalizeRailSectionOrder", () => {
  it("falls back to the default order", () => {
    expect(normalizeRailSectionOrder(null)).toEqual(DEFAULT);
    expect(normalizeRailSectionOrder("nope")).toEqual(DEFAULT);
    expect(normalizeRailSectionOrder([])).toEqual(DEFAULT);
  });

  it("keeps a stored order, drops legacy groups id, and appends missing sections in default order", () => {
    expect(normalizeRailSectionOrder(["projects", "groups"])).toEqual([
      "projects",
      "last-sessions",
      "no-project",
      "pinned",
      "crews",
    ]);
  });

  it("ignores unknown ids, repeats and non-strings", () => {
    expect(normalizeRailSectionOrder(["future", "crews", "crews", 4, "pinned"])).toEqual([
      "crews",
      "pinned",
      "last-sessions",
      "no-project",
      "projects",
    ]);
  });

  it("keeps custom order and drops removed legacy sections", () => {
    expect(normalizeRailSectionOrder(["projects", "last-sessions", "pinned", "groups"])).toEqual([
      "projects",
      "last-sessions",
      "no-project",
      "pinned",
      "crews",
    ]);
  });
});

describe("moveRailSection", () => {
  it("moves a section up, down and to the top", () => {
    expect(moveRailSection(DEFAULT, "projects", "up")).toEqual([
      "last-sessions",
      "no-project",
      "projects",
      "pinned",
      "crews",
    ]);
    expect(moveRailSection(DEFAULT, "pinned", "down")).toEqual([
      "last-sessions",
      "no-project",
      "projects",
      "pinned",
      "crews",
    ]);
    expect(moveRailSection(DEFAULT, "projects", "top")[0]).toBe("projects");
  });

  it("does nothing at the ends", () => {
    expect(moveRailSection(DEFAULT, "last-sessions", "up")).toEqual(DEFAULT);
    expect(moveRailSection(DEFAULT, "crews", "down")).toEqual(DEFAULT);
  });

  it("steps over sections that are not on screen", () => {
    const shown = new Set<RailSectionId>(["last-sessions", "projects"]);
    expect(moveRailSection(DEFAULT, "projects", "up", shown)).toEqual([
      "projects",
      "last-sessions",
      "no-project",
      "pinned",
      "crews",
    ]);
    expect(moveRailSection(DEFAULT, "last-sessions", "down", shown)).toEqual([
      "no-project",
      "pinned",
      "projects",
      "last-sessions",
      "crews",
    ]);
    expect(moveRailSection(DEFAULT, "projects", "down", shown)).toEqual(DEFAULT);
  });
});

describe("applyShownSectionOrder", () => {
  it("lets hidden sections keep their slot", () => {
    // No project and Pinned are hidden.
    expect(applyShownSectionOrder(DEFAULT, ["projects", "last-sessions", "crews"])).toEqual([
      "projects",
      "no-project",
      "pinned",
      "last-sessions",
      "crews",
    ]);
  });

  it("returns the order unchanged for a malformed drag", () => {
    expect(applyShownSectionOrder(DEFAULT, ["projects", "projects"])).toEqual(DEFAULT);
  });
});

describe("saved section order", () => {
  beforeEach(() => localStorage.clear());

  it("round-trips and resets", () => {
    expect(loadRailSectionOrder()).toEqual(DEFAULT);
    saveRailSectionOrder(["no-project", "projects", "crews", "pinned", "last-sessions"]);
    expect(loadRailSectionOrder()).toEqual([
      "no-project",
      "projects",
      "crews",
      "pinned",
      "last-sessions",
    ]);
    expect(isDefaultRailSectionOrder(loadRailSectionOrder())).toBe(false);
    resetRailSectionOrder();
    expect(loadRailSectionOrder()).toEqual(DEFAULT);
    expect(isDefaultRailSectionOrder(loadRailSectionOrder())).toBe(true);
  });

  it("survives corrupt storage", () => {
    localStorage.setItem("bycoda.projectRailSectionOrder", "{oops");
    expect(loadRailSectionOrder()).toEqual(DEFAULT);
  });
});

describe("saved section collapse", () => {
  beforeEach(() => localStorage.clear());

  it("starts expanded and preserves the other section when toggling", () => {
    expect(loadRailSectionCollapse()).toEqual({
      pinned: false,
      crews: false,
      projects: false,
    });
    toggleRailSectionCollapse("projects");
    expect(loadRailSectionCollapse()).toEqual({
      pinned: false,
      crews: false,
      projects: true,
    });
    toggleRailSectionCollapse("pinned");
    expect(loadRailSectionCollapse()).toMatchObject({
      pinned: true,
      projects: true,
    });
    toggleRailSectionCollapse("pinned");
    toggleRailSectionCollapse("crews");
    expect(loadRailSectionCollapse()).toEqual({
      pinned: false,
      crews: true,
      projects: true,
    });
  });

  it("ignores malformed storage and non-boolean values", () => {
    localStorage.setItem("bycoda.projectRailSectionCollapse", "{oops");
    expect(loadRailSectionCollapse()).toEqual({
      pinned: false,
      crews: false,
      projects: false,
    });
    localStorage.setItem("bycoda.projectRailSectionCollapse", '{"crews":"false","projects":true}');
    expect(loadRailSectionCollapse()).toEqual({
      pinned: false,
      crews: false,
      projects: true,
    });
  });
});
