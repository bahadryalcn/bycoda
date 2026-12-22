import { decodeBase64 } from "./base64";

/** Image bytes as a Blob. Malformed base64 gives an empty one: a broken image, not a crash. */
export function base64ImageBlob(mime: string, base64: string): Blob {
  try {
    return new Blob([decodeBase64(base64)], { type: mime });
  } catch {
    return new Blob([], { type: mime });
  }
}
