import { base64ImageBlob } from "./imageBlob";

/**
 * Decodes image bytes for a canvas export. The `blob:` URL is revoked once the image has loaded
 * or failed: WebKit keeps every `data:` URL an image has used until the app restarts.
 */
export async function loadBase64Image(
  { mime, base64 }: { mime: string; base64: string },
  failure: string,
): Promise<HTMLImageElement> {
  const url = URL.createObjectURL(base64ImageBlob(mime, base64));
  try {
    const image = new Image();
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error(failure));
      image.src = url;
    });
    return image;
  } finally {
    URL.revokeObjectURL(url);
  }
}
