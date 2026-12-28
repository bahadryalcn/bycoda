// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { rasterizeSquareLogo } from "./rasterizeSquareLogo";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function stubImage(behavior: { naturalWidth?: number; naturalHeight?: number; fail?: boolean }) {
  class FakeImage {
    crossOrigin = "";
    naturalWidth = behavior.naturalWidth ?? 256;
    naturalHeight = behavior.naturalHeight ?? 128;
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    set src(_value: string) {
      queueMicrotask(() => {
        if (behavior.fail) this.onerror?.();
        else this.onload?.();
      });
    }
  }
  vi.stubGlobal("Image", FakeImage);
}

describe("rasterizeSquareLogo", () => {
  it("center-crops into a square PNG of the requested size and honors maxLength", async () => {
    stubImage({ naturalWidth: 200, naturalHeight: 100 });
    const drawImage = vi.fn();
    const encoded = "data:image/png;base64,iVBORw0KGgoAAA==";
    const origCreate = document.createElement.bind(document);
    vi.spyOn(document, "createElement").mockImplementation(((tag: string) => {
      if (tag !== "canvas") return origCreate(tag);
      return {
        width: 0,
        height: 0,
        getContext: () => ({ drawImage }),
        toDataURL: () => encoded,
      } as unknown as HTMLCanvasElement;
    }) as typeof document.createElement);

    const png = await rasterizeSquareLogo("data:image/svg+xml;base64,PHN2Zy8+", {
      size: 128,
      maxLength: encoded.length,
    });
    expect(png).toBe(encoded);
    expect(drawImage).toHaveBeenCalledWith(expect.anything(), 50, 0, 100, 100, 0, 0, 128, 128);

    // Oversized PNG returns undefined so callers show fallback.
    expect(
      await rasterizeSquareLogo("data:image/svg+xml;base64,PHN2Zy8+", {
        size: 128,
        maxLength: encoded.length - 1,
      }),
    ).toBeUndefined();
  });

  it("returns undefined when the image fails to decode or has zero dimensions", async () => {
    stubImage({ fail: true });
    expect(await rasterizeSquareLogo("data:image/png;base64,broken")).toBeUndefined();

    stubImage({ naturalWidth: 0, naturalHeight: 0 });
    expect(await rasterizeSquareLogo("data:image/png;base64,empty")).toBeUndefined();
  });
});
