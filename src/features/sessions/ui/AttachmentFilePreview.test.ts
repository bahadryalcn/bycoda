// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Attachment } from "../model/session";
import { MAX_DOCUMENT_BYTES } from "../../files/model/documentViewer";
import { AttachmentChip } from "./AttachmentChip";
import { AttachmentTokenText } from "./AttachmentTokenText";

async function rawDetails(scope: ParentNode = document): Promise<string> {
  const trigger = scope.querySelector<HTMLButtonElement>('button[aria-label^="Details"]');
  if (!trigger) return "";
  await act(async () => trigger.click());
  return (
    document.querySelector<HTMLElement>('[role="dialog"][aria-label^="Details"]')?.textContent ?? ""
  );
}

const mocks = vi.hoisted(() => ({
  read: vi.fn(),
  prepare: vi.fn(),
  open: vi.fn(),
  saveCopy: vi.fn(),
}));
vi.mock("../../../integrations/harness", () => ({
  canRunHarnessTextPrompt: () => false,
  runHarnessTextPrompt: vi.fn(),
}));
vi.mock("../../../platform/tauri/fs", () => ({
  basename: (path: string) => path.split(/[/\\]/).at(-1) ?? path,
  readBinaryFile: mocks.read,
  prepareLocalFile: mocks.prepare,
  openPathWithDefaultApp: mocks.open,
  saveFileCopy: mocks.saveCopy,
  saveGeneratedImage: vi.fn(),
  deleteGeneratedImages: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: (path: string) => `asset:${path}`,
  isTauri: () => false,
}));
vi.mock("../../files/model/fileWatch", () => ({ watchFile: () => () => {} }));
// Exercise the real routing, modal and asynchronous readers; stub only heavyweight parsers.
vi.mock("../../files/ui/PdfViewer", () => ({
  default: ({ bytes }: { bytes: Uint8Array }) =>
    createElement("div", { "data-viewer": "pdf" }, new TextDecoder().decode(bytes)),
}));
vi.mock("../../files/ui/SheetViewer", () => ({
  default: ({ bytes, format }: { bytes: Uint8Array; format?: string }) =>
    createElement("div", { "data-viewer": format ?? "excel" }, new TextDecoder().decode(bytes)),
}));

let container: HTMLDivElement;
let root: Root;

const file = (overrides: Partial<Attachment> = {}): Attachment => ({
  id: "file-1",
  kind: "file",
  name: "report.pdf",
  mimeType: "application/pdf",
  size: 5,
  path: "/host/attachments/opaque-id",
  ...overrides,
});

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  mocks.read.mockReset();
  mocks.prepare.mockReset();
  mocks.open.mockReset();
  mocks.saveCopy.mockReset();
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:attachment-media");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function clickPreview() {
  await act(async () => {
    container.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!.click();
    await vi.dynamicImportSettled();
  });
}

function closePreview() {
  act(() =>
    document
      .querySelector<HTMLButtonElement>('[role="dialog"] button[aria-label="Close"]')!
      .click(),
  );
}

describe("document attachment integration", () => {
  it("keeps reference insertion, opening and removal as separate actions", async () => {
    const onInsertToken = vi.fn();
    const onRemove = vi.fn();
    const loadPreview = vi.fn(async () => btoa("file contents"));
    act(() =>
      root.render(
        createElement(AttachmentChip, {
          attachment: file({ name: "notes.txt", mimeType: "text/plain", loadPreview }),
          token: "[file1]",
          onInsertToken,
          onRemove,
        }),
      ),
    );
    expect(container.querySelector("button")?.textContent).toContain("notes.txt");
    expect(container.querySelector('[aria-label^="Insert "]')?.textContent).toBe("");
    act(() => container.querySelector<HTMLButtonElement>('[aria-label^="Insert "]')!.click());
    expect(onInsertToken).toHaveBeenCalledOnce();
    expect(loadPreview).not.toHaveBeenCalled();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    await clickPreview();
    expect(document.querySelector('[role="dialog"] pre')?.textContent).toBe("file contents");
    expect(onInsertToken).toHaveBeenCalledOnce();
    closePreview();
    act(() =>
      container.querySelector<HTMLButtonElement>('[aria-label="Remove notes.txt"]')!.click(),
    );
    expect(onRemove).toHaveBeenCalledOnce();
    expect(loadPreview).toHaveBeenCalledOnce();
  });

  it("renders HTML as inert text and retries failed text reads", async () => {
    const source = "<script>window.untrusted = true</script><h1>Attached HTML</h1>";
    const loadPreview = vi
      .fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue(btoa(source));
    act(() =>
      root.render(
        createElement(AttachmentChip, {
          attachment: file({ name: "page.html", mimeType: "text/html", loadPreview }),
        }),
      ),
    );
    await clickPreview();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("Try again");
    await act(async () =>
      document.querySelector<HTMLButtonElement>('[role="alert"] button')!.click(),
    );
    expect(document.querySelector('[role="dialog"] pre')?.textContent).toBe(source);
    expect(document.querySelector('[role="dialog"] script')).toBeNull();
    expect(mocks.read).not.toHaveBeenCalled();
  });

  it.each([
    ["report.pdf", "application/pdf", "pdf"],
    ["report.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "excel"],
    ["report.csv", "text/csv", "csv"],
  ])(
    "opens %s lazily with its document viewer and authorized host reader",
    async (name, mimeType, viewer) => {
      const loadPreview = vi.fn(async () => btoa("owner"));
      act(() =>
        root.render(
          createElement(AttachmentChip, { attachment: file({ name, mimeType, loadPreview }) }),
        ),
      );
      expect(document.querySelector('[role="dialog"]')).toBeNull();
      expect(loadPreview).not.toHaveBeenCalled();
      expect(mocks.read).not.toHaveBeenCalled();
      await clickPreview();
      expect(document.querySelector('[role="dialog"] h2')?.textContent).toBe(name);
      expect(document.querySelector(`[data-viewer="${viewer}"]`)?.textContent).toBe("owner");
      expect(loadPreview).toHaveBeenCalledOnce();
      expect(mocks.read).not.toHaveBeenCalled();
      expect(document.querySelector('[title="Open in default app"]')).toBeNull();
      expect(document.querySelector('[title="Open on this computer"]')).toBeNull();
    },
  );

  it("opens file tokens through the same lazy reader", async () => {
    const loadPreview = vi.fn(async () => btoa("table"));
    const attachment = file({ name: "data.csv", mimeType: "text/csv", loadPreview });
    act(() =>
      root.render(
        createElement(AttachmentTokenText, { text: "Read [file1]", attachments: [attachment] }),
      ),
    );
    expect(loadPreview).not.toHaveBeenCalled();
    expect(container.textContent).toBe("Read [file1]");
    await clickPreview();
    expect(document.querySelector('[data-viewer="csv"]')?.textContent).toBe("table");
    expect(mocks.read).not.toHaveBeenCalled();
  });

  it("routes a saved host path using its machine identity", async () => {
    mocks.read.mockResolvedValue(new TextEncoder().encode("owner"));
    act(() =>
      root.render(
        createElement(AttachmentChip, {
          attachment: file({ path: "C:\\project\\report.pdf", hostEnvironmentId: "windows-peer" }),
        }),
      ),
    );
    expect(mocks.read).not.toHaveBeenCalled();
    await clickPreview();
    expect(mocks.read).toHaveBeenCalledWith("remote://windows-peer/C:/project/report.pdf");
    expect(mocks.read).not.toHaveBeenCalledWith("C:\\project\\report.pdf");
  });

  it("does not reopen after a pending document is closed", async () => {
    let finish!: (data: string) => void;
    const loadPreview = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          finish = resolve;
        }),
    );
    act(() => root.render(createElement(AttachmentChip, { attachment: file({ loadPreview }) })));
    await clickPreview();
    closePreview();
    await act(async () => {
      finish(btoa("stale"));
      await vi.dynamicImportSettled();
    });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.querySelector("[data-viewer]")).toBeNull();
  });

  it.each(["chip", "token"])(
    "closes a %s before reading a replacement attachment",
    async (surface) => {
      let finish!: (data: string) => void;
      const oldReader = vi.fn(
        () =>
          new Promise<string>((resolve) => {
            finish = resolve;
          }),
      );
      const nextReader = vi.fn(async () => btoa("newer"));
      const render = (attachment: Attachment) =>
        act(() =>
          root.render(
            surface === "chip"
              ? createElement(AttachmentChip, { attachment })
              : createElement(AttachmentTokenText, {
                  text: "Read [file1]",
                  attachments: [attachment],
                }),
          ),
        );
      render(file({ loadPreview: oldReader }));
      await clickPreview();
      render(
        file({
          path: "/other-host/report.pdf",
          hostEnvironmentId: "linux-peer",
          loadPreview: nextReader,
        }),
      );
      expect(document.querySelector('[role="dialog"]')).toBeNull();
      expect(nextReader).not.toHaveBeenCalled();
      await act(async () => finish(btoa("stale")));
      expect(document.querySelector('[role="dialog"]')).toBeNull();
      await clickPreview();
      expect(document.querySelector('[data-viewer="pdf"]')?.textContent).toBe("newer");
      expect(mocks.read).not.toHaveBeenCalled();
    },
  );

  it("rejects oversized metadata before reading bytes", async () => {
    const loadPreview = vi.fn(async () => btoa("small"));
    act(() =>
      root.render(
        createElement(AttachmentChip, {
          attachment: file({ size: MAX_DOCUMENT_BYTES + 1, loadPreview }),
        }),
      ),
    );
    await clickPreview();
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("maximum 25 MB");
    expect(loadPreview).not.toHaveBeenCalled();
    expect(mocks.read).not.toHaveBeenCalled();
  });

  it("rejects a dishonest oversized base64 payload before decoding", async () => {
    const oversized = "a".repeat(Math.ceil(MAX_DOCUMENT_BYTES / 3) * 4 + 4);
    const loadPreview = vi.fn(async () => oversized);
    const decode = vi.spyOn(globalThis, "atob");
    act(() => root.render(createElement(AttachmentChip, { attachment: file({ loadPreview }) })));
    await clickPreview();
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("maximum 25 MB");
    expect(decode).not.toHaveBeenCalled();
    expect(mocks.read).not.toHaveBeenCalled();
  });
});

describe("save a copy of an attachment", () => {
  const zip = (overrides: Partial<Attachment> = {}) =>
    file({ name: "bundle.zip", mimeType: "application/zip", ...overrides });
  const saveButton = (name = "bundle.zip") =>
    container.querySelector<HTMLButtonElement>(`button[aria-label="Save ${name}"]`);
  const clickSave = (name?: string) =>
    act(async () => {
      saveButton(name)!.click();
      await vi.dynamicImportSettled();
    });

  it("saves an unknown file through its session reader without opening a viewer", async () => {
    const loadPreview = vi.fn(async () => btoa("PK\u0003\u0004"));
    mocks.saveCopy.mockResolvedValue(true);
    act(() =>
      root.render(createElement(AttachmentChip, { attachment: zip({ loadPreview, size: 4 }) })),
    );
    expect(container.querySelector('button[aria-haspopup="dialog"]')).toBeNull();
    expect(loadPreview).not.toHaveBeenCalled();
    await clickSave();
    expect(loadPreview).toHaveBeenCalledOnce();
    expect(mocks.saveCopy).toHaveBeenCalledWith({
      name: "bundle.zip",
      data: btoa("PK\u0003\u0004"),
    });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(mocks.open).not.toHaveBeenCalled();
    expect(mocks.prepare).not.toHaveBeenCalled();
    expect(mocks.read).not.toHaveBeenCalled();
  });

  it("drops an old download and blocks duplicate clicks before opening the save dialog", async () => {
    let finishRead!: (data: string) => void;
    const loadPreview = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          finishRead = resolve;
        }),
    );
    const original = file({ name: "bundle.zip", mimeType: "application/zip", loadPreview });
    act(() => root.render(createElement(AttachmentChip, { attachment: original })));
    act(() => {
      const button = saveButton()!;
      button.click();
      button.click();
    });
    expect(loadPreview).toHaveBeenCalledOnce();
    act(() =>
      root.render(
        createElement(AttachmentChip, {
          attachment: { ...original, id: "other-file", loadPreview: vi.fn() },
        }),
      ),
    );
    await act(async () => finishRead(btoa("hello")));
    expect(mocks.saveCopy).not.toHaveBeenCalled();
  });

  it("offers the same action next to an inline preview", async () => {
    const loadPreview = vi.fn(async () => btoa("owner"));
    mocks.saveCopy.mockResolvedValue(true);
    act(() => root.render(createElement(AttachmentChip, { attachment: file({ loadPreview }) })));
    expect(container.querySelector('button[aria-haspopup="dialog"]')).not.toBeNull();
    await clickSave("report.pdf");
    expect(mocks.saveCopy).toHaveBeenCalledWith({ name: "report.pdf", data: btoa("owner") });
  });

  it("reads a local path through the existing reader and encodes it for the native save", async () => {
    mocks.read.mockResolvedValue(new Uint8Array([0, 255, 128]));
    mocks.saveCopy.mockResolvedValue(true);
    act(() => root.render(createElement(AttachmentChip, { attachment: zip({ size: 3 }) })));
    await clickSave();
    expect(mocks.read).toHaveBeenCalledWith("/host/attachments/opaque-id");
    expect(mocks.saveCopy).toHaveBeenCalledWith({
      name: "bundle.zip",
      data: btoa("\u0000ÿ\u0080"),
    });
  });

  it("keeps the host-owned path routing for saved remote attachments", async () => {
    mocks.read.mockResolvedValue(new Uint8Array([1]));
    mocks.saveCopy.mockResolvedValue(true);
    act(() =>
      root.render(
        createElement(AttachmentChip, {
          attachment: zip({
            size: 1,
            path: "C:\\project\\bundle.zip",
            hostEnvironmentId: "windows-peer",
          }),
        }),
      ),
    );
    await clickSave();
    expect(mocks.read).toHaveBeenCalledWith("remote://windows-peer/C:/project/bundle.zip");
  });

  it("stays silent when the owner cancels the destination dialog", async () => {
    mocks.saveCopy.mockResolvedValue(false);
    act(() =>
      root.render(
        createElement(AttachmentChip, {
          attachment: zip({ loadPreview: async () => btoa("x"), size: 1 }),
        }),
      ),
    );
    await clickSave();
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(saveButton()!.disabled).toBe(false);
  });

  it("reports a failed save and allows another attempt", async () => {
    mocks.saveCopy.mockRejectedValueOnce(new Error("disk full")).mockResolvedValue(true);
    act(() =>
      root.render(
        createElement(AttachmentChip, {
          attachment: zip({ loadPreview: async () => btoa("x"), size: 1 }),
        }),
      ),
    );
    await clickSave();
    const alert = container.querySelector<HTMLElement>('[role="alert"]');
    expect(alert?.textContent).toContain("Could not save attachment");
    expect(await rawDetails(alert!)).toContain("disk full");
    await clickSave();
    expect(mocks.saveCopy).toHaveBeenCalledTimes(2);
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it("keeps the 20 MiB Host read cap: oversized metadata or payloads never reach the native save", async () => {
    const loadPreview = vi.fn(async () => btoa("x"));
    act(() =>
      root.render(
        createElement(AttachmentChip, {
          attachment: zip({ size: 20 * 1024 * 1024 + 1, loadPreview }),
        }),
      ),
    );
    await clickSave();
    const payloadAlert = container.querySelector<HTMLElement>('[role="alert"]');
    expect(payloadAlert?.textContent).toContain("Could not save attachment");
    expect(await rawDetails(payloadAlert!)).toContain("maximum 20 MB");
    expect(loadPreview).not.toHaveBeenCalled();
    expect(mocks.saveCopy).not.toHaveBeenCalled();
    act(() =>
      root.render(
        createElement(AttachmentChip, {
          attachment: zip({
            size: 5,
            loadPreview: async () => "a".repeat(Math.ceil((20 * 1024 * 1024) / 3) * 4 + 4),
          }),
        }),
      ),
    );
    await clickSave();
    const alert = container.querySelector<HTMLElement>('[role="alert"]');
    expect(alert?.textContent).toContain("Could not save attachment");
    expect(await rawDetails(alert!)).toContain("maximum 20 MB");
    expect(mocks.saveCopy).not.toHaveBeenCalled();
  });

  it("saves image attachments from the session reader", async () => {
    act(() =>
      root.render(
        createElement(AttachmentChip, {
          attachment: zip({
            kind: "image",
            mimeType: "image/png",
            name: "a.png",
            size: 5,
            loadPreview: async () => btoa("hello"),
          }),
        }),
      ),
    );
    await clickSave("a.png");
    expect(mocks.saveCopy).toHaveBeenCalledWith({ name: "a.png", data: btoa("hello") });
  });

  it("offers no save for missing files, folders or sources without a reader", () => {
    const unsupported: Partial<Attachment>[] = [
      { missing: true, loadPreview: async () => "" },
      { mimeType: "inode/directory", loadPreview: async () => "" },
      { path: undefined, loadPreview: undefined },
    ];
    for (const overrides of unsupported) {
      act(() => root.render(createElement(AttachmentChip, { attachment: zip(overrides) })));
      expect(container.querySelector('button[aria-label^="Save "]')).toBeNull();
    }
  });
});

describe("media attachment integration", () => {
  it.each(["readme.mdx", "main.tsx", "data.sql", "page.html", "settings.toml", "run.ps1"])(
    "opens %s with generic metadata as inert text",
    async (name) => {
      const loadPreview = vi.fn(async () => btoa("test code"));
      act(() =>
        root.render(
          createElement(AttachmentChip, {
            attachment: file({ name, mimeType: "application/octet-stream", loadPreview }),
          }),
        ),
      );
      await clickPreview();
      expect(loadPreview).toHaveBeenCalledOnce();
      expect(document.querySelector('[role="dialog"]')?.textContent).toContain("test code");
    },
  );

  it("uses session bytes for remote video and releases its object URL on close", async () => {
    const loadPreview = vi.fn(async () => btoa("video"));
    act(() =>
      root.render(
        createElement(AttachmentChip, {
          attachment: file({ name: "demo.mp4", mimeType: "video/mp4", loadPreview }),
        }),
      ),
    );
    expect(loadPreview).not.toHaveBeenCalled();
    await clickPreview();
    const video = document.querySelector("video");
    expect(video?.getAttribute("src")).toBe("blob:attachment-media");
    expect(video?.hasAttribute("controls")).toBe(true);
    expect(video?.hasAttribute("autoplay")).toBe(false);
    expect(mocks.prepare).not.toHaveBeenCalled();
    expect(mocks.read).not.toHaveBeenCalled();
    closePreview();
    await vi.waitFor(() =>
      expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:attachment-media"),
    );
  });
});
