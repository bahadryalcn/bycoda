export type RasterizeSquareLogoOptions = {
  /** Square edge length in pixels (default 128). */
  size?: number;
  /** Maximum data URL character length; oversized output returns `undefined`. */
  maxLength?: number;
  /** Maximum milliseconds to wait for the image to decode (default 3000). */
  timeoutMs?: number;
};

/**
 * Draws an image source (asset URL or data URL, including SVG) center-cropped into a square PNG
 * data URL. Returns `undefined` when the image cannot be decoded, canvas is unavailable, or the
 * encoded PNG exceeds `maxLength`.
 */
export function rasterizeSquareLogo(
  src: string,
  { size = 128, maxLength, timeoutMs = 3000 }: RasterizeSquareLogoOptions = {},
): Promise<string | undefined> {
  if (!src || typeof Image === "undefined" || typeof document === "undefined") {
    return Promise.resolve(undefined);
  }
  return new Promise((resolve) => {
    const image = new Image();
    image.crossOrigin = "anonymous";
    let settled = false;
    const finish = (value?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      image.onload = null;
      image.onerror = null;
      resolve(value);
    };
    const timeout = setTimeout(() => finish(), timeoutMs);
    image.onload = () => {
      try {
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = size;
        const context = canvas.getContext("2d");
        if (!context || !image.naturalWidth || !image.naturalHeight) return finish();
        // Desktop and mobile logos use object-cover in a square identity slot.
        const crop = Math.min(image.naturalWidth, image.naturalHeight);
        context.drawImage(
          image,
          (image.naturalWidth - crop) / 2,
          (image.naturalHeight - crop) / 2,
          crop,
          crop,
          0,
          0,
          size,
          size,
        );
        const value = canvas.toDataURL("image/png");
        if (!value.startsWith("data:image/png;base64,")) return finish();
        finish(maxLength === undefined || value.length <= maxLength ? value : undefined);
      } catch {
        finish();
      }
    };
    image.onerror = () => finish();
    image.src = src;
  });
}
