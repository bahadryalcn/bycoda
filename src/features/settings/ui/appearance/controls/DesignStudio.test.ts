// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DesignDraft } from "../../../model/designs";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async () => []),
  isTauri: () => false,
  convertFileSrc: (path: string) => path,
}));
vi.mock("../../useAppearanceSettings", () => ({ useAppearanceSettings: () => ({}) }));
vi.mock("./DesignEditor", () => ({ DesignEditor: () => null }));
vi.mock("./AppearanceModelPicker", () => ({ AppearanceModelPicker: () => null }));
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
const { resetGeneratorSession, writeGeneratorValue } = await import("./themeGeneratorSession");

let root: Root;
const props = () => library.props as Library;
const render = (kind: "themes" | "image", project?: string) =>
  act(async () =>
    root.render(createElement(DesignStudio, { target: { kind, project }, onClose: () => {} })),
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

it("opens a saved design as the result that the next message changes", async () => {
  await render("image");
  await openSaved();
  await act(async () => writeGeneratorValue("prompt", "Darker", ""));
  await act(async () => props().openDesign(design));
  expect(readDraftSlot("image")?.draft.name).toBe("Lake");
  expect(document.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe("Create");
  expect(document.body.textContent).toContain("Editing Lake");
  expect(document.querySelector("textarea")?.value).toBe("Darker");
});

it("keeps a fixed height while each part scrolls on its own", async () => {
  await render("themes");
  // `tall` is one working height for every tab, so switching tabs never resizes the dialog.
  expect(document.querySelector('[class*="h-[min(760px,85dvh)]"]')).toBeTruthy();
  // The message field is outside the scrolling conversation, so it never leaves the view.
  const chat = document.querySelector(".studio-chat-scroll")!;
  expect(chat.getAttribute("data-axis")).toBe("y");
  expect(chat.getAttribute("data-scrollbar")).toBe("always");
  expect(chat.querySelector("textarea")).toBeNull();
  expect(document.querySelector(".popover-solid")).toBeNull();
  expect(document.querySelector(".popover-backdrop")).toBeTruthy();
  await openSaved();
  expect(document.querySelector('[role="tabpanel"]')?.classList.contains("studio-tab-panel")).toBe(
    true,
  );
});

it("keeps the theme's background choices behind Options", async () => {
  await render("themes");
  const options = document.querySelector<HTMLElement>('button[aria-label="Options"]')!;
  await act(async () => options.click());
  expect(document.querySelector('button[aria-label="Background: Auto"]')).toBeTruthy();
  expect(document.querySelector('button[aria-label="Image provider: Codex"]')).toBeTruthy();
  await act(async () => writeGeneratorValue("backgroundMode", "live", "auto"));
  expect(document.querySelector('button[aria-label="Background: Live"]')).toBeTruthy();
  expect(document.querySelector('button[aria-label^="Image provider"]')).toBeNull();
});
