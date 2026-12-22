// @vitest-environment happy-dom
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ConfirmRequest } from "../../../../../shared/ui/ConfirmDialog";
import type { AppearanceSettings } from "../../useAppearanceSettings";
import type { DesignDraft } from "../../../model/designs";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
  isTauri: () => false,
  convertFileSrc: (path: string) => path,
}));
vi.mock("./DesignPreview", () => ({ DesignPreview: () => null }));
const saved = vi.hoisted(() => ({ apply: vi.fn(), remove: vi.fn(), save: vi.fn() }));
vi.mock("../../../runtime/savedDesigns", async (original) => ({
  ...(await original<typeof import("../../../runtime/savedDesigns")>()),
  applyDesign: saved.apply,
  removeAppliedDesign: saved.remove,
  saveDesign: saved.save,
}));

const dismissed = vi.hoisted(() => vi.fn(async (_jobId: string) => {}));
vi.mock("../../../runtime/appearanceJobs", () => ({ dismissAppearanceJob: dismissed }));

const { DesignEditor } = await import("./DesignEditor");
const { readDraftSlot, writeDraftSlot } = await import("../../../runtime/designDrafts");
const { resetGeneratorSession } = await import("./themeGeneratorSession");
const { saveChatBackgroundPath } = await import("../../../model/appearance");
const { captureAppearanceSnapshot } = await import("../../../model/appearanceSnapshot");
const motion = await import("../../../model/decorativeMotion");

let root: Root;
let host: HTMLDivElement;
let systemReduced: boolean;
let asked: ConfirmRequest[];
const onError = vi.fn();
const onTarget = vi.fn();
const onChange = vi.fn();
const another = vi.fn();

const button = (label: string) =>
  [...host.querySelectorAll("button")].find((entry) => entry.textContent?.trim() === label);
const draft = (path = "/owned/lake.png") => ({
  kind: "image" as const,
  name: "Lake",
  prompt: "A quiet lake",
  path,
  look: {},
});

async function render(extra: Partial<ComponentProps<typeof DesignEditor>> = {}) {
  await act(async () =>
    root.render(
      createElement(DesignEditor, {
        kind: "image",
        appearance: {} as AppearanceSettings,
        target: "global",
        onTarget,
        working: false,
        perform: async (action) => {
          await action();
        },
        onError,
        generation: { changeable: "Lake", another } as never,
        onChange,
        // The owner confirms later, through `answer`.
        confirm: async (request) => {
          asked.push(request);
          return true;
        },
        ...extra,
      }),
    ),
  );
}
const click = (label: string) => act(async () => button(label)!.click());
const answer = () =>
  act(async () => void (await asked.at(-1)!.onConfirm?.({ acknowledged: true })));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  systemReduced = false;
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({
      matches: systemReduced,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  );
  localStorage.clear();
  window.dispatchEvent(new StorageEvent("storage", { key: null }));
  resetGeneratorSession();
  vi.clearAllMocks();
  asked = [];
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  motion.noteDisplayRefreshRate(null);
  vi.unstubAllGlobals();
});

it("offers no design actions before there is a draft", async () => {
  await render();
  expect(button("Use now")).toBeUndefined();
  expect(button("Save")).toBeUndefined();
});

it("offers to use, change or replace every result", async () => {
  writeDraftSlot("image", { draft: draft(), dirty: true });
  await render();
  await click("Change");
  expect(onChange).toHaveBeenCalledOnce();
  await click("Try something else");
  expect(another).toHaveBeenCalledOnce();
  // Neither puts the design in use.
  expect(saved.apply).not.toHaveBeenCalled();
});

it("applies a draft, but only a project's studio asks where", async () => {
  writeDraftSlot("image", { draft: draft(), dirty: true });
  await render();
  expect(host.textContent).not.toContain("Apply to");
  await click("Use now");
  expect(saved.apply).toHaveBeenLastCalledWith(expect.anything(), draft(), undefined);
  await render({ project: "/shop", target: "project" });
  expect(host.textContent).toContain("Apply to");
  await click("Use now");
  expect(saved.apply).toHaveBeenLastCalledWith(expect.anything(), draft(), "/shop");
});

it("discards a draft only after the question", async () => {
  writeDraftSlot("image", { draft: draft(), dirty: true });
  await render();
  await click("Discard draft");
  expect(readDraftSlot("image")).toBeDefined();
  await answer();
  expect(readDraftSlot("image")).toBeUndefined();
});

it("keeps a name typed while the design was being saved as an unsaved change", async () => {
  writeDraftSlot("image", { draft: draft(), dirty: true });
  saved.save.mockImplementation(async () => {
    const slot = readDraftSlot("image")!;
    writeDraftSlot("image", { ...slot, draft: { ...slot.draft, name: "Lake at dusk" } });
    return { id: "one", name: "Lake", look: {}, createdAt: 1, updatedAt: 1 };
  });
  await render();
  await click("Save");
  expect(readDraftSlot("image")).toMatchObject({
    draft: { name: "Lake at dusk", saved: { id: "one" } },
    dirty: true,
  });
});

it("keeps a motion result on the Host, because its save may not be on disk yet", async () => {
  const { openDraft } = await import("../../../runtime/designDrafts");
  openDraft({ kind: "motion", name: "Calm", prompt: "Calm", look: {} }, "job");
  await render({ kind: "motion" });
  saved.save.mockResolvedValueOnce({
    id: "one",
    name: "Calm",
    look: {},
    createdAt: 1,
    updatedAt: 1,
  });
  await click("Save");
  expect(readDraftSlot("motion")?.draft.saved?.id).toBe("one");
  expect(dismissed).not.toHaveBeenCalled();
});

it("lets the Host drop a result only once it is saved, also under another name", async () => {
  const { openDraft } = await import("../../../runtime/designDrafts");
  openDraft(draft(), "job");
  const slot = readDraftSlot("image")!;
  // What the name field does.
  writeDraftSlot("image", {
    ...slot,
    draft: { ...slot.draft, name: "Lake at dusk" },
    dirty: true,
    jobId: undefined,
  });
  await render({ perform: (action) => action().then(undefined, () => {}) as Promise<void> });
  saved.save.mockRejectedValueOnce(new Error("full"));
  await click("Save");
  expect(dismissed).not.toHaveBeenCalled();
  saved.save.mockResolvedValueOnce({
    id: "one",
    name: "Lake at dusk",
    look: {},
    imageId: "0123456789abcdef01234567",
    createdAt: 1,
    updatedAt: 1,
  });
  await click("Save");
  expect(dismissed).toHaveBeenCalledExactlyOnceWith("job");
});

it("removes the design in use only after the question", async () => {
  saveChatBackgroundPath("/owned/lake.png");
  writeDraftSlot("image", { draft: draft(), dirty: true });
  await render();
  await click("Remove from app");
  expect(saved.remove).not.toHaveBeenCalled();
  await answer();
  expect(saved.remove).toHaveBeenCalledOnce();
  // The design itself stays open.
  expect(readDraftSlot("image")).toBeDefined();
});

it("never removes another background that was applied while the question was open", async () => {
  saveChatBackgroundPath("/owned/lake.png");
  writeDraftSlot("image", { draft: draft(), dirty: true });
  await render();
  await click("Remove from app");
  await act(async () => saveChatBackgroundPath("/owned/forest.png"));
  await expect(
    Promise.resolve().then(() => asked[0].onConfirm?.({ acknowledged: true })),
  ).rejects.toThrow("Another design is in use now");
  expect(saved.remove).not.toHaveBeenCalled();
});

it("captures a motion preset on a fast display without the automatic value", async () => {
  const { DesignSources } = await import("./DesignSources");
  const openDesign = vi.fn(async (_draft: DesignDraft) => {});
  motion.noteDisplayRefreshRate(240);
  await act(async () =>
    root.render(
      createElement(DesignSources, {
        kind: "motion",
        working: false,
        perform: async (action) => void (await action()),
        openDesign,
      }),
    ),
  );
  await click("Use current design");
  expect(openDesign.mock.calls.at(-1)?.[0].look.motion).not.toHaveProperty("motionChoice");
});

it("shows a preset that matches the automatic value as current", async () => {
  motion.noteDisplayRefreshRate(240);
  const { motion: look, live } = captureAppearanceSnapshot();
  writeDraftSlot("motion", {
    draft: { kind: "motion", name: "Calm", prompt: "", look: { motion: look, live } },
    dirty: true,
  });
  await render({ kind: "motion" });
  expect(button("In use")).toBeDefined();
});

it("explains still motion by the rule that applies to each kind", async () => {
  const still = "Your system asks for reduced motion, so this stays still.";
  systemReduced = true;
  motion.saveFollowSystemMotionEnabled(false);
  const { motion: look } = captureAppearanceSnapshot();
  writeDraftSlot("motion", {
    draft: { kind: "motion", name: "Calm", prompt: "", look: { motion: look } },
    dirty: true,
  });
  // With "Follow system setting" off a preset plays, but HTML scenes and video still stop.
  await render({ kind: "motion" });
  expect(host.textContent).not.toContain(still);
  writeDraftSlot("scene", {
    draft: { ...draft("/owned/lake.html"), kind: "scene" },
    dirty: true,
  });
  await render({ kind: "scene" });
  expect(host.textContent).toContain(still);
});

it("offers to turn motion on when the owner turned it off", async () => {
  motion.saveDecorativeMotionEnabled(false);
  writeDraftSlot("scene", {
    draft: { ...draft("/owned/lake.html"), kind: "scene" },
    dirty: true,
  });
  await render({ kind: "scene" });
  expect(host.textContent).toContain("Motion is off, so this stays still.");
  await click("Turn on motion");
  expect(motion.savedMotionChoice()).toBe(true);
  expect(host.textContent).not.toContain("Motion is off");
});

it("leaves a saved design unchanged once its source edit is discarded", async () => {
  const { saveSavedThemes, loadSavedThemes } = await import("../../../model/savedThemes");
  const { draftReplaceable } = await import("../../../runtime/designDrafts");
  saveSavedThemes([{ id: "one", name: "Lake", look: {}, createdAt: 1, updatedAt: 1 }]);
  const [entry] = loadSavedThemes();
  writeDraftSlot("scene", {
    draft: { ...draft("/owned/lake.html"), kind: "scene", source: "<b>Lake</b>", saved: entry },
    dirty: false,
  });
  await render({ kind: "scene" });
  expect(host.textContent).not.toContain("Unsaved draft");
  await click("Edit source");
  const area = host.querySelector("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
      area,
      "<b>Changed</b>",
    );
    area.dispatchEvent(new Event("input", { bubbles: true }));
  });
  // While the edit is pending nothing may replace the draft without a question.
  expect(host.textContent).toContain("Unsaved draft");
  expect(draftReplaceable("scene", [])).toBe(false);
  await click("Discard source changes");
  expect(host.textContent).not.toContain("Unsaved draft");
  expect(button("Discard draft")).toBeUndefined();
  expect(draftReplaceable("scene", [])).toBe(true);
});
