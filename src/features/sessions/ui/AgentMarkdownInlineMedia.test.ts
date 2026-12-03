// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { AgentMarkdown } from "./AgentMarkdown";

const mediaFolder = "C:/Users/owner/Pictures/Chat captures";
const mediaFiles = new Set(["Ekran görüntüsü.png", "Demo clip.mp4", "Voice note.mp3"]);

vi.mock("@tauri-apps/api/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tauri-apps/api/core")>()),
  convertFileSrc: (path: string) => `asset:${path}`,
}));
vi.mock("../../../platform/tauri/fs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/tauri/fs")>()),
  prepareLocalFile: async (path: string) => {
    if (mediaFiles.has(path.split("/").at(-1) ?? "") && !path.startsWith(`${mediaFolder}/`)) {
      throw new Error("Not a file");
    }
    return path;
  },
  statFiles: async (paths: string[]) =>
    paths.map((path) => ({
      path,
      mtimeMs: path.startsWith("/repo/") || path.startsWith(`${mediaFolder}/`) ? 1 : null,
      isDir: path === mediaFolder,
    })),
}));

it.each([
  ["Snapshot: `temp/showcase/square.png`", "img", "asset:/repo/temp/showcase/square.png"],
  ["Film: `temp/film/bycoda.mp4`", "video", "asset:/repo/temp/film/bycoda.mp4"],
  ["Music: `/repo/out/theme.mp3`", "audio", "asset:/repo/out/theme.mp3"],
] as const)("plays a media path written as code: %s", async (text, tag, src) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("IntersectionObserver", undefined);
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(createElement(AgentMarkdown, { text, cwd: "/repo", localMedia: true })),
    );
    await act(async () => {});
    expect(container.querySelector(tag)?.getAttribute("src")).toBe(src);
    // The path stays below the player for opening and its context actions.
    expect(container.querySelector("code")?.textContent).toContain(text.split("`")[1]);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

it("previews image, video and audio from a folder named once in the reply", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("IntersectionObserver", undefined);
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const text = [
    "Files in `C:\\Users\\owner\\Pictures\\Chat captures`",
    "",
    "1. `Ekran görüntüsü.png`: screenshot",
    "2. [Video](Demo%20clip.mp4)",
    '3. <audio src="Voice note.mp3" controls></audio>',
  ].join("\n");
  try {
    await act(async () =>
      root.render(createElement(AgentMarkdown, { text, cwd: "G:/Projects/app", localMedia: true })),
    );
    expect(container.querySelector("img")?.getAttribute("src")).toBe(
      `asset:${mediaFolder}/Ekran görüntüsü.png`,
    );
    const firstItem = container.querySelector("li")!;
    const shelf = firstItem.querySelector("[data-inline-media-shelf]")!;
    expect(shelf.querySelector("img")?.getAttribute("src")).toBe(
      `asset:${mediaFolder}/Ekran görüntüsü.png`,
    );
    // Loading the image keeps the inline code label in the sentence and renders the preview in the shelf below.
    const img = shelf.querySelector("img")!;
    Object.defineProperties(img, { naturalWidth: { value: 640 }, naturalHeight: { value: 480 } });
    await act(async () => img.dispatchEvent(new Event("load")));
    expect(firstItem.querySelector("code")?.textContent).toBe("Ekran görüntüsü.png");
    expect(firstItem.textContent).toContain("Ekran görüntüsü.png: screenshot");
    expect(container.querySelector("video")?.getAttribute("src")).toBe(
      `asset:${mediaFolder}/Demo clip.mp4`,
    );
    expect(container.querySelector("audio")?.getAttribute("src")).toBe(
      `asset:${mediaFolder}/Voice note.mp3`,
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

it.each([
  ["![square](temp/showcase/square.png)", "asset:/repo/temp/showcase/square.png"],
  ["![fractal](G:/repo/out/fractal.jpg)", "asset:G:/repo/out/fractal.jpg"],
  ["![shot](/repo/out/shot.webp)", "asset:/repo/out/shot.webp"],
] as const)("shows a local Markdown image: %s", async (text, src) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("IntersectionObserver", undefined);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(createElement(AgentMarkdown, { text, cwd: "/repo", localMedia: true })),
    );
    await act(async () => {});
    expect(container.querySelector("img")?.getAttribute("src")).toBe(src);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

it.each([
  ["![dot](data:image/png;base64,iVBORw0KGgo=)", "img", "data:image/png;base64,iVBORw0KGgo="],
  ['<video src="temp/clip.mp4" controls></video>', "video", "asset:/repo/temp/clip.mp4"],
  ['<audio src="temp/tone.mp3" controls></audio>', "audio", "asset:/repo/temp/tone.mp3"],
] as const)("shows media written as %s", async (text, tag, src) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("IntersectionObserver", undefined);
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(createElement(AgentMarkdown, { text, cwd: "/repo", localMedia: true })),
    );
    await act(async () => {});
    expect(container.querySelector(tag)?.getAttribute("src")).toBe(src);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

it("keeps an image it cannot show inline as a link to it", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        createElement(AgentMarkdown, {
          text: "![logo](temp/logo.svg)",
          cwd: "/repo",
          localMedia: true,
        }),
      ),
    );
    expect(container.querySelector("img")).toBeNull();
    expect(container.textContent).toContain("logo");
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("keeps a media path as code when local media is off", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(createElement(AgentMarkdown, { text: "`temp/a.mp4`", cwd: "/repo" })),
    );
    expect(container.querySelector("video")).toBeNull();
    expect(container.querySelector("code")?.textContent).toContain("temp/a.mp4");
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
