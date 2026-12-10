// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
  downloadAppearanceImage: vi.fn(),
  addBackgroundLibraryImageBytes: vi.fn(),
}));

vi.mock("../../account", () => ({
  accountApi: () => ({ downloadAppearanceImage: mocks.downloadAppearanceImage }),
}));

vi.mock("./backgroundLibrary", () => ({
  addBackgroundLibraryImageBytes: mocks.addBackgroundLibraryImageBytes,
}));

import {
  APPEARANCE_IMAGE_DOWNLOAD_MAX_BYTES,
  APPEARANCE_IMAGE_FULL,
  APPEARANCE_IMAGE_THUMB,
  downloadAndImportAppearanceImage,
  fitWithin,
  prepareAppearanceImageRenditions,
  sha256Hex,
  useSharedAppearanceImageUrl,
} from "./appearanceImageTransfer";

const ABC_SHA256 = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
const encoder = new TextEncoder();

function sharedItem(version: string, bytes = 3) {
  return {
    code: "blue_hour_1",
    name: "Blue Hour",
    backgroundImage: { version, width: 10, height: 10, bytes, contentType: "image/png" as const },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("fitWithin", () => {
  it("scales the longer edge down to the limit and never upscales", () => {
    expect(fitWithin(5120, 2560, 2560)).toEqual({ width: 2560, height: 1280 });
    expect(fitWithin(1000, 4000, 480)).toEqual({ width: 120, height: 480 });
    expect(fitWithin(800, 600, 2560)).toEqual({ width: 800, height: 600 });
  });
});

describe("sha256Hex", () => {
  it("returns the lowercase hex digest", async () => {
    expect(await sha256Hex(encoder.encode("abc"))).toBe(ABC_SHA256);
  });
});

describe("downloadAndImportAppearanceImage", () => {
  it("imports verified bytes into the background library", async () => {
    mocks.downloadAppearanceImage.mockResolvedValue(new Blob([encoder.encode("abc")]));
    mocks.addBackgroundLibraryImageBytes.mockResolvedValue({ id: "lib-1", path: "/lib/1.png" });

    const imported = await downloadAndImportAppearanceImage(sharedItem(ABC_SHA256));

    expect(imported).toEqual({ id: "lib-1", path: "/lib/1.png" });
    expect(mocks.downloadAppearanceImage).toHaveBeenCalledWith(
      { code: "blue_hour_1", version: ABC_SHA256, size: "full" },
      { timeoutMs: 45_000 },
    );
    const [bytes, contentType, meta] = mocks.addBackgroundLibraryImageBytes.mock.calls[0]!;
    expect(Array.from(bytes as Uint8Array)).toEqual(Array.from(encoder.encode("abc")));
    expect(contentType).toBe("image/png");
    expect(meta).toEqual({ name: "Blue Hour" });
  });

  it("rejects bytes whose SHA-256 differs from the published version", async () => {
    mocks.downloadAppearanceImage.mockResolvedValue(new Blob([encoder.encode("abd")]));
    await expect(downloadAndImportAppearanceImage(sharedItem(ABC_SHA256))).rejects.toThrow(
      /checksum/,
    );
    expect(mocks.addBackgroundLibraryImageBytes).not.toHaveBeenCalled();
  });

  it("rejects downloads above the size limit", async () => {
    mocks.downloadAppearanceImage.mockResolvedValue(
      new Blob([new Uint8Array(APPEARANCE_IMAGE_DOWNLOAD_MAX_BYTES + 1)]),
    );
    await expect(downloadAndImportAppearanceImage(sharedItem(ABC_SHA256))).rejects.toThrow(
      /too large/,
    );
    expect(mocks.addBackgroundLibraryImageBytes).not.toHaveBeenCalled();
  });

  it("refuses a look without a background image", async () => {
    await expect(
      downloadAndImportAppearanceImage({ code: "x", name: "X", backgroundImage: null }),
    ).rejects.toThrow();
    expect(mocks.downloadAppearanceImage).not.toHaveBeenCalled();
  });
});

describe("prepareAppearanceImageRenditions", () => {
  it("re-encodes full and thumbnail JPEGs within their edges, stepping quality down to fit", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(new Blob([new Uint8Array(16)], { type: "image/gif" }))),
    );
    const close = vi.fn();
    vi.stubGlobal(
      "createImageBitmap",
      vi.fn(async () => ({ width: 5120, height: 2560, close })),
    );
    const drawn: Array<{ width: number; height: number }> = [];
    const qualities: number[] = [];
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (
      this: HTMLCanvasElement,
    ) {
      return {
        drawImage: () => drawn.push({ width: this.width, height: this.height }),
      } as unknown as CanvasRenderingContext2D;
    });
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (
      this: HTMLCanvasElement,
      callback: BlobCallback,
      type?: string,
      quality?: number,
    ) {
      expect(type).toBe("image/jpeg");
      qualities.push(quality ?? 0);
      // The full rendition only fits once quality drops below its starting value.
      const full = this.width === 2560;
      const size =
        full && (quality ?? 1) >= APPEARANCE_IMAGE_FULL.quality
          ? APPEARANCE_IMAGE_FULL.maxBytes + 1
          : 64;
      callback(new Blob([new Uint8Array(size)], { type: "image/jpeg" }));
    });

    const result = await prepareAppearanceImageRenditions("http://asset.localhost/bg.gif");

    expect(drawn).toEqual([
      { width: 2560, height: 1280 },
      { width: 480, height: 240 },
    ]);
    expect(qualities[0]).toBe(APPEARANCE_IMAGE_FULL.quality);
    expect(qualities[1]).toBeLessThan(APPEARANCE_IMAGE_FULL.quality);
    expect(qualities[2]).toBe(APPEARANCE_IMAGE_THUMB.quality);
    expect(result.contentType).toBe("image/jpeg");
    expect(result.width).toBe(2560);
    expect(result.height).toBe(1280);
    expect(result.full.byteLength).toBe(64);
    expect(result.thumb.byteLength).toBe(64);
    expect(close).toHaveBeenCalledOnce();
  });
});

describe("useSharedAppearanceImageUrl", () => {
  it("shares one download between previews and revokes the URL after the last unmount", async () => {
    mocks.downloadAppearanceImage.mockResolvedValue(new Blob([encoder.encode("abc")]));
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:preview-1");
    const revokeObjectURL = vi.spyOn(URL, "revokeObjectURL").mockReturnValue(undefined);
    const item = sharedItem(ABC_SHA256);
    const seen: Array<string | null> = [];
    function Probe() {
      seen.push(useSharedAppearanceImageUrl(item, "thumb"));
      return null;
    }
    const container = document.createElement("div");
    const root = createRoot(container);
    await act(async () => {
      root.render(createElement("div", null, createElement(Probe), createElement(Probe)));
      await Promise.resolve();
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(mocks.downloadAppearanceImage).toHaveBeenCalledOnce();
    expect(mocks.downloadAppearanceImage).toHaveBeenCalledWith(
      { code: "blue_hour_1", version: ABC_SHA256, size: "thumb" },
      { timeoutMs: 45_000 },
    );
    expect(seen.at(-1)).toBe("blob:preview-1");
    expect(revokeObjectURL).not.toHaveBeenCalled();

    await act(async () => root.render(null));
    await act(async () => {
      await Promise.resolve();
    });
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:preview-1");
  });

  it("returns null without a background image", () => {
    const seen: Array<string | null> = [];
    function Probe() {
      seen.push(useSharedAppearanceImageUrl({ code: "x", backgroundImage: null }, "full"));
      return null;
    }
    const root = createRoot(document.createElement("div"));
    act(() => root.render(createElement(Probe)));
    expect(seen.every((value) => value === null)).toBe(true);
    expect(mocks.downloadAppearanceImage).not.toHaveBeenCalled();
    act(() => root.render(null));
  });
});
