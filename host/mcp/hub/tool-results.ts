import { truncateGraphemes } from "../../../src/shared/lib/text/truncate";

export const MAX_RESULT_GRAPHEMES = 32_000;
const MAX_STRUCTURED_BYTES = 128 * 1024;
const MAX_IMAGE_BASE64_BYTES = 512 * 1024;

type McpResultImage = { type: "image"; data: string; mimeType: "image/png" | "image/jpeg" };

export type CallResult = {
  text: string;
  isError: boolean;
  truncated: boolean;
  structuredContent?: Record<string, unknown>;
  images?: McpResultImage[];
  appView?: { html: string; result: Record<string, unknown> };
  /** Unsupported or oversized content parts that were not returned. */
  omittedParts: number;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

function resultImage(part: Record<string, unknown>, budget: number): McpResultImage | undefined {
  const { mimeType, data } = part;
  if (part.type !== "image" || typeof data !== "string" || data.length > budget) return;
  if (mimeType !== "image/png" && mimeType !== "image/jpeg") return;
  if (data.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return;
  if (!data.startsWith(mimeType === "image/png" ? "iVBORw0KGgo" : "/9j/")) return;
  return { type: "image", data, mimeType };
}

/** A tool reply within the text, structured-content and image caps; other parts are only counted. */
export function callResult(
  reply: Record<string, any>,
  content: unknown[],
  appView: CallResult["appView"],
): CallResult {
  const texts = content.flatMap((part) =>
    isRecord(part) && part.type === "text" && typeof part.text === "string" ? [part.text] : [],
  );
  const full = texts.join("\n");
  const text = truncateGraphemes(full, MAX_RESULT_GRAPHEMES);
  let imageBudget = MAX_IMAGE_BASE64_BYTES;
  const images: McpResultImage[] = [];
  for (const part of content) {
    const image = isRecord(part) ? resultImage(part, imageBudget) : undefined;
    if (!image) continue;
    imageBudget -= image.data.length;
    images.push(image);
  }
  const structured = isRecord(reply.structuredContent) ? reply.structuredContent : undefined;
  const structuredContent =
    structured && Buffer.byteLength(JSON.stringify(structured)) <= MAX_STRUCTURED_BYTES
      ? structured
      : undefined;
  return {
    text,
    isError: reply.isError === true,
    truncated: text !== full || (structured !== undefined && !structuredContent),
    ...(structuredContent ? { structuredContent } : {}),
    ...(images.length ? { images } : {}),
    ...(appView ? { appView } : {}),
    omittedParts: content.length - texts.length - images.length,
  };
}

export const callFailure = (message: string): CallResult => ({
  text: truncateGraphemes(message, 300),
  isError: true,
  truncated: false,
  omittedParts: 0,
});
