import { vi } from "vitest";

/** Stand-in for `./imageBlob` that keeps the base64 readable: fixtures use plain words. */
export const readableImageBlob = {
  base64ImageBlob: (mime: string, base64: string) =>
    Object.assign(new Blob([base64], { type: mime }), { base64 }),
};

/**
 * Replaces object URLs with `blob:<n>#<base64>`, so a test can read which image is shown, and
 * returns the URLs that were created and not revoked yet.
 */
export function trackObjectUrls(): Set<string> {
  const held = new Set<string>();
  let count = 0;
  vi.spyOn(URL, "createObjectURL").mockImplementation((source) => {
    const url = `blob:${++count}#${(source as Blob & { base64?: string }).base64 ?? ""}`;
    held.add(url);
    return url;
  });
  vi.spyOn(URL, "revokeObjectURL").mockImplementation((url) => void held.delete(url));
  return held;
}

/** The image content behind a tracked URL; the same picture can have a new URL. */
export const shownImage = (image: Element | null | undefined) =>
  image?.getAttribute("src")?.split("#")[1];
