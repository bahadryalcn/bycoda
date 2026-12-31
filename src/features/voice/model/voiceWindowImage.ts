import { loadBase64Image } from "../../../shared/lib/loadBase64Image";
import {
  VOICE_WINDOW_MAX_IMAGE,
  type VoiceWindowImage,
} from "../../../shared/model/host-contracts/voice-window";
import { themePalette } from "../../../shared/theme/palette";

export type ImageReceipt = { accepted: boolean; error?: string };

/** Models look at about this size anyway; a larger picture only takes longer. */
const MAX_EDGE = 2_048;
const MAX_PIXELS = 64 * 1024 * 1024;
const UNREADABLE = "The picture could not be read or made small enough. It was not seen.";

async function fit(mimeType: string, data: string): Promise<VoiceWindowImage | undefined> {
  if (
    (mimeType === "image/png" || mimeType === "image/jpeg") &&
    data.length <= VOICE_WINDOW_MAX_IMAGE
  )
    return { mimeType, data };
  const source = await loadBase64Image({ mime: mimeType, base64: data }, UNREADABLE);
  const { naturalWidth: width, naturalHeight: height } = source;
  if (!width || !height || width * height > MAX_PIXELS) return undefined;
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d");
  if (!context) return undefined;
  let scale = Math.min(1, MAX_EDGE / Math.max(width, height));
  for (let attempt = 0; attempt < 5; attempt++, scale *= 0.7) {
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    // JPEG has no transparency: without this it turns black, and dark text on it unreadable.
    context.fillStyle = themePalette.canvasPureLight;
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(source, 0, 0, canvas.width, canvas.height);
    const jpeg = canvas.toDataURL("image/jpeg", 0.86).split(",")[1];
    if (jpeg && jpeg.length <= VOICE_WINDOW_MAX_IMAGE)
      return { mimeType: "image/jpeg", data: jpeg };
  }
  return undefined;
}

/** The one picture that goes with the answer of a window call. The last one wins. */
export function windowImageSlot() {
  let image: VoiceWindowImage | undefined;
  return {
    get image() {
      return image;
    },
    async attach(dataUrl: string): Promise<ImageReceipt> {
      const match = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/]+={0,2})$/.exec(
        dataUrl,
      );
      const fitted = match && (await fit(match[1], match[2]).catch(() => undefined));
      if (!fitted) return { accepted: false, error: UNREADABLE };
      image = fitted;
      return { accepted: true };
    },
  };
}
