// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { showErrorDetails } from "./errorDetails.test-support";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BinaryFileView, UnsupportedFile } from "./BinaryFileView";

const actions = vi.hoisted(() => ({
  open: vi.fn(async (_path: string) => {}),
  reveal: vi.fn(async () => {}),
  copyText: vi.fn(async () => {}),
  copyFileToClipboard: vi.fn(async () => {}),
  readBinaryFile: vi.fn(
    async () => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  ),
}));

vi.mock("../../../platform/tauri/fs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/tauri/fs")>()),
  copyFileToClipboard: actions.copyFileToClipboard,
  openPathWithDefaultApp: actions.open,
  readBinaryFile: actions.readBinaryFile,
  revealPath: actions.reveal,
}));
vi.mock("../../../platform/tauri/clipboard", () => ({ copyText: actions.copyText }));

vi.mock("../model/fileWatch", () => ({
  watchFile: () => () => {},
}));

vi.mock("../../../platform/tauri/platform", () => ({
  IS_MAC: true,
  IS_WIN: false,
}));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:image-preview");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  vi.clearAllMocks();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function renderViewer() {
  await act(async () => {
    root.render(
      createElement(BinaryFileView, {
        path: "/repo/art/original image.png",
        cwd: "/repo",
      }),
    );
    await Promise.resolve();
  });
}

it.each(["archive.7z", "slides.pptx", "scan.tiff", "signed.eyp"])(
  "offers the authorized local copy action for %s without reading binary data on mount",
  async (name) => {
    const path = "remote://host/work/" + name;
    await act(async () => root.render(createElement(UnsupportedFile, { path })));
    expect(actions.readBinaryFile).not.toHaveBeenCalled();
    expect(actions.open).not.toHaveBeenCalled();
    const open = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Open local copy",
    );
    expect(open).toBeTruthy();
    await act(async () => open!.click());
    expect(actions.open).toHaveBeenCalledWith(path);
  },
);

describe("BinaryFileView image copy", () => {
  it("shows pending and recoverable failure instead of silently losing image-copy errors", async () => {
    let reject!: (error: Error) => void;
    actions.copyFileToClipboard.mockImplementationOnce(
      () =>
        new Promise<void>((_resolve, fail) => {
          reject = fail;
        }),
    );
    await renderViewer();
    const copy = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Copy original file"]',
    )!;
    copy.focus();
    act(() => {
      copy.click();
      copy.click();
    });
    expect(actions.copyFileToClipboard).toHaveBeenCalledOnce();
    expect(copy.getAttribute("aria-busy")).toBe("true");
    expect(document.activeElement).toBe(copy);
    await act(async () => reject(new Error("Clipboard unavailable")));
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "Couldn’t copy the file",
    );
    await showErrorDetails(container);
    expect(document.body.textContent).toContain("Clipboard unavailable");
    await act(async () => copy.click());
    expect(actions.copyFileToClipboard).toHaveBeenCalledTimes(2);
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it("keeps unsupported-file actions visible with local pending and error recovery", async () => {
    actions.readBinaryFile.mockResolvedValueOnce(new Uint8Array([1, 2, 3]));
    let reject!: (error: Error) => void;
    actions.reveal.mockImplementationOnce(
      () =>
        new Promise<void>((_resolve, fail) => {
          reject = fail;
        }),
    );
    await renderViewer();
    const reveal = [...container.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "Reveal",
    )!;
    act(() => {
      reveal.click();
      reveal.click();
    });
    expect(actions.reveal).toHaveBeenCalledOnce();
    expect(reveal.getAttribute("aria-busy")).toBe("true");
    await act(async () => reject(new Error("File manager unavailable")));
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "Couldn’t open the file location",
    );
    await showErrorDetails(container);
    expect(document.body.textContent).toContain("File manager unavailable");
    await act(async () => reveal.click());
    expect(actions.reveal).toHaveBeenCalledTimes(2);
  });
  it("replaces the webview image menu with an original-file copy action", async () => {
    await renderViewer();
    const image = container.querySelector("img")!;
    const event = new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      clientX: 80,
      clientY: 60,
    });

    act(() => image.dispatchEvent(event));

    expect(event.defaultPrevented).toBe(true);
    const menu = document.querySelector<HTMLElement>('[role="menu"][aria-label="Image actions"]')!;
    const copy = Array.from(menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).find(
      (button) => button.textContent === "Copy original file",
    )!;

    await act(async () => copy.click());

    expect(actions.copyFileToClipboard).toHaveBeenCalledWith("/repo/art/original image.png");
  });

  it("copies the original file from the viewer footer", async () => {
    await renderViewer();

    await act(async () =>
      container.querySelector<HTMLButtonElement>('[aria-label="Copy original file"]')!.click(),
    );

    expect(actions.copyFileToClipboard).toHaveBeenCalledWith("/repo/art/original image.png");
    expect(container.querySelector('[aria-label="Copied"]')).not.toBeNull();
  });
});
