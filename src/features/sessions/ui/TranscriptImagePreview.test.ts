// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { saveRemoteMediaMode } from "../../settings/model/remoteMediaMode";
import { messageMediaList, useTranscriptImageOpen } from "./TranscriptImagePreview";

const mocks = vi.hoisted(() => ({
  prepare: vi.fn(),
  resolve: vi.fn(),
  open: vi.fn(),
  read: vi.fn(),
  request: vi.fn(),
  imageStream: vi.fn(),
  release: vi.fn(),
}));
vi.mock("../../connections/public/connections", () => ({
  remoteMachineFor: async () => ({ id: "paired-machine" }),
  remoteSessionFor: (id: string) => (id === "tab" ? "host-session" : undefined),
  remoteRequest: mocks.request,
}));
vi.mock("@tauri-apps/api/core", () => ({ convertFileSrc: (path: string) => `asset:${path}` }));
vi.mock("../../../platform/tauri/fs", () => ({
  basename: (path: string) => path.split(/[\\/]/).at(-1) ?? path,
  readBinaryFile: mocks.read,
  prepareLocalFile: mocks.prepare,
  preparedFileSize: vi.fn(async () => 1024),
  // No finished copy of this version yet, so the saved mode decides how it plays.
  remoteMediaInfo: vi.fn(async () => ({ size: 1024 })),
  remoteMediaStreamUrl: vi.fn(),
  remoteTranscriptImageStreamUrl: mocks.imageStream,
  releaseRemoteMediaLease: mocks.release,
  openPathWithDefaultApp: vi.fn(),
  revealPath: vi.fn(),
}));
vi.mock("../../files/model/fileIndex", () => ({ resolveFileOpenRequest: mocks.resolve }));
vi.mock("../../../platform/tauri/clipboard", () => ({ copyText: vi.fn() }));

let container: HTMLDivElement;
let root: Root;
let actions: ReturnType<typeof useTranscriptImageOpen>;
function Harness({ cwd = "/repo", sessionId }: { cwd?: string; sessionId?: string }) {
  actions = useTranscriptImageOpen(cwd, mocks.open, sessionId);
  return actions.preview;
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  vi.clearAllMocks();
  mocks.resolve.mockImplementation(async (_cwd: string, path: string) => path);
  mocks.prepare.mockImplementation(async (path: string) => path);
  mocks.read.mockResolvedValue(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  mocks.imageStream.mockRejectedValue(
    new Error("The connected Host does not support transcript image URLs"),
  );
  mocks.release.mockResolvedValue(undefined);
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:test-image");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("opens a video in a dialog with the existing player, and pauses on close", async () => {
  await act(async () => root.render(createElement(Harness)));
  await act(async () => {
    actions.open?.("/repo/demo.mp4");
    await vi.dynamicImportSettled();
  });
  await act(async () => {
    await vi.dynamicImportSettled();
  });
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(dialog).not.toBeNull();
  const video = dialog.querySelector("video")!;
  expect(video.getAttribute("src")).toBe("asset:/repo/demo.mp4");
  expect(video.hasAttribute("controls")).toBe(true);
  expect(video.hasAttribute("autoplay")).toBe(false);
  expect(mocks.open).not.toHaveBeenCalled();
  const close = dialog.querySelector<HTMLButtonElement>(
    'button[aria-label="Close image preview"]',
  )!;
  await act(async () => close.click());
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(HTMLMediaElement.prototype.pause).toHaveBeenCalled();
  expect(mocks.prepare.mock.calls[0][1].signal.aborted).toBe(true);
});

it.each(["ctrlKey", "metaKey"])(
  "forwards a %s video click without a dialog or media read",
  async (modifier) => {
    await act(async () => root.render(createElement(Harness)));
    act(() => {
      actions.noteClick({ ctrlKey: modifier === "ctrlKey", metaKey: modifier === "metaKey" });
      actions.open?.("/repo/demo.mp4", { line: 4 }, { pin: true });
    });
    expect(mocks.open).toHaveBeenCalledWith("/repo/demo.mp4", { line: 4 }, { pin: true });
    expect(mocks.prepare).not.toHaveBeenCalled();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  },
);

it("retains the image lightbox and lets other documents reach the caller", async () => {
  await act(async () => root.render(createElement(Harness)));
  act(() => actions.open?.("/repo/report.pdf"));
  expect(mocks.open).toHaveBeenCalledWith("/repo/report.pdf");
  await act(async () => actions.open?.("/repo/photo.png"));
  expect(document.querySelector('[data-modal-layer="media"]')).not.toBeNull();
  expect(document.querySelector('img[src="blob:test-image"]')).not.toBeNull();
  expect(mocks.prepare).not.toHaveBeenCalled();
});

it("opens a scoped stream before reading file bytes and releases it when the preview closes", async () => {
  const file = "remote://machine/C:/captures/shot.jpg";
  const url = "http://127.0.0.1:44000/opaque/shot.jpg";
  mocks.imageStream.mockResolvedValueOnce({ url, lease: "image-lease" });
  await act(async () =>
    root.render(createElement(Harness, { cwd: "remote://machine/C:/repo", sessionId: "tab" })),
  );
  await act(async () => actions.open?.(file));
  expect(document.querySelector(`img[src="${url}"]`)).not.toBeNull();
  expect(mocks.imageStream).toHaveBeenCalledWith(file, "host-session");
  expect(mocks.read).not.toHaveBeenCalled();
  expect(mocks.request).not.toHaveBeenCalled();
  await act(async () =>
    document.querySelector<HTMLButtonElement>('button[aria-label="Close image preview"]')?.click(),
  );
  expect(mocks.release).toHaveBeenCalledWith("image-lease");
});

it("opens a Windows image named in the remote conversation after the project read refuses it", async () => {
  const file = "remote://machine/C:/Windows/Web/Wallpaper/img14.jpg";
  mocks.read.mockRejectedValueOnce(
    new Error("Host rejected request: Path is outside this machine’s projects"),
  );
  mocks.request
    .mockResolvedValueOnce({ data: "/9j/", offset: 3, size: 4 })
    .mockResolvedValueOnce({ data: "4A==", offset: 4, size: 4 });
  await act(async () =>
    root.render(createElement(Harness, { cwd: "remote://machine/C:/repo", sessionId: "tab" })),
  );
  await act(async () => actions.open?.(file));
  expect(mocks.request).toHaveBeenCalledWith(
    "paired-machine",
    "attachments.read",
    { sessionId: "host-session", path: "C:/Windows/Web/Wallpaper/img14.jpg", offset: 0 },
    false,
    false,
    "machine",
  );
  expect(mocks.request.mock.calls.map((call) => call[2].offset)).toEqual([0, 3]);
  expect(document.querySelector('img[src="blob:test-image"]')).not.toBeNull();
});

it("shows the Host refusal when the remote conversation does not name the image", async () => {
  mocks.read.mockRejectedValueOnce(
    new Error("Host rejected request: Path is outside this machine’s projects"),
  );
  mocks.request.mockRejectedValueOnce(new Error("This file is not named in the conversation."));
  await act(async () =>
    root.render(createElement(Harness, { cwd: "remote://machine/C:/repo", sessionId: "tab" })),
  );
  await act(async () => actions.open?.("remote://machine/C:/Windows/Web/Wallpaper/other.jpg"));
  expect(document.querySelector('[role="alert"]')?.textContent).toContain(
    "This file is not named in the conversation.",
  );
  expect(URL.createObjectURL).not.toHaveBeenCalled();
});

it("does not use this conversation to authorize an image on another Host", async () => {
  const error = "Host rejected request: Path is outside this machine’s projects";
  mocks.read.mockRejectedValueOnce(new Error(error));
  await act(async () =>
    root.render(createElement(Harness, { cwd: "remote://machine/C:/repo", sessionId: "tab" })),
  );
  await act(async () =>
    actions.open?.("remote://other-machine/C:/Windows/Web/Wallpaper/img14.jpg"),
  );
  expect(document.querySelector('[role="alert"]')?.textContent).toContain(error);
  expect(mocks.request).not.toHaveBeenCalled();
});

it("resolves a remote video through the owning workspace before preparing it", async () => {
  // "Download, then play" copies the file first; streaming is covered by the MediaView tests.
  saveRemoteMediaMode("download");
  onTestFinished(() => void saveRemoteMediaMode("stream"));
  mocks.resolve.mockResolvedValue("remote://machine/repo/demo.mp4");
  mocks.prepare.mockResolvedValue("C:/cache/demo.mp4");
  await act(async () => root.render(createElement(Harness, { cwd: "remote://machine/repo" })));
  await act(async () => {
    actions.open?.("demo.mp4");
    await vi.dynamicImportSettled();
  });
  expect(mocks.resolve).toHaveBeenCalledWith("remote://machine/repo", "demo.mp4");
  expect(mocks.prepare).toHaveBeenCalledWith("remote://machine/repo/demo.mp4", expect.any(Object));
  expect(document.querySelector("video")?.getAttribute("src")).toBe("asset:C:/cache/demo.mp4");
});

it("keeps a failed video path resolution retryable inside the dialog", async () => {
  mocks.resolve.mockRejectedValueOnce(new Error("Host unavailable"));
  await act(async () => root.render(createElement(Harness)));
  await act(async () => actions.open?.("/repo/demo.mp4"));
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("Host unavailable");
  expect(mocks.prepare).not.toHaveBeenCalled();
  const retry = [...document.querySelectorAll("button")].find(
    (button) => button.textContent === "Retry",
  )!;
  await act(async () => retry.click());
  expect(document.querySelector("video")?.getAttribute("src")).toBe("asset:/repo/demo.mp4");
});

it("does not prepare a video after its pending dialog has closed", async () => {
  let finish!: (path: string) => void;
  mocks.resolve.mockReturnValue(
    new Promise<string>((resolve) => {
      finish = resolve;
    }),
  );
  await act(async () => root.render(createElement(Harness)));
  await act(async () => actions.open?.("/repo/demo.mp4"));
  await act(async () =>
    document
      .querySelector<HTMLButtonElement>('[role="dialog"] button[aria-label="Close image preview"]')!
      .click(),
  );
  await act(async () => finish("/repo/demo.mp4"));
  expect(mocks.prepare).not.toHaveBeenCalled();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

function message(id: string, paths: string[]) {
  const element = document.createElement("div");
  element.setAttribute("data-selectable-agent-response", id);
  for (const path of paths) {
    const media = document.createElement("span");
    media.setAttribute("data-local-media", path);
    element.append(media);
  }
  container.append(element);
  return element;
}

it("lists only the clicked message's media, in order, with the opened path in place", () => {
  message("other", ["other.png"]);
  const own = message("own", ["a.png", "clip.mp4", "notes.md", "a.png", "voice.wav"]);
  const clicked = own.querySelectorAll("[data-local-media]")[1]!;
  expect(messageMediaList(clicked, "/repo/clip.mp4")).toEqual({
    items: ["a.png", "/repo/clip.mp4", "voice.wav"],
    index: 1,
  });
  expect(messageMediaList(clicked, "/repo/elsewhere.png")).toEqual({
    items: ["/repo/elsewhere.png"],
    index: 0,
  });
  expect(messageMediaList(null, "/repo/a.png")).toEqual({ items: ["/repo/a.png"], index: 0 });
});

it("steps through one message's images, video and audio with the arrow keys, wrapping", async () => {
  const own = message("own", ["/repo/a.png", "/repo/clip.mp4", "/repo/voice.wav"]);
  await act(async () => root.render(createElement(Harness)));
  await act(async () => {
    actions.noteClick({ ctrlKey: false, metaKey: false, target: own.firstElementChild });
    actions.open?.("/repo/a.png");
  });
  const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')!;
  expect(dialog().textContent).toContain("1 of 3");
  expect(document.querySelector('img[src="blob:test-image"]')).not.toBeNull();
  const press = async (key: string) =>
    act(async () => {
      dialog().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
      await vi.dynamicImportSettled();
    });
  await press("ArrowRight");
  await act(async () => {
    await vi.dynamicImportSettled();
  });
  expect(dialog().textContent).toContain("2 of 3");
  expect(dialog().querySelector("video")?.getAttribute("src")).toBe("asset:/repo/clip.mp4");
  await press("ArrowRight");
  expect(dialog().textContent).toContain("3 of 3");
  await press("ArrowRight");
  expect(dialog().textContent).toContain("1 of 3");
  await press("ArrowLeft");
  expect(dialog().textContent).toContain("3 of 3");
  expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
  expect(mocks.open).not.toHaveBeenCalled();
});
