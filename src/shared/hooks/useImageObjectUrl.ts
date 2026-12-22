import { useLayoutEffect, useState } from "react";
import { base64ImageBlob } from "../lib/imageBlob";

/**
 * A `blob:` URL for an image that is replaced often, such as a live frame. WebKit keeps every
 * `data:` URL an `<img>` has shown, so a preview that changes its source grows the WebView by the
 * size of each frame. The URL is revoked when the image changes, unmounts or its panel is hidden;
 * a panel shown again gets a new one.
 *
 * The previous URL stays in place until the next one commits, before paint, so the picture on
 * screen is not cleared between frames.
 */
export function useImageObjectUrl(
  image: { mime: string; base64: string } | undefined,
): string | undefined {
  const mime = image?.mime;
  const base64 = image?.base64;
  const [url, setUrl] = useState<string>();
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- holds the shown image's object URL, a browser resource that stays allocated until it is revoked
  useLayoutEffect(() => {
    if (mime === undefined || base64 === undefined) {
      setUrl(undefined);
      return;
    }
    const next = URL.createObjectURL(base64ImageBlob(mime, base64));
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [mime, base64]);
  return url;
}
