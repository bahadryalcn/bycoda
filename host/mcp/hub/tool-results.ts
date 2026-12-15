import { truncateGraphemes } from "../../../src/shared/lib/text/truncate";
import type { McpMedia } from "./tool-media";
import { planInputs, structuredPageBytes } from "./plan-cache";

export const MAX_RESULT_GRAPHEMES = 32_000;
const MAX_STRUCTURED_BYTES = 128 * 1024;
export type CallResult = {
  text: string;
  isError: boolean;
  /** Set locally when a dispatched write has no confirmed server reply. */
  outcomeUnknown?: boolean;
  truncated: boolean;
  structuredContent?: Record<string, unknown>;
  media?: McpMedia[];
  appView?: { html: string; result: Record<string, unknown> };
  /** Unsupported or oversized content parts that were not returned. */
  omittedParts: number;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

/** A tool reply within the text, structured-content and media caps; other parts are only counted. */
export function callResult(
  reply: Record<string, any>,
  content: unknown[],
  appView: CallResult["appView"],
  forPlan = false,
  media: McpMedia[] = [],
): CallResult {
  const texts = content.flatMap((part) =>
    isRecord(part) && part.type === "text" && typeof part.text === "string" ? [part.text] : [],
  );
  const full = texts.join("\n");
  const text = truncateGraphemes(full, MAX_RESULT_GRAPHEMES);
  const structured = isRecord(reply.structuredContent) ? reply.structuredContent : undefined;
  const json = structured && JSON.stringify(structured);
  const size = json ? Buffer.byteLength(json) : 0;
  const structuredContent = size <= MAX_STRUCTURED_BYTES ? structured : undefined;
  const result = {
    text,
    isError: reply.isError === true,
    truncated: text !== full || (structured !== undefined && !structuredContent),
    ...(structuredContent ? { structuredContent } : {}),
    ...(media.length ? { media } : {}),
    ...(appView ? { appView } : {}),
    omittedParts: content.length - texts.length - media.filter((item) => item.part).length,
  };
  if (forPlan && structuredContent) structuredPageBytes.set(result, size);
  if (forPlan && !result.isError && result.truncated && !structuredContent)
    planInputs.put([result], json ?? full);
  return result;
}

export const callFailure = (message: string): CallResult => ({
  text: truncateGraphemes(message, 300),
  isError: true,
  truncated: false,
  omittedParts: 0,
});
