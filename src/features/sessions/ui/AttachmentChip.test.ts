// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Attachment, GeneratedImageMeta } from "../model/session";
import * as fs from "../../../platform/tauri/fs";
import { resetMissingImagePathsForTests } from "../model/transcriptImageBytes";
import { GeneratedImage } from "./GeneratedImage";

vi.mock("../../../platform/tauri/fs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/tauri/fs")>()),
  readBinaryFile: vi.fn(),
}));
import { AttachmentChip } from "./AttachmentChip";
vi.mock("../../../integrations/harness", () => ({
  canRunHarnessTextPrompt: () => false,
  runHarnessTextPrompt: vi.fn(),
}));

const attachment: Attachment = {
  id: "image-1",
  name: "diagram.png",
  mimeType: "image/png",
  kind: "image",
  size: 42,
  previewUrl: "blob:image-preview",
};

let container: HTMLDivElement;
let root: Root;
let intersect: IntersectionObserverCallback;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: IntersectionObserverCallback) {
        intersect = callback;
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  resetMissingImagePathsForTests();
  vi.mocked(fs.readBinaryFile).mockReset();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function render(onRemove?: () => void) {
  act(() => root.render(createElement(AttachmentChip, { attachment, onRemove })));
}

describe("AttachmentChip image preview", () => {
  it("keeps a persisted retry open while loading and cancels it on close", async () => {
    let resolve!: (data: string) => void;
    const loadPreview = vi
      .fn()
      .mockResolvedValueOnce(btoa("initial"))
      .mockImplementationOnce(
        () =>
          new Promise<string>((done) => {
            resolve = done;
          }),
      );
    act(() =>
      root.render(
        createElement(AttachmentChip, {
          attachment: { ...attachment, previewUrl: undefined, loadPreview },
        }),
      ),
    );
    await act(async () =>
      intersect(
        [{ isIntersecting: true } as IntersectionObserverEntry],
        {} as IntersectionObserver,
      ),
    );
    await act(async () => container.querySelector<HTMLButtonElement>("button")!.click());
    await act(async () =>
      document.querySelector('[role="dialog"] img')!.dispatchEvent(new Event("error")),
    );
    await act(async () =>
      Array.from(document.querySelectorAll("button"))
        .find((button) => button.textContent === "Retry")!
        .click(),
    );
    expect(document.querySelector('[role="dialog"] [role="status"]')).not.toBeNull();
    act(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    await act(async () => resolve(btoa("late")));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it("uses inline bytes instead of a borrowed blob URL", () => {
    act(() =>
      root.render(
        createElement(AttachmentChip, {
          attachment: { ...attachment, data: btoa("image") },
        }),
      ),
    );
    expect(container.querySelector("img")?.getAttribute("src")).toBe(
      `data:image/png;base64,${btoa("image")}`,
    );
  });

  it("reloads a failed blob preview from the saved file without a Retry", async () => {
    vi.mocked(fs.readBinaryFile).mockResolvedValue(new Uint8Array([1, 2, 3]));
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:recovered");
    act(() =>
      root.render(
        createElement(AttachmentChip, {
          attachment: { ...attachment, path: "/saved/diagram.png" },
        }),
      ),
    );
    await act(async () => container.querySelector<HTMLButtonElement>("button")!.click());
    await act(async () =>
      document.querySelector('[role="dialog"] img')!.dispatchEvent(new Event("error")),
    );
    expect(document.querySelector('[role="dialog"] [role="alert"]')).toBeNull();
    expect(fs.readBinaryFile).toHaveBeenCalledExactlyOnceWith("/saved/diagram.png");
    expect(document.querySelector('[role="dialog"] img')?.getAttribute("src")).toBe(
      "blob:recovered",
    );
  });

  async function enterViewport() {
    await act(async () =>
      intersect(
        [{ isIntersecting: true } as IntersectionObserverEntry],
        {} as IntersectionObserver,
      ),
    );
  }

  it("loads a persisted thumbnail near the viewport and retains it across lightbox close", async () => {
    vi.mocked(fs.readBinaryFile).mockResolvedValue(new Uint8Array([1, 2, 3]));
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:thumbnail");
    const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    act(() =>
      root.render(
        createElement(AttachmentChip, {
          attachment: {
            ...attachment,
            previewUrl: undefined,
            path: "/saved/diagram.png",
          },
        }),
      ),
    );
    expect(fs.readBinaryFile).not.toHaveBeenCalled();
    expect(container.querySelector("img")).toBeNull();

    await enterViewport();
    expect(fs.readBinaryFile).toHaveBeenCalledExactlyOnceWith("/saved/diagram.png");
    expect(container.querySelector("img")?.getAttribute("src")).toBe("blob:thumbnail");
    expect(document.querySelector('[role="dialog"]')).toBeNull();

    const trigger = container.querySelector<HTMLButtonElement>(
      '[aria-label="Open diagram.png full screen"]',
    )!;
    await act(async () => trigger.click());
    expect(document.querySelector('[role="dialog"] img')?.getAttribute("src")).toBe(
      "blob:thumbnail",
    );
    act(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(container.querySelector("img")?.getAttribute("src")).toBe("blob:thumbnail");
    expect(revoke).not.toHaveBeenCalled();
    await act(async () => trigger.click());
    expect(fs.readBinaryFile).toHaveBeenCalledOnce();
    act(() => root.render(null));
    expect(revoke).toHaveBeenCalledExactlyOnceWith("blob:thumbnail");
  });

  it("drops a loaded thumbnail when the same attachment exceeds the preview budget", async () => {
    const persisted = {
      ...attachment,
      previewUrl: undefined,
      path: "/saved/diagram.png",
    };
    vi.mocked(fs.readBinaryFile).mockResolvedValue(new Uint8Array([1, 2, 3]));
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:within-budget");
    const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    act(() => root.render(createElement(AttachmentChip, { attachment: persisted })));
    await enterViewport();
    expect(container.querySelector("img")?.getAttribute("src")).toBe("blob:within-budget");

    await act(async () =>
      root.render(
        createElement(AttachmentChip, {
          attachment: { ...persisted, size: 26 * 1024 * 1024 },
        }),
      ),
    );
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector('[aria-label="Open diagram.png full screen"]')).toBeNull();
    expect(revoke).toHaveBeenCalledExactlyOnceWith("blob:within-budget");
    expect(fs.readBinaryFile).toHaveBeenCalledOnce();
  });

  it("reloads a revoked blob URL from the reader instead of showing a failure", async () => {
    const loadPreview = vi.fn(async () => btoa("fresh"));
    act(() =>
      root.render(
        createElement(AttachmentChip, {
          attachment: {
            ...attachment,
            previewUrl: "blob:revoked",
            loadPreview,
          },
        }),
      ),
    );
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>('[aria-label="Open diagram.png full screen"]')!
        .click(),
    );
    const stale = document.querySelector<HTMLImageElement>('[role="dialog"] img')!;
    expect(stale.getAttribute("src")).toBe("blob:revoked");
    await act(async () => stale.dispatchEvent(new Event("error")));
    expect(loadPreview).toHaveBeenCalledOnce();
    expect(document.querySelector('[role="dialog"] [role="alert"]')).toBeNull();
    expect(document.querySelector('[role="dialog"] img')?.getAttribute("src")).toBe(
      `data:image/png;base64,${btoa("fresh")}`,
    );
    // The reader's own result failing is a real failure.
    await act(async () =>
      document.querySelector('[role="dialog"] img')!.dispatchEvent(new Event("error")),
    );
    expect(document.querySelector('[role="dialog"] [role="alert"]')?.textContent).toContain(
      "Preview unavailable",
    );
    expect(loadPreview).toHaveBeenCalledOnce();
  });

  it("preloads remote thumbnails through their owning Host without opening a dialog", async () => {
    const loadPreview = vi.fn(async () => btoa("remote"));
    act(() =>
      root.render(
        createElement(AttachmentChip, {
          attachment: {
            ...attachment,
            previewUrl: undefined,
            path: "/host/diagram.png",
            loadPreview,
          },
        }),
      ),
    );
    expect(loadPreview).not.toHaveBeenCalled();
    await enterViewport();
    expect(loadPreview).toHaveBeenCalledOnce();
    expect(fs.readBinaryFile).not.toHaveBeenCalled();
    expect(container.querySelector("img")?.getAttribute("src")).toBe(
      `data:image/png;base64,${btoa("remote")}`,
    );
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it("ignores an old thumbnail result after the source changes", async () => {
    let finish!: (data: string) => void;
    const loadPreview = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          finish = resolve;
        }),
    );
    act(() =>
      root.render(
        createElement(AttachmentChip, {
          attachment: { ...attachment, previewUrl: undefined, loadPreview },
        }),
      ),
    );
    await enterViewport();
    act(() =>
      root.render(
        createElement(AttachmentChip, {
          attachment: { ...attachment, previewUrl: "blob:replacement" },
        }),
      ),
    );
    await act(async () => finish(btoa("old")));
    expect(container.querySelector("img")?.getAttribute("src")).toBe("blob:replacement");
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it("skips automatic reads of unavailable thumbnails but still allows explicit open", async () => {
    const loadPreview = vi.fn(async () => btoa("restored"));
    act(() =>
      root.render(
        createElement(AttachmentChip, {
          attachment: { ...attachment, previewUrl: undefined, deferPreview: true, loadPreview },
        }),
      ),
    );
    await enterViewport();
    expect(loadPreview).not.toHaveBeenCalled();
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>('[aria-label="Open diagram.png full screen"]')!
        .click(),
    );
    expect(loadPreview).toHaveBeenCalledOnce();
    expect(document.querySelector('[role="dialog"] img')).not.toBeNull();
  });

  it("allows click retry after a thumbnail preload fails", async () => {
    const loadPreview = vi
      .fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue(btoa("retry"));
    act(() =>
      root.render(
        createElement(AttachmentChip, {
          attachment: { ...attachment, previewUrl: undefined, loadPreview },
        }),
      ),
    );
    await enterViewport();
    expect(loadPreview).toHaveBeenCalledOnce();
    const trigger = container.querySelector<HTMLButtonElement>(
      '[aria-label="Open diagram.png full screen"]',
    )!;
    expect(trigger.disabled).toBe(false);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    await act(async () => trigger.click());
    expect(loadPreview).toHaveBeenCalledTimes(2);
    expect(document.querySelector('[role="dialog"] img')?.getAttribute("src")).toBe(
      `data:image/png;base64,${btoa("retry")}`,
    );
  });

  it("does not fall back to a bare path for an image outside the host preview limit", () => {
    act(() =>
      root.render(
        createElement(AttachmentChip, {
          attachment: {
            ...attachment,
            previewUrl: undefined,
            path: "/host/large.png",
            size: 26 * 1024 * 1024,
          },
        }),
      ),
    );
    // The Save-a-copy action may exist; nothing may open the image or read its bytes.
    expect(container.querySelector('[aria-label^="Open"]')).toBeNull();
    expect(fs.readBinaryFile).not.toHaveBeenCalled();
  });
  it("reopens a persisted local image on demand and releases its bytes on close", async () => {
    vi.mocked(fs.readBinaryFile).mockResolvedValue(new Uint8Array([1, 2, 3]));
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:history");
    const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    act(() =>
      root.render(
        createElement(AttachmentChip, {
          attachment: {
            ...attachment,
            previewUrl: undefined,
            path: "/saved/diagram.png",
          },
        }),
      ),
    );
    expect(fs.readBinaryFile).not.toHaveBeenCalled();
    const trigger = container.querySelector<HTMLButtonElement>(
      '[aria-label="Open diagram.png full screen"]',
    )!;
    act(() => trigger.focus());
    await act(async () => trigger.click());
    expect(fs.readBinaryFile).toHaveBeenCalledWith("/saved/diagram.png");
    expect(document.querySelector('[role="dialog"] img')?.getAttribute("src")).toBe("blob:history");
    act(() =>
      document.querySelector<HTMLButtonElement>('[aria-label="Close image preview"]')!.click(),
    );
    expect(revoke).toHaveBeenCalledWith("blob:history");
    expect(document.activeElement).toBe(trigger);
    await act(async () => trigger.click());
    expect(fs.readBinaryFile).toHaveBeenCalledTimes(2);
  });

  it("uses the remote reader instead of opening a host path on this machine", async () => {
    const loadPreview = vi.fn(async () => btoa("image"));
    act(() =>
      root.render(
        createElement(AttachmentChip, {
          attachment: {
            ...attachment,
            previewUrl: undefined,
            path: "/host/diagram.png",
            loadPreview,
          },
        }),
      ),
    );
    await act(async () => container.querySelector<HTMLButtonElement>("button")!.click());
    expect(loadPreview).toHaveBeenCalledOnce();
    expect(fs.readBinaryFile).not.toHaveBeenCalled();
  });

  it("ignores late preview results after switching attachments", async () => {
    let resolve!: (data: string) => void;
    const loadPreview = vi.fn(
      () =>
        new Promise<string>((done) => {
          resolve = done;
        }),
    );
    act(() =>
      root.render(
        createElement(AttachmentChip, {
          attachment: { ...attachment, previewUrl: undefined, loadPreview },
        }),
      ),
    );
    act(() => container.querySelector<HTMLButtonElement>("button")!.click());
    act(() =>
      root.render(
        createElement(AttachmentChip, {
          attachment: { ...attachment, id: "other", previewUrl: "blob:other" },
        }),
      ),
    );
    await act(async () => resolve(btoa("old")));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it("does not open a missing image even when a loader is present", () => {
    const loadPreview = vi.fn();
    act(() =>
      root.render(
        createElement(AttachmentChip, {
          attachment: {
            ...attachment,
            previewUrl: undefined,
            missing: true,
            loadPreview,
          },
        }),
      ),
    );
    expect(container.querySelector("button")).toBeNull();
    expect(container.textContent).toContain("missing");
    expect(loadPreview).not.toHaveBeenCalled();
  });

  it("loads a remote history image only on click and releases the preview on close", async () => {
    const loadPreview = vi.fn(async () => btoa("image"));
    act(() =>
      root.render(
        createElement(AttachmentChip, {
          attachment: { ...attachment, previewUrl: undefined, loadPreview },
        }),
      ),
    );
    expect(loadPreview).not.toHaveBeenCalled();
    await act(async () => {
      container
        .querySelector<HTMLButtonElement>('[aria-label="Open diagram.png full screen"]')!
        .click();
    });
    expect(loadPreview).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[role="dialog"] img')?.getAttribute("src")).toBe(
      `data:image/png;base64,${btoa("image")}`,
    );

    act(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(container.querySelector("img")).toBeNull();
  });

  it("shows a retryable error when a remote preview fails", async () => {
    const loadPreview = vi
      .fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue(btoa("image"));
    act(() =>
      root.render(
        createElement(AttachmentChip, {
          attachment: { ...attachment, previewUrl: undefined, loadPreview },
        }),
      ),
    );
    const trigger = container.querySelector<HTMLButtonElement>(
      '[aria-label="Open diagram.png full screen"]',
    )!;
    await act(async () => trigger.click());
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("Try again");
    expect(trigger.disabled).toBe(false);
    await act(async () => trigger.click());
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  });
  it("opens the image full screen and closes it with Escape", () => {
    render();
    const trigger = container.querySelector<HTMLButtonElement>(
      '[aria-label="Open diagram.png full screen"]',
    )!;

    act(() => trigger.focus());
    act(() => trigger.click());

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog?.getAttribute("aria-label")).toBe("Image preview: diagram.png");
    expect(dialog?.querySelector("img")?.getAttribute("src")).toBe(attachment.previewUrl);
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Image preview: diagram.png");

    act(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));

    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("loads persisted generated images and opens a lightbox", async () => {
    const image: GeneratedImageMeta = {
      path: "/app-data/generated-images/image.png",
      name: "generated-image",
      mimeType: "image/png",
      size: 8,
      alt: "A clean product photo",
    };
    vi.mocked(fs.readBinaryFile).mockResolvedValue(
      new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    );
    // Generated images load once near the viewport; report this one as visible.
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(private callback: (entries: { isIntersecting: boolean }[]) => void) {}
        observe() {
          this.callback([{ isIntersecting: true }]);
        }
        disconnect() {}
      },
    );
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:generated-image");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);

    await act(async () => {
      root.render(createElement(GeneratedImage, { image }));
      await Promise.resolve();
      await Promise.resolve();
    });

    const preview = container.querySelector<HTMLImageElement>("img");
    expect(preview?.getAttribute("src")).toBe("blob:generated-image");
    expect(preview?.getAttribute("alt")).toBe("A clean product photo");

    const trigger = container.querySelector<HTMLButtonElement>(
      '[aria-label="Open generated-image full screen"]',
    )!;
    act(() => trigger.click());
    expect(document.querySelector('[role="dialog"] img')?.getAttribute("src")).toBe(
      "blob:generated-image",
    );
  });

  it("removes an image without opening the preview", () => {
    const onRemove = vi.fn();
    render(onRemove);

    act(() =>
      container.querySelector<HTMLButtonElement>('[aria-label="Remove diagram.png"]')!.click(),
    );

    expect(onRemove).toHaveBeenCalledOnce();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it("shows an error for an image the browser cannot decode and still closes", () => {
    render();
    act(() => container.querySelector<HTMLButtonElement>("button")!.click());
    act(() => document.querySelector('[role="dialog"] img')!.dispatchEvent(new Event("error")));
    expect(document.querySelector('[role="dialog"] [role="alert"]')?.textContent).toContain(
      "Preview unavailable",
    );
    act(() =>
      document.querySelector<HTMLButtonElement>('[aria-label="Close image preview"]')!.click(),
    );
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it("shows its token label and inserts the token without opening the preview", () => {
    const onInsertToken = vi.fn();
    act(() =>
      root.render(
        createElement(AttachmentChip, {
          attachment,
          token: "[image2]",
          onInsertToken,
        }),
      ),
    );
    const label = container.querySelector<HTMLButtonElement>(
      '[aria-label="Insert [image2] into the message"]',
    )!;
    expect(label).not.toBeNull();

    act(() => label.click());

    expect(onInsertToken).toHaveBeenCalledOnce();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it("shows only the thumbnail and keeps the details in its tooltip", () => {
    act(() => root.render(createElement(AttachmentChip, { attachment, token: "[image1]" })));
    // The message text names the image; the card repeats nothing.
    expect(container.textContent).toBe("");
    expect(container.querySelector('[aria-label^="Insert "]')).toBeNull();
    expect(container.querySelector('[aria-label="Open diagram.png full screen"]')).not.toBeNull();
  });

  it("labels a csv file card by its extension and leaves no native title", () => {
    const csv: Attachment = {
      id: "csv-1",
      name: "data.csv",
      mimeType: "text/csv",
      kind: "file",
      size: 32 * 1024,
      path: "/saved/data.csv",
    };
    act(() =>
      root.render(
        createElement(AttachmentChip, {
          attachment: csv,
          token: "[file1]",
          onInsertToken: vi.fn(),
          onRemove: vi.fn(),
        }),
      ),
    );
    const card = container.querySelector<HTMLElement>("[data-attachment-chip]")!;
    expect(card.dataset.attachmentKind).toBe("spreadsheet");
    expect(card.textContent).toContain("CSV, 32 KB");
    expect(card.textContent).not.toContain("Text");
    expect(card.hasAttribute("title")).toBe(false);
    expect(container.querySelector("[title]")).toBeNull();
    // Insert and remove share one action cluster at the top end, insert first.
    const insert = container.querySelector('[aria-label="Insert [file1] into the message"]')!;
    const remove = container.querySelector('[aria-label="Remove data.csv"]')!;
    expect(insert.parentElement).toBe(remove.parentElement);
    expect(insert.parentElement!.className).toContain("top-1");
    expect(insert.compareDocumentPosition(remove) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("falls back to an image identity when thumbnail decoding fails", () => {
    render();
    act(() => container.querySelector("img")!.dispatchEvent(new Event("error")));
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector('[aria-label="Open diagram.png full screen"]')).not.toBeNull();
  });

  it("renders a sent single transcript image with quiet card surface and remembers natural dimensions", () => {
    const sent: Attachment = {
      ...attachment,
      id: "sent-single-1",
      name: "desktop-screenshot.png",
      size: 98_765,
    };
    act(() =>
      root.render(
        createElement(AttachmentChip, {
          attachment: sent,
          transcriptImage: "single",
        }),
      ),
    );
    const item = container.querySelector<HTMLElement>("[data-user-image-item]");
    const card = container.querySelector<HTMLElement>('[data-attachment-chip="image"]')!;
    expect(item).not.toBeNull();
    expect(card.getAttribute("data-surface-variant")).toBe("card");
    expect(card.getAttribute("data-surface-frame")).toBe("card");
    expect(card.style.getPropertyValue("--attachment-image-aspect")).toBe("");

    const img = card.querySelector("img")!;
    Object.defineProperty(img, "naturalWidth", { value: 1440, configurable: true });
    Object.defineProperty(img, "naturalHeight", { value: 900, configurable: true });
    act(() => img.dispatchEvent(new Event("load")));

    expect(card.style.getPropertyValue("--attachment-image-aspect")).toBe("1440 / 900");
    expect(card.style.getPropertyValue("--attachment-image-natural-width")).toBe("1440px");

    // Virtualized remount reuses the measured dimensions on initial render.
    act(() => root.render(null));
    act(() =>
      root.render(
        createElement(AttachmentChip, {
          attachment: sent,
          transcriptImage: "single",
        }),
      ),
    );
    const remounted = container.querySelector<HTMLElement>('[data-attachment-chip="image"]')!;
    expect(remounted.style.getPropertyValue("--attachment-image-aspect")).toBe("1440 / 900");
    expect(remounted.style.getPropertyValue("--attachment-image-natural-width")).toBe("1440px");
  });

  it("keeps composer/default image chips on the attachment surface without transcript wrappers", () => {
    act(() =>
      root.render(
        createElement(AttachmentChip, {
          attachment,
          draft: { projectRoot: "/workspace" },
          onRemove: vi.fn(),
        }),
      ),
    );
    expect(container.querySelector("[data-user-image-item]")).toBeNull();
    const card = container.querySelector<HTMLElement>('[data-attachment-chip="image"]')!;
    expect(card.getAttribute("data-surface-variant")).toBe("attachment");
    expect(card.getAttribute("data-surface-frame")).toBeNull();
    expect(card.style.getPropertyValue("--attachment-image-aspect")).toBe("");
  });

  it("keeps a gallery item and its preview error inside one grid item wrapper", async () => {
    const loadPreview = vi.fn().mockRejectedValueOnce(new Error("offline"));
    act(() =>
      root.render(
        createElement(AttachmentChip, {
          attachment: { ...attachment, id: "gallery-err", previewUrl: undefined, loadPreview },
          transcriptImage: "gallery",
        }),
      ),
    );
    const item = container.querySelector<HTMLElement>("[data-user-image-item]")!;
    expect(item).not.toBeNull();
    await act(async () => item.querySelector<HTMLButtonElement>("button")!.click());
    expect(item.querySelector('[role="alert"]')?.textContent).toContain("Try again");
    expect(container.children).toHaveLength(1);
  });

  it("does not re-read a missing image path across remounts until the user explicitly opens it", async () => {
    const gone: Attachment = {
      ...attachment,
      id: "gone-remote",
      previewUrl: undefined,
      path: "remote://win/G:/Projects/app/missing.png",
    };
    vi.mocked(fs.readBinaryFile).mockRejectedValue(
      "Host rejected request: ENOENT: no such file or directory, open 'G:/Projects/app/missing.png'",
    );
    act(() => root.render(createElement(AttachmentChip, { attachment: gone })));
    await act(async () =>
      intersect(
        [{ isIntersecting: true } as IntersectionObserverEntry],
        {} as IntersectionObserver,
      ),
    );
    expect(fs.readBinaryFile).toHaveBeenCalledTimes(1);

    // Remounting skips passive preload for a path already confirmed ENOENT.
    act(() => root.render(null));
    act(() => root.render(createElement(AttachmentChip, { attachment: gone })));
    await act(async () =>
      intersect(
        [{ isIntersecting: true } as IntersectionObserverEntry],
        {} as IntersectionObserver,
      ),
    );
    expect(fs.readBinaryFile).toHaveBeenCalledTimes(1);

    // Explicitly opening the image forgets the cache and retries once.
    vi.mocked(fs.readBinaryFile).mockResolvedValueOnce(new Uint8Array([1, 2, 3]));
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:restored");
    await act(async () => container.querySelector<HTMLButtonElement>("button")!.click());
    expect(fs.readBinaryFile).toHaveBeenCalledTimes(2);
  });
});
