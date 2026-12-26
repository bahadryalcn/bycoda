// @vitest-environment happy-dom
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LOCAL_IMAGE_MAX_BYTES, LocalMedia } from "./LocalMedia";
import { resetMissingImagePathsForTests } from "../model/transcriptImageBytes";
import { TranscriptSessionId } from "./TranscriptSessionId";

const foreignImage = "/Users/kraba/projects/app/shot.png";
const remoteImage = `remote://mac-env${foreignImage}`;
vi.mock("../../files/public/crossMachinePath", () => ({
  isForeignOsLocalPath: (path: string) => path === foreignImage,
}));
vi.mock("../../connections/public/connections", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../connections/public/connections")>()),
  remoteSessionFor: (tabId: string) => (tabId === "session-tab" ? "host-session" : undefined),
}));

const fs = vi.hoisted(() => ({
  prepareLocalFile: vi.fn<(path: string, options?: unknown) => Promise<string>>(),
  readBinaryFile: vi.fn(),
  remoteTranscriptImageStreamUrl: vi.fn(),
  remoteMediaStreamUrl: vi.fn(),
  releaseRemoteMediaLease: vi.fn(async () => {}),
  statFiles: vi.fn<(paths: string[]) => Promise<{ path: string; mtimeMs: number | null }[]>>(),
}));

vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => false,
  convertFileSrc: (path: string) => `asset:${path}`,
}));
vi.mock("../../../platform/tauri/fs", () => ({
  basename: (path: string) => path.split(/[\\/]/).pop() ?? "",
  prepareLocalFile: fs.prepareLocalFile,
  readBinaryFile: fs.readBinaryFile,
  remoteTranscriptImageStreamUrl: fs.remoteTranscriptImageStreamUrl,
  remoteMediaStreamUrl: fs.remoteMediaStreamUrl,
  releaseRemoteMediaLease: fs.releaseRemoteMediaLease,
  statFiles: fs.statFiles,
  statFilesSettled: fs.statFiles,
}));

type Watch = { margin: string; callback: IntersectionObserverCallback; live: boolean };
const watches: Watch[] = [];

class FakeObserver {
  private readonly watch: Watch;
  constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
    this.watch = { margin: options?.rootMargin ?? "", callback, live: true };
    watches.push(this.watch);
  }
  observe() {}
  unobserve() {}
  disconnect() {
    this.watch.live = false;
  }
}

/** Delivers one intersection report to every live observer using this margin. */
function report(margin: string, isIntersecting: boolean) {
  for (const watch of watches) {
    if (watch.live && watch.margin === margin)
      watch.callback([{ isIntersecting } as IntersectionObserverEntry], {} as IntersectionObserver);
  }
}

let container: HTMLDivElement;
let root: Root;

const mount = (
  path: string,
  options?: Pick<ComponentProps<typeof LocalMedia>, "cwd" | "resolvePath">,
) =>
  act(async () => {
    root.render(
      createElement(
        TranscriptSessionId.Provider,
        { value: "session-tab" },
        createElement(LocalMedia, { path, label: "Shot", fallback: "fallback-card", ...options }),
      ),
    );
  });

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("IntersectionObserver", FakeObserver);
  watches.length = 0;
  resetMissingImagePathsForTests();
  fs.prepareLocalFile.mockReset();
  fs.readBinaryFile.mockReset();
  fs.remoteTranscriptImageStreamUrl.mockReset();
  fs.remoteMediaStreamUrl.mockReset();
  fs.releaseRemoteMediaLease.mockClear();
  fs.statFiles
    .mockReset()
    .mockImplementation(async (paths) => paths.map((path) => ({ path, mtimeMs: 1 })));
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("streams a remote video from its own project and releases the lease", async () => {
  const path = "remote://mac-env/project/demo.mp4";
  fs.remoteMediaStreamUrl.mockResolvedValue({
    url: "http://127.0.0.1:9999/demo.mp4",
    lease: "video",
  });
  await mount(path, { cwd: "remote://mac-env/project" });
  await act(async () => report("400px", true));
  expect(fs.remoteMediaStreamUrl).toHaveBeenCalledWith(path);
  expect(fs.remoteTranscriptImageStreamUrl).not.toHaveBeenCalled();
  await act(async () => root.render(null));
  expect(fs.releaseRemoteMediaLease).toHaveBeenCalledWith("video");
});

it("does not stream media from another environment", async () => {
  await mount("remote://other/project/demo.mp4", { cwd: "remote://mac-env/project" });
  await act(async () => report("400px", true));
  expect(fs.remoteMediaStreamUrl).not.toHaveBeenCalled();
});

it("loads a near image through the size-gated native grant and never reads its bytes", async () => {
  fs.prepareLocalFile.mockImplementation(async (path) => path);
  await mount("/work/shot.png");
  expect(fs.prepareLocalFile).not.toHaveBeenCalled();

  await act(async () => report("400px", true));

  expect(fs.prepareLocalFile).toHaveBeenCalledWith(
    "/work/shot.png",
    expect.objectContaining({ maxBytes: LOCAL_IMAGE_MAX_BYTES }),
  );
  expect(fs.readBinaryFile).not.toHaveBeenCalled();
  const image = container.querySelector("img")!;
  expect(image.getAttribute("src")).toBe("asset:/work/shot.png");
  expect(container.textContent).toContain("fallback-card");

  await act(async () => image.dispatchEvent(new Event("load")));
  expect(container.textContent).not.toContain("fallback-card");

  await act(async () => image.dispatchEvent(new Event("error")));
  expect(container.textContent).toContain("fallback-card");
});

it.each([
  [remoteImage, "G:/Projects/app"],
  [remoteImage, "remote://other-env/G:/Projects/app"],
  [foreignImage, "G:/Projects/app"],
])("loads image %s from a Mac while the session is in %s", async (path, cwd) => {
  fs.readBinaryFile.mockResolvedValue(
    Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a),
  );
  await mount(path, {
    cwd,
    resolvePath: path === foreignImage ? async () => remoteImage : undefined,
  });
  await act(async () => report("400px", true));

  expect(fs.readBinaryFile).toHaveBeenCalledWith(remoteImage);
  expect(fs.remoteTranscriptImageStreamUrl).not.toHaveBeenCalled();
  expect(fs.prepareLocalFile).not.toHaveBeenCalled();
  const image = container.querySelector("img");
  expect(image?.getAttribute("src")).toMatch(/^blob:/);
  await act(async () => image!.dispatchEvent(new Event("load")));
  expect(container.textContent).not.toContain("fallback-card");
});

it("shows an unresolved foreign image fallback without checking it on this host", async () => {
  fs.prepareLocalFile.mockRejectedValue(new Error("Not a file"));
  fs.statFiles.mockResolvedValue([{ path: foreignImage, mtimeMs: null }]);
  await mount(foreignImage, { cwd: "G:/Projects/app", resolvePath: async (path) => path });
  await act(async () => report("400px", true));

  expect(fs.prepareLocalFile).not.toHaveBeenCalled();
  expect(fs.statFiles).not.toHaveBeenCalled();
  expect(container.textContent).toContain("fallback-card");
  expect(container.querySelector("[data-file-reference-missing]")).toBeNull();
});

it("shows the fallback card for an image the native size gate refuses", async () => {
  fs.prepareLocalFile.mockRejectedValue(new Error("File is too large to preview (maximum 20 MB)."));
  await mount("/work/huge.png");
  await act(async () => report("400px", true));

  expect(container.querySelector("img")).toBeNull();
  expect(container.textContent).toContain("fallback-card");
  expect(container.querySelector("[data-file-reference-missing]")).toBeNull();
});

it("marks the file link when metadata reports a missing image", async () => {
  fs.prepareLocalFile.mockRejectedValue(new Error("Not a file"));
  fs.statFiles.mockResolvedValue([{ path: "/work/missing.png", mtimeMs: null }]);
  await mount("/work/missing.png");
  await act(async () => report("400px", true));

  expect(container.querySelector("[data-file-reference-missing]")?.textContent).toContain(
    "fallback-card",
  );
});

it("drops the source beyond the wide margin and reloads it when the row returns", async () => {
  fs.prepareLocalFile.mockImplementation(async (path) => path);
  await mount("/work/shot.png");
  await act(async () => report("400px", true));
  expect(container.querySelector("img")).not.toBeNull();

  await act(async () => report("2400px", false));
  expect(container.querySelector("img")).toBeNull();
  // The box stays mounted so the transcript keeps its layout.
  expect(container.querySelector("[data-local-media]")).not.toBeNull();

  await act(async () => report("400px", true));
  expect(container.querySelector("img")?.getAttribute("src")).toBe("asset:/work/shot.png");
  expect(fs.prepareLocalFile).toHaveBeenCalledTimes(2);
});

it("does not publish a late reply for a previous path into the current one", async () => {
  const pending = new Map<string, (value: string) => void>();
  fs.prepareLocalFile.mockImplementation(
    (path) => new Promise<string>((resolve) => pending.set(path, resolve)),
  );
  await mount("/work/old.png");
  await act(async () => report("400px", true));
  await mount("/work/new.png");

  await act(async () => pending.get("/work/old.png")?.("/work/old.png"));
  expect(container.querySelector("img")).toBeNull();

  await act(async () => pending.get("/work/new.png")?.("/work/new.png"));
  expect(container.querySelector("img")?.getAttribute("src")).toBe("asset:/work/new.png");
});

it("does not carry one path's failure into the next path", async () => {
  fs.prepareLocalFile.mockImplementation(async (path) => {
    if (path.endsWith("bad.png")) throw new Error("File is too large to preview (maximum 20 MB).");
    return path;
  });
  await mount("/work/bad.png");
  await act(async () => report("400px", true));
  expect(container.textContent).toContain("fallback-card");

  await mount("/work/good.png");
  await act(async () => {});
  expect(container.querySelector("img")?.getAttribute("src")).toBe("asset:/work/good.png");
});

it("remembers ENOENT remote images across remounts without re-reading them", async () => {
  const missingRemote = "remote://mac-env/Users/kraba/projects/app/gone.png";
  fs.readBinaryFile.mockRejectedValue(
    "Host rejected request: ENOENT: no such file or directory, open '/Users/kraba/projects/app/gone.png'",
  );
  await mount(missingRemote, { cwd: "G:/Projects/app" });
  await act(async () => report("400px", true));

  expect(fs.readBinaryFile).toHaveBeenCalledTimes(1);
  expect(container.querySelector("[data-file-reference-missing]")).not.toBeNull();

  // Remounting (e.g. virtualized turn scroll or tab switch) reuses the missing outcome.
  await act(async () => root.render(null));
  await mount(missingRemote, { cwd: "G:/Projects/app" });
  await act(async () => report("400px", true));

  expect(fs.readBinaryFile).toHaveBeenCalledTimes(1);
  expect(container.querySelector("[data-file-reference-missing]")).not.toBeNull();
});

it("does not fall back to read_binary_file when the remote stream already reports ENOENT", async () => {
  const missingRemote = "remote://mac-env/Users/kraba/projects/app/gone-stream.png";
  fs.remoteTranscriptImageStreamUrl.mockRejectedValue(
    "Host rejected request: This file no longer exists on this computer.",
  );
  await mount(missingRemote, { cwd: "remote://mac-env/Users/kraba/projects/app" });
  await act(async () => report("400px", true));

  expect(fs.remoteTranscriptImageStreamUrl).toHaveBeenCalledTimes(1);
  expect(fs.readBinaryFile).not.toHaveBeenCalled();
  expect(container.querySelector("[data-file-reference-missing]")).not.toBeNull();
});

it("still retries a remote image on remount after a transient read error", async () => {
  const flakyRemote = "remote://mac-env/Users/kraba/projects/app/flaky.png";
  fs.readBinaryFile
    .mockRejectedValueOnce("The host request did not complete [RPC_TIMEOUT] (workspace.run).")
    .mockResolvedValueOnce(Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a));
  await mount(flakyRemote, { cwd: "G:/Projects/app" });
  await act(async () => report("400px", true));
  expect(fs.readBinaryFile).toHaveBeenCalledTimes(1);

  await act(async () => root.render(null));
  await mount(flakyRemote, { cwd: "G:/Projects/app" });
  await act(async () => report("400px", true));
  expect(fs.readBinaryFile).toHaveBeenCalledTimes(2);
  expect(container.querySelector("img")?.getAttribute("src")).toMatch(/^blob:/);
});
