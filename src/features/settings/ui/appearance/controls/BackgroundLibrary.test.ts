// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { afterEach, expect, it, vi } from "vitest";
import type { SavedTheme } from "../../../model/savedThemes";
import { prepareBackgroundName } from "../../../runtime/nameBackground";
import type { AppearanceSettings } from "../../useAppearanceSettings";
import { BackgroundLibrary } from "./BackgroundLibrary";
import { generatorSession } from "./themeGeneratorSession";

const fixture = vi.hoisted(() => ({
  id: "image",
  path: "/fixture.png",
  source: "added" as const,
  createdMs: 1,
  bytes: 1,
  prompt: null,
}));
const state = vi.hoisted(() => ({
  library: {
    images: [fixture],
    currentId: null,
    loaded: true,
    loading: false,
    error: null as string | null,
    retry: vi.fn(),
  },
  save: vi.fn(() => true),
  confirm: vi.fn(),
  savedThemes: [] as SavedTheme[],
  themes: [] as { imageId: string; name: string }[],
}));
vi.mock("@tauri-apps/api/core", async (original) => ({
  ...(await original<typeof import("@tauri-apps/api/core")>()),
  invoke: vi.fn(async (command: string) =>
    command === "create_html_preview" ? "scene-token" : "<div>Scene</div>",
  ),
  convertFileSrc: (path: string) => `preview://${path}`,
}));
vi.mock("../../../model/backgroundLibrary", () => ({
  useBackgroundLibrary: () => state.library,
  libraryImageSrc: ({ path }: { path: string }) => path,
  deleteBackgroundLibraryImage: vi.fn(),
  ensureCurrentLibraryImage: vi.fn(),
}));
vi.mock("../../../model/savedThemes", async (original) => ({
  ...(await original<typeof import("../../../model/savedThemes")>()),
  useSavedThemes: () => state.savedThemes,
  themesUsingImage: (themes: { imageId: string }[], id: string) =>
    themes.filter((theme) => theme.imageId === id),
  loadSavedThemes: () => state.themes,
  dropImageReference: vi.fn((themes) => themes),
  saveSavedThemes: state.save,
}));
vi.mock("../../../../../shared/ui/ConfirmDialog", () => ({
  useConfirm: () => ({ confirm: state.confirm, dialog: null }),
}));
vi.mock("../../../model/appearanceSnapshot", async (original) => ({
  ...(await original<typeof import("../../../model/appearanceSnapshot")>()),
  captureAppearanceSnapshot: vi.fn(() => ({})),
}));
vi.mock("../../../runtime/nameBackground", () => ({
  prepareBackgroundName: vi.fn(),
  saveBackgroundName: vi.fn(),
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const host = document.createElement("div");
document.body.append(host);
const root = createRoot(host);
afterEach(() => {
  act(() => root.render(null));
  state.library.error = null;
  state.library.loaded = true;
  state.library.loading = false;
  state.library.images = [fixture];
  state.themes = [];
  state.savedThemes = [];
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});
function render(busy = false, choose = vi.fn(async () => "/fixture.png")) {
  act(() =>
    root.render(
      createElement(BackgroundLibrary, {
        appearance: {
          chatBackgroundBusy: busy,
          chatBackgroundPath: null,
          onChooseChatBackground: choose,
        } as unknown as AppearanceSettings,
      }),
    ),
  );
}

const menuButton = () =>
  host.querySelector<HTMLButtonElement>('button[aria-label="More actions, Image"]')!;
const menuItem = (label: string) =>
  [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
    (item) => item.textContent?.trim() === label,
  );

it("shows read failure and retry while keeping existing images", () => {
  state.library.error = "Offline";
  render();
  expect(host.textContent).toContain("Could not load the image library");
  expect(host.querySelector('button[aria-label="Image"]')).not.toBeNull();
  act(() =>
    [...host.querySelectorAll("button")].find((button) => button.textContent === "Retry")!.click(),
  );
  expect(state.library.retry).toHaveBeenCalledOnce();
});

it("revokes old image intent when applying a library image", async () => {
  const choose = vi.fn(async () => "/fixture.png");
  generatorSession.select(1);
  render(false, choose);
  await act(async () =>
    host.querySelector<HTMLButtonElement>('button[aria-label="Image"]')!.click(),
  );
  expect(generatorSession.selected()).toBeNull();
  expect(choose).toHaveBeenCalledWith("/fixture.png", { libraryId: "image" });
});

it("disables apply and menu actions while the background is changing", () => {
  render(true);
  expect(
    host
      .querySelector<HTMLButtonElement>('button[aria-label="Image"]')!
      .getAttribute("aria-disabled"),
  ).toBe("true");
  expect(menuButton().getAttribute("aria-disabled")).toBe("true");
  act(() => menuButton().click());
  expect(menuItem("Delete")).toBeUndefined();
});

it.each([false, true])("opens the naming dialog from the card menu (named=%s)", async (named) => {
  const design = {
    id: "design",
    name: "Night lake",
    imageId: fixture.id,
    look: {},
    createdAt: 1,
    updatedAt: 1,
  };
  state.savedThemes = named ? [design] : [];
  vi.mocked(prepareBackgroundName).mockResolvedValue({
    expected: named ? design : null,
    image: fixture,
  });
  const label = named ? "Night lake, Image" : "Image";
  render();
  const card = host.querySelector("li")!;
  const apply = card.querySelector(`button[aria-label="${label}"]`)!;
  const menu = card.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')!;
  expect(apply.contains(menu)).toBe(false);
  expect(apply.textContent?.trim()).toBe(named ? design.name : "");
  expect(menuItem("Delete")).toBeUndefined();
  await act(() => menu.click());
  const name = menuItem(named ? "Rename" : "Name")!;
  expect(name).toBeDefined();
  const remove = menuItem("Delete")!;
  expect(remove.getAttribute("aria-disabled")).toBe(named ? "true" : null);
  await act(async () => name.click());
  expect(prepareBackgroundName).toHaveBeenCalledWith(fixture.path, fixture, undefined);
  expect(document.querySelector<HTMLInputElement>('[role="dialog"] input')?.value).toBe(
    named ? design.name : "",
  );
});

it("uses sandboxed still scenes and paused video frames in the cards", async () => {
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(private readonly callback: (entries: { isIntersecting: boolean }[]) => void) {}
      observe() {
        this.callback([{ isIntersecting: true }]);
      }
      disconnect() {}
    },
  );
  state.library.images = [
    { ...fixture, id: "scene", path: "/scene.html" },
    { ...fixture, id: "video", path: "/video.mp4" },
  ];
  // Happy DOM cannot navigate an iframe to the native preview scheme.
  const previewHost = document.createElement("div");
  const previewRoot = createRoot(previewHost);
  try {
    await act(async () =>
      previewRoot.render(
        createElement(BackgroundLibrary, {
          appearance: { chatBackgroundPath: null } as AppearanceSettings,
        }),
      ),
    );
    const scene = previewHost.querySelector('button[aria-label="Live scene"]')!;
    const frame = scene.querySelector("iframe")!;
    expect(scene.textContent?.trim()).toBe("");
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
    expect(frame.closest(".chat-background-media")?.hasAttribute("inert")).toBe(true);
    expect(invoke).toHaveBeenCalledWith(
      "create_html_preview",
      expect.objectContaining({ still: true }),
    );
    const video = previewHost.querySelector<HTMLVideoElement>('button[aria-label="Video"] video')!;
    expect(video.autoplay).toBe(false);
    expect(video.loop).toBe(false);
    expect(video.getAttribute("src")).toContain("/video.mp4#t=0.001");
  } finally {
    await act(() => previewRoot.unmount());
  }
});

it("updates themes added while delete confirmation is open and surfaces a failed reference save", async () => {
  let confirm!: { onConfirm: () => Promise<void> };
  state.confirm.mockImplementationOnce((options) => {
    confirm = options;
    return Promise.resolve();
  });
  render();
  await act(() => menuButton().click());
  await act(() => menuItem("Delete")!.click());
  state.themes = [{ imageId: "image", name: "Added in another window" }];
  state.save.mockReturnValueOnce(false);
  await expect(confirm.onConfirm()).rejects.toThrow("Could not save the theme.");
  expect(state.save).toHaveBeenCalledOnce();
});
