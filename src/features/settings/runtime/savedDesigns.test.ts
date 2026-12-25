// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";
import {
  addBackgroundLibraryImage,
  deleteBackgroundLibraryImage,
  listBackgroundLibrary,
} from "../model/backgroundLibrary";
import { loadSavedThemes, saveSavedThemes, type SavedTheme } from "../model/savedThemes";
import {
  saveDesign,
  openSavedDesign,
  applyDesign,
  importDesign,
  exportDesign,
  canRemoveApplied,
  removeAppliedDesign,
} from "./savedDesigns";
import {
  clearProjectChatBackgroundSetting,
  loadProjectChatBackgroundSettings,
  saveProjectChatBackgroundSettings,
} from "../../projects/public/projectChatBackground";
import {
  clearProjectChatBackground,
  validateChatBackgroundMedia,
  saveChatBackgroundFrom,
} from "../../projects/public/chatBackground";
import { loadLiveBackground, saveLiveBackground } from "../model/liveBackground";
import type { DesignDraft } from "../model/designs";
import type { AppearanceSettings } from "../ui/useAppearanceSettings";
import { loadChatBackgroundPath, saveChatBackgroundPath } from "../model/appearance";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
  convertFileSrc: (path: string) => path,
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(), save: vi.fn() }));
vi.mock("../model/backgroundLibrary", () => ({
  addBackgroundLibraryImage: vi.fn(),
  deleteBackgroundLibraryImage: vi.fn(async () => undefined),
  listBackgroundLibrary: vi.fn(),
}));
vi.mock("../../projects/public/projectChatBackground", () => ({
  clearProjectChatBackgroundSetting: vi.fn(),
  loadProjectChatBackgroundSettings: vi.fn(),
  saveProjectChatBackgroundSettings: vi.fn(),
}));
vi.mock("../../projects/public/chatBackground", () => ({
  clearProjectChatBackground: vi.fn(async () => undefined),
  validateChatBackgroundMedia: vi.fn(),
  saveChatBackgroundFrom: vi.fn(),
}));
vi.mock("../ui/appearance/controls/savedThemeActions", () => ({
  applySavedTheme: vi.fn(async () => "applied"),
}));
vi.mock("../model/savedThemes", async (original) => {
  const actual = await original<typeof import("../model/savedThemes")>();
  return { ...actual, saveSavedThemes: vi.fn(actual.saveSavedThemes) };
});

const image = {
  id: "a".repeat(24),
  path: "/owned/library/a.html",
  source: "generated" as const,
  bytes: 10,
  createdMs: 0,
  prompt: null,
};
const draft: DesignDraft = {
  kind: "scene",
  name: "Lake",
  prompt: "Dusk",
  path: "/owned/asset.html",
  look: {
    image: { scope: "all", emptyOpacity: 0.3, sessionOpacity: 0.2, blur: 0, effect: "none" },
  },
};
const theme = (id = "one"): SavedTheme => ({
  id,
  name: "Lake",
  createdAt: 1,
  updatedAt: 1,
  look: draft.look,
  imageId: image.id,
  creation: { kind: "scene", prompt: "Dusk" },
});
beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  vi.mocked(addBackgroundLibraryImage).mockResolvedValue(image);
  vi.mocked(listBackgroundLibrary).mockResolvedValue([image]);
  vi.mocked(invoke).mockResolvedValue("<b>source</b>");
  vi.mocked(loadProjectChatBackgroundSettings).mockReturnValue(null);
  vi.mocked(saveChatBackgroundFrom).mockResolvedValue("/owned/copied.html");
  vi.mocked(validateChatBackgroundMedia).mockResolvedValue();
});

it("saves a named durable reference with source metadata instead of a machine path", async () => {
  const saved = await saveDesign(draft);
  expect(saved).toMatchObject({
    name: "Lake",
    imageId: image.id,
    creation: { kind: "scene", prompt: "Dusk" },
  });
  expect(JSON.stringify(loadSavedThemes())).not.toContain("/owned");
  expect((await openSavedDesign(saved)).source).toBe("<b>source</b>");
});

it("holds conflicting edits but preserves an independent sibling creation", async () => {
  const original = theme();
  saveSavedThemes([original]);
  vi.mocked(addBackgroundLibraryImage).mockImplementationOnce(async () => {
    saveSavedThemes([{ ...original, name: "Sibling edit" }]);
    return image;
  });
  await expect(saveDesign({ ...draft, saved: original }, true)).rejects.toThrow("changed");
  expect(loadSavedThemes()[0].name).toBe("Sibling edit");
  saveSavedThemes([original]);
  vi.mocked(addBackgroundLibraryImage).mockImplementationOnce(async () => {
    saveSavedThemes([original, theme("other")]);
    return image;
  });
  await saveDesign({ ...draft, name: "Revision", saved: original }, true);
  expect(loadSavedThemes().map((item) => item.id)).toEqual(["one", "other"]);
});

it("does not apply project preferences when decoding fails or a sibling changes selection", async () => {
  vi.mocked(validateChatBackgroundMedia).mockRejectedValueOnce(new Error("codec"));
  await expect(applyDesign({} as AppearanceSettings, draft, "/project")).rejects.toThrow("codec");
  expect(saveProjectChatBackgroundSettings).not.toHaveBeenCalled();
  vi.mocked(loadProjectChatBackgroundSettings).mockReturnValueOnce(null).mockReturnValue({
    path: "/new.png",
    scope: "all",
    effect: "none",
    emptyOpacity: 0.3,
    sessionOpacity: 0.2,
  });
  await expect(applyDesign({} as AppearanceSettings, draft, "/project")).rejects.toThrow("changed");
  expect(saveProjectChatBackgroundSettings).not.toHaveBeenCalled();
});

it("keeps current state when imported metadata or saved media is missing", async () => {
  vi.mocked(open).mockResolvedValue("/design.json");
  vi.mocked(invoke).mockResolvedValueOnce({ design: { kind: "bad" }, assetPath: null });
  await expect(importDesign()).rejects.toThrow("Invalid");
  expect(loadSavedThemes()).toEqual([]);
  vi.mocked(listBackgroundLibrary).mockResolvedValue([]);
  await expect(openSavedDesign(theme())).rejects.toThrow("missing");
  await expect(exportDesign(theme())).rejects.toThrow("missing");
  expect(save).not.toHaveBeenCalled();
});

it("imports a reusable artifact into the shared named library without applying it", async () => {
  vi.mocked(open).mockResolvedValue("/design.json");
  vi.mocked(invoke).mockResolvedValueOnce({
    design: {
      name: "Portable lake",
      kind: "scene",
      prompt: "Dusk",
      look: { ...draft.look, hue: 200 },
    },
    assetPath: "/owned/imported.html",
  });
  const imported = await importDesign();
  expect(imported?.name).toBe("Portable lake");
  expect(imported?.look).not.toHaveProperty("hue");
  expect(saveProjectChatBackgroundSettings).not.toHaveBeenCalled();
});

it("does not export local legacy naming aliases as portable dependencies", async () => {
  vi.mocked(save).mockResolvedValue("/portable.json");
  await exportDesign({ ...theme(), backgroundPaths: ["C:/legacy/private.html"] });
  const args = vi
    .mocked(invoke)
    .mock.calls.find(([command]) => command === "export_appearance_design")?.[1] as {
    design: unknown;
  };
  expect(JSON.stringify(args.design)).not.toContain("legacy");
});

it("retains the saved record when durable saving fails", async () => {
  const original = theme();
  saveSavedThemes([original]);
  vi.mocked(saveSavedThemes).mockReturnValueOnce(false);
  await expect(
    saveDesign({ ...draft, name: "Failed replacement", saved: original }, true),
  ).rejects.toThrow("Could not save");
  expect(loadSavedThemes()[0]).toEqual(original);
});

it("holds a global apply when a sibling changes selection during the library copy", async () => {
  saveChatBackgroundPath("/previous.html");
  vi.mocked(addBackgroundLibraryImage).mockImplementationOnce(async () => {
    saveChatBackgroundPath("/sibling.html");
    return image;
  });
  await expect(applyDesign({} as AppearanceSettings, draft)).rejects.toThrow("changed");
  expect(localStorage.getItem("bycoda.chatBackgroundPath")).toBe("/sibling.html");
});

it("rejects unreadable imports and opens before modifying the saved library", async () => {
  vi.mocked(open).mockResolvedValue("/design.json");
  vi.mocked(invoke).mockResolvedValueOnce({
    design: { name: "Bad codec", kind: "image", prompt: "", look: {} },
    assetPath: "/bad.mp4",
  });
  vi.mocked(validateChatBackgroundMedia).mockRejectedValueOnce(new Error("codec"));
  await expect(importDesign()).rejects.toThrow("codec");
  expect(addBackgroundLibraryImage).not.toHaveBeenCalled();
  expect(loadSavedThemes()).toEqual([]);
});

it("removes an applied background from the app and reports a failed clear", async () => {
  saveChatBackgroundPath("/owned/asset.html");
  const onClearChatBackground = vi.fn(async () => undefined);
  // The setter keeps the old background when it fails, and it does not throw.
  await expect(removeAppliedDesign({ onClearChatBackground }, draft)).rejects.toThrow(
    "previous appearance remains active",
  );
  onClearChatBackground.mockImplementation(async () => {
    saveChatBackgroundPath(null);
  });
  await removeAppliedDesign({ onClearChatBackground }, draft);
  expect(loadChatBackgroundPath()).toBeNull();
  expect(deleteBackgroundLibraryImage).not.toHaveBeenCalled();
});

it("returns a project to the app background, or keeps its own when that fails", async () => {
  const previous = {
    path: "/project.png",
    scope: "all" as const,
    effect: "none" as const,
    emptyOpacity: 0.3,
    sessionOpacity: 0.2,
  };
  vi.mocked(loadProjectChatBackgroundSettings).mockReturnValue(previous);
  const onClearChatBackground = vi.fn(async () => undefined);
  await removeAppliedDesign({ onClearChatBackground }, draft, "/project");
  expect(clearProjectChatBackgroundSetting).toHaveBeenCalledOnce();
  expect(saveProjectChatBackgroundSettings).not.toHaveBeenCalled();
  vi.mocked(clearProjectChatBackground).mockRejectedValueOnce(new Error("locked"));
  await expect(removeAppliedDesign({ onClearChatBackground }, draft, "/project")).rejects.toThrow(
    "locked",
  );
  expect(vi.mocked(saveProjectChatBackgroundSettings).mock.calls[0][1]).toEqual(previous);
  expect(onClearChatBackground).not.toHaveBeenCalled();
});

it("takes a preset's live scene off and offers nothing for plain switches", async () => {
  const preset: DesignDraft = {
    kind: "motion",
    name: "Waves",
    prompt: "",
    look: { live: { scene: "silk", intensity: 0.3, color: "accent" } },
  };
  expect(canRemoveApplied(preset)).toBe(true);
  expect(canRemoveApplied({ ...preset, look: {} })).toBe(false);
  saveLiveBackground("silk");
  await removeAppliedDesign({ onClearChatBackground: vi.fn() }, preset);
  expect(loadLiveBackground()).toBe("none");
});

it("records the draft's real origin in the library", async () => {
  await saveDesign({ ...draft, origin: "generated" });
  expect(addBackgroundLibraryImage).toHaveBeenLastCalledWith(draft.path, {
    source: "generated",
    prompt: "Dusk",
  });
  await saveDesign(draft);
  expect(addBackgroundLibraryImage).toHaveBeenLastCalledWith(draft.path, {
    source: "added",
    prompt: "Dusk",
  });
});

it("removes the library copy an unsaved apply created, but keeps known and saved entries", async () => {
  vi.mocked(listBackgroundLibrary).mockResolvedValue([]);
  await applyDesign({} as AppearanceSettings, draft);
  expect(deleteBackgroundLibraryImage).toHaveBeenCalledWith(image.id);
  vi.mocked(deleteBackgroundLibraryImage).mockClear();
  vi.mocked(addBackgroundLibraryImage).mockClear();
  vi.mocked(listBackgroundLibrary).mockResolvedValue([{ ...image, path: draft.path! }]);
  await applyDesign({} as AppearanceSettings, draft);
  expect(addBackgroundLibraryImage).not.toHaveBeenCalled();
  expect(deleteBackgroundLibraryImage).not.toHaveBeenCalled();
  vi.mocked(listBackgroundLibrary).mockResolvedValue([]);
  saveSavedThemes([theme()]);
  await applyDesign({} as AppearanceSettings, draft);
  expect(deleteBackgroundLibraryImage).not.toHaveBeenCalled();
});
