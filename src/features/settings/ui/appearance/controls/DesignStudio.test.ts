// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DesignDraft } from "../../../model/designs";
import type { StudioTarget } from "../../../model/aiStudio";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async () => []),
  isTauri: () => false,
  convertFileSrc: (path: string) => path,
}));
vi.mock("../../useAppearanceSettings", () => ({ useAppearanceSettings: () => ({}) }));
vi.mock("./ThemeGenerator", () => ({ ThemeGenerator: () => null }));
vi.mock("./ThemeGenerationActivity", () => ({ ThemeGenerationActivity: () => null }));
vi.mock("./DesignEditor", () => ({ DesignEditor: () => null }));
vi.mock("./AppearanceModelPicker", () => ({ AppearanceModelPicker: () => null }));
vi.mock("./ImageProviderButton", () => ({ ImageProviderButton: () => null }));
type Library = { project?: string; openDesign: (draft: DesignDraft) => Promise<void> };
const library = vi.hoisted(() => ({ props: undefined as unknown }));
vi.mock("./SavedDesigns", () => ({
  SavedDesigns: (props: object) => {
    library.props = props;
    return createElement("div", { "data-saved-designs": "" });
  },
}));

const { DesignStudio } = await import("./DesignStudio");
const { readDraftSlot } = await import("../../../runtime/designDrafts");
const { readGeneratorValue, resetGeneratorSession, writeGeneratorValue } =
  await import("./themeGeneratorSession");

let root: Root;
const props = () => library.props as Library;
const render = (
  kind: "themes" | "image",
  project?: string,
  initialView?: StudioTarget["initialView"],
) =>
  act(async () =>
    root.render(
      createElement(DesignStudio, { target: { kind, project, initialView }, onClose: () => {} }),
    ),
  );
const design: DesignDraft = {
  kind: "image",
  name: "Lake",
  prompt: "A quiet lake",
  path: "/owned/lake.png",
  look: {},
};

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  resetGeneratorSession();
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

const openSaved = () =>
  act(async () => {
    const tab = [...document.querySelectorAll<HTMLElement>("[role=tab]")].find(
      (entry) => entry.textContent === "Saved designs",
    );
    expect(tab).toBeTruthy();
    tab?.click();
  });

it("opens the shared library for the project from any kind", async () => {
  await render("themes", "/shop");
  await openSaved();
  expect(document.querySelectorAll("[data-saved-designs]")).toHaveLength(1);
  expect(props().project).toBe("/shop");
  await render("image", "/shop");
  expect(document.querySelectorAll("[data-saved-designs]")).toHaveLength(1);
});

it("fills in the description of an opened design, but keeps typed text", async () => {
  await render("image");
  await openSaved();
  await act(async () => props().openDesign(design));
  expect(readDraftSlot("image")?.draft.name).toBe("Lake");
  expect(document.querySelector("textarea")?.value).toBe("A quiet lake");
  await act(async () => writeGeneratorValue("prompt", "A forest", ""));
  await act(async () => props().openDesign({ ...design, kind: "scene", prompt: "Waves" }));
  expect(readGeneratorValue("prompt", "")).toBe("A forest");
});

it("shows the submit shortcut on the create button", async () => {
  await render("image");
  await act(async () => writeGeneratorValue("prompt", "A lake", ""));
  const create = [...document.querySelectorAll("button")].find((entry) =>
    entry.textContent?.includes("Create image"),
  )!;
  // A text button owns a tooltip only when it has something to add, here the shortcut.
  expect(create.hasAttribute("data-tooltip-owner")).toBe(true);
});

it("keeps a fixed height and scrolls each tab inside it, without card fills", async () => {
  await render("themes");
  // `tall` is one working height for every tab, so switching tabs never resizes the dialog.
  expect(document.querySelector('[class*="h-[min(760px,85dvh)]"]')).toBeTruthy();
  const panel = document.querySelector('[role="tabpanel"]')!;
  expect(panel.classList.contains("studio-tab-panel")).toBe(true);
  expect(panel.getAttribute("data-axis")).toBe("y");
  expect(panel.getAttribute("data-gutter")).toBe("stable");
  expect(panel.getAttribute("data-scrollbar")).toBe("always");
  expect(document.querySelector('.ai-studio [data-surface-role="card"]')).toBeNull();
  expect(document.querySelector(".studio-nav")?.getAttribute("data-surface-variant")).toBeNull();
  expect(document.querySelector(".popover-solid")).toBeNull();
  expect(document.querySelector(".popover-backdrop")).toBeTruthy();
  await openSaved();
  expect(document.querySelector('[role="tabpanel"]')?.classList.contains("studio-tab-panel")).toBe(
    true,
  );
});

it("opens Activity directly from the job toast", async () => {
  await render("image", undefined, "activity");
  expect(document.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toContain(
    "Recent activity",
  );
  expect(document.querySelector("textarea")).toBeNull();
});

it("shows upfront Background mode and Image provider controls for theme generation", async () => {
  await render("themes");
  expect(document.querySelector('button[aria-label="Background: Auto"]')).toBeTruthy();
  expect(
    document.querySelector('button[aria-label="Image provider: Codex ImageGen"]'),
  ).toBeTruthy();
  await act(async () => writeGeneratorValue("backgroundMode", "live", "auto"));
  expect(document.querySelector('button[aria-label="Background: Live"]')).toBeTruthy();
  expect(document.querySelector('button[aria-label^="Image provider"]')).toBeNull();
});
