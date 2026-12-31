import { truncateGraphemes } from "../../../shared/lib/text/truncate";

const MAX_IMAGE_DATA = 6_000_000;
const SMALL_VALUE = 240;
const SMALL_TOTAL = 2_000;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
export const IMAGE_DELIVERED = "[image delivered to you as a separate image message]";
export const IMAGE_OMITTED = "[image omitted]";
export const IMAGE_UNSUPPORTED = "This voice provider cannot inspect images.";
const IMAGE_TOO_LARGE =
  "The image was too large to return. Repeat with a smaller image size, such as max_size when the tool offers it.";
const IMAGE_UNREADABLE = "Only valid PNG or JPEG images can be inspected.";
const PARTS_NOT_RECEIVED =
  "Some content was not received because it was unsupported, malformed or too large. No image was seen.";
/** Binary that a server put in its text or structured content; ordinary words and IDs are shorter. */
const LONG_BASE64 = /(?:data:[\w.+/-]+;base64,)?[A-Za-z0-9+/]{1024,}={0,2}/g;

type Receipt = { accepted: boolean; error?: string };
export type VoiceImagePort = (dataUrl: string) => Receipt | Promise<Receipt>;
type Port = VoiceImagePort | undefined;
type Rec = Record<string, unknown>;

const record = (value: unknown): value is Rec =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function isImage(value: unknown): value is Rec & { mimeType: string; data: string } {
  return (
    record(value) &&
    (value.mimeType === "image/png" || value.mimeType === "image/jpeg") &&
    typeof value.data === "string" &&
    value.data.length > 0 &&
    value.data.length <= MAX_IMAGE_DATA &&
    BASE64.test(value.data)
  );
}

/**
 * An external MCP result as the Host returns it: `data.media` holds validated parts with their
 * metadata. One image goes to the port; the model reads metadata only, as `data.attachments`.
 */
async function deliverExternalImages(result: Rec, data: Rec, image: Port): Promise<Rec> {
  const { media, ...rest } = data;
  const items = Array.isArray(media) ? media.filter(record) : [];
  const chosen = items.find((item) => isImage(item.part));
  const part = chosen?.part as { mimeType: string; data: string } | undefined;
  const sent = part && (await image?.(`data:${part.mimeType};base64,${part.data}`));
  const delivered = sent?.accepted === true;
  const isImageItem = (item: Rec) =>
    [item.part, item.info].some((v) => record(v) && v.type === "image");
  let error: string | undefined;
  if (part) error = sent?.error ?? IMAGE_UNSUPPORTED;
  else if (items.some((item) => isImageItem(item) && !item.part)) error = IMAGE_TOO_LARGE;
  else if (items.some(isImageItem)) error = IMAGE_UNREADABLE;
  else if (Number(rest.omittedParts) > 0) error = PARTS_NOT_RECEIVED;
  const attachments = items.map((item) => ({
    ...(record(item.info) ? item.info : {}),
    delivered: delivered && item === chosen,
  }));
  const out: Rec = {
    ...result,
    ...(delivered || error ? { imageDelivered: delivered } : {}),
    ...(!delivered && error ? { imageError: error } : {}),
    data: { ...rest, ...(items.length ? { attachments } : {}) },
  };
  return JSON.parse(JSON.stringify(out), (_key, value: unknown) =>
    typeof value === "string" ? value.replace(LONG_BASE64, "[binary omitted]") : value,
  ) as Rec;
}

/**
 * Hands the first screenshot or browser frame in a tool result to the image port and
 * removes every raw base64 payload from the result the model reads as text.
 */
export async function deliverToolImages(result: unknown, image: Port): Promise<unknown> {
  if (!record(result)) return result;
  if (result.untrusted === true && result.source === "mcp-server" && record(result.data))
    return deliverExternalImages(result, result.data, image);
  const top = isImage(result);
  const nested = isImage(result.screenshot);
  if (!top && !nested) return result;
  const holder = top ? result : (result.screenshot as Rec & { mimeType: string; data: string });
  const sent = await image?.(`data:${holder.mimeType};base64,${holder.data}`);
  const delivered = sent?.accepted === true;
  const marker = delivered ? IMAGE_DELIVERED : IMAGE_OMITTED;
  const out: Rec = {
    ...result,
    imageDelivered: delivered,
    ...(delivered ? {} : { imageError: sent?.error ?? IMAGE_UNSUPPORTED }),
  };
  if (top) out.data = marker;
  // Only one image per call is delivered; any other payload is dropped, never left as text.
  if (nested)
    out.screenshot = { ...(result.screenshot as Rec), data: top ? IMAGE_OMITTED : marker };
  return out;
}

/** Keeps oversized output valid JSON: small top-level facts stay, the rest is a preview. */
export function boundToolOutput(serialized: string, max: number, previewMax = 8_000): string {
  if (serialized.length <= max) return serialized;
  const next = "Request a filtered page or bounded detail. Omitted data is unknown.";
  let kept: Rec = {};
  let rest: unknown = serialized;
  try {
    const parsed: unknown = JSON.parse(serialized);
    if (record(parsed)) {
      let total = 0;
      const large: Rec = {};
      for (const [key, value] of Object.entries(parsed)) {
        const size = JSON.stringify(value)?.length ?? 0;
        if (
          size <= SMALL_VALUE &&
          total + size <= SMALL_TOTAL &&
          !["truncated", "originalLength", "preview", "next"].includes(key)
        ) {
          kept[key] = value;
          total += size;
        } else large[key] = value;
      }
      rest = large;
    }
  } catch {
    kept = {};
  }
  const preview = truncateGraphemes(
    typeof rest === "string" ? rest : JSON.stringify(rest),
    previewMax,
  );
  return JSON.stringify({
    ...kept,
    truncated: true,
    originalLength: serialized.length,
    preview,
    next,
  });
}
