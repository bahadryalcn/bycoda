// @vitest-environment happy-dom
import {
  chooseSelect,
  openSelect,
  selectTrigger,
} from "../../../../../shared/ui/Select.test-support";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  loadCrewTheme,
  loadTabAnimationsEnabled,
  saveCrewGrowthEnabled,
  saveCrewSceneEnabled,
  saveCrewTheme,
  saveTabAnimationsEnabled,
} from "../../../model/settings";
import {
  loadDecorativeMotionEnabled,
  loadPauseBackgroundsUnfocused,
  noteDisplayRefreshRate,
  saveDecorativeMotionEnabled,
  saveFollowSystemMotionEnabled,
  savePauseBackgroundsUnfocused,
  savedMotionChoice,
} from "../../../model/decorativeMotion";
import { CrewStageCard } from "./CrewStageCard";

vi.mock("../../../../sessions/ui/crewCodeArt", () => ({
  CODE_WIDTH: 1040,
  CODE_HEIGHT: 300,
  SIGN_TOP: 14,
  SIGN_HEIGHT: 58,
  CREW_TOP: 0,
  loadCrewSignLogo: () => Promise.resolve(),
  createCodeArtPainter: () => Object.assign(vi.fn(), { dispose: vi.fn() }),
}));
vi.mock("../../../../sessions/ui/crewThemes", () => ({ riggedCrewTheme: () => null }));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({
    matches: true,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  vi.stubGlobal("IntersectionObserver", undefined);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(800);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(240);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
    width: 800,
    height: 240,
    top: 0,
    bottom: 240,
    left: 0,
    right: 800,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  });
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  localStorage.clear();
  saveCrewSceneEnabled(true);
  saveCrewTheme("classic");
  saveDecorativeMotionEnabled(true);
});
afterEach(() => {
  saveCrewTheme("classic");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("stops a running preview when decorative animations are disabled", async () => {
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(CrewStageCard)));
    expect(host.querySelector(".crew-scene")?.getAttribute("data-motion")).toBe("running");
    const toggle = host.querySelector<HTMLButtonElement>(
      '[role="switch"][aria-label="Decorative animations"]',
    );
    expect(toggle).not.toBeNull();
    await act(async () => toggle!.click());
    expect(host.querySelector(".crew-scene")?.getAttribute("data-motion")).toBe("still");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    saveDecorativeMotionEnabled(true);
  }
});

it("offers a motion reset for a stored Off that equals the high-refresh automatic value", async () => {
  noteDisplayRefreshRate(120);
  saveDecorativeMotionEnabled(false);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const reset = () => host.querySelector<HTMLButtonElement>('[aria-label="Reset motion"]');
  try {
    await act(async () => root.render(createElement(CrewStageCard)));
    expect(reset()).not.toBeNull();
    await act(async () => reset()!.click());
    expect(savedMotionChoice()).toBeUndefined();
    expect(reset()).toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    noteDisplayRefreshRate(null);
    saveDecorativeMotionEnabled(true);
  }
});

it("saves the selected theme and keeps the real scene still under reduced motion", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(CrewStageCard)));
    await chooseSelect(selectTrigger(host, "Crew theme"), "Star Wars");
    expect(loadCrewTheme()).toBe("star-wars");
    expect(host.querySelector(".crew-scene")?.getAttribute("data-theme")).toBe("star-wars");
    expect(host.querySelector(".crew-scene")?.getAttribute("data-motion")).toBe("still");
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("offers The Matrix as a selectable theme", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(CrewStageCard)));
    const choices = await openSelect(selectTrigger(host, "Crew theme"));
    const options = choices.map((button) => button.textContent?.trim());
    expect(options).toEqual(["Classic crew", "Star Wars", "The Lord of the Rings", "The Matrix"]);
    const matrix = choices.find((button) => button.textContent === "The Matrix");
    expect(matrix).toBeDefined();
    await act(async () => matrix!.click());
    expect(loadCrewTheme()).toBe("matrix");
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("collapses the stage and disables the theme row while the crew is off", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(CrewStageCard)));
    const toggle = host.querySelector<HTMLButtonElement>(
      '[role="switch"][aria-label="Agent crew"]',
    );
    expect(toggle).not.toBeNull();
    await act(async () => toggle!.click());
    const row = host.querySelector("#setting-crew-theme");
    expect(row?.getAttribute("data-disabled")).toBe("true");
    expect(row?.querySelector(".crew-scene")).toBeNull();
    expect(selectTrigger(row!, "Crew theme").disabled).toBe(true);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    saveCrewSceneEnabled(true);
  }
});

it("previews classic context color while preserving working seats", async () => {
  saveCrewGrowthEnabled(false);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(CrewStageCard)));
    const labels = [...host.querySelectorAll(".crew-scene__label")];
    expect(labels.map((label) => label.getAttribute("data-charge"))).toEqual([
      "15",
      "35",
      "50",
      "70",
      "90",
      "100",
    ]);
    expect(
      labels
        .filter((label) => label.getAttribute("data-working") === "true")
        .map((label) => labels.indexOf(label)),
    ).toEqual([0, 2, 3]);
    expect(labels.every((label) => label.getAttribute("data-age") === "3")).toBe(true);
    const toggle = host.querySelector<HTMLButtonElement>(
      '[role="switch"][aria-label="Grow with context"]',
    );
    await act(async () => toggle!.click());
    expect(host.querySelectorAll("[data-charge]")).toHaveLength(0);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("disables dependent motion switches under OS reduced motion while preserving saved choices", async () => {
  saveDecorativeMotionEnabled(true);
  savePauseBackgroundsUnfocused(true);
  saveTabAnimationsEnabled(true);
  saveFollowSystemMotionEnabled(true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(CrewStageCard)));
    const decorativeRow = host.querySelector("#setting-decorative-motion")!;
    const pauseRow = host.querySelector("#setting-pause-backgrounds-unfocused")!;
    const tabRow = host.querySelector("#setting-tab-animations")!;
    expect(decorativeRow.getAttribute("data-disabled")).toBe("true");
    expect(decorativeRow.textContent).toContain("Your system requests reduced motion");
    expect(pauseRow.getAttribute("data-disabled")).toBe("true");
    expect(tabRow.getAttribute("data-disabled")).toBe("true");
    expect(decorativeRow.querySelector<HTMLButtonElement>('[role="switch"]')?.disabled).toBe(true);
    expect(pauseRow.querySelector<HTMLButtonElement>('[role="switch"]')?.disabled).toBe(true);
    expect(tabRow.querySelector<HTMLButtonElement>('[role="switch"]')?.disabled).toBe(true);
    // Turning Follow system setting off restores interactive switches with saved values intact.
    const follow = host.querySelector<HTMLButtonElement>(
      '[role="switch"][aria-label="Follow system setting"]',
    )!;
    await act(async () => follow.click());
    expect(decorativeRow.getAttribute("data-disabled")).toBeNull();
    expect(pauseRow.getAttribute("data-disabled")).toBeNull();
    expect(tabRow.getAttribute("data-disabled")).toBeNull();
    expect(loadDecorativeMotionEnabled()).toBe(true);
    expect(loadPauseBackgroundsUnfocused()).toBe(true);
    expect(loadTabAnimationsEnabled()).toBe(true);
    // Turning Decorative animations off disables Pause backgrounds when unfocused only.
    const decorativeToggle = decorativeRow.querySelector<HTMLButtonElement>('[role="switch"]')!;
    await act(async () => decorativeToggle.click());
    expect(pauseRow.getAttribute("data-disabled")).toBe("true");
    expect(tabRow.getAttribute("data-disabled")).toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    saveFollowSystemMotionEnabled(true);
    saveDecorativeMotionEnabled(true);
    saveTabAnimationsEnabled(false);
  }
});
