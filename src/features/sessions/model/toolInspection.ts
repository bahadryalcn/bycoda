import { truncateCodeUnits } from "../../../shared/lib/text/truncate";
import type { ToolPreview } from "./session";
import { normalizeSearchSources } from "./searchSources";

/** Retained tool input, independent of the current file or Git working tree. */
export type ToolInspection = {
  kind: "diff" | "content" | "command";
  text: string;
  truncated?: boolean;
};

export const MAX_TOOL_INSPECTION_CHARS = 24_000;

export function retainToolInspection(kind: ToolInspection["kind"], text: string): ToolInspection {
  if (text.length <= MAX_TOOL_INSPECTION_CHARS) return { kind, text };
  return { kind, text: truncateCodeUnits(text, MAX_TOOL_INSPECTION_CHARS), truncated: true };
}

/** Validate history/remote payloads as well as newly captured provider data. */
export function boundedToolPreview(
  preview: ToolPreview | undefined,
  max = MAX_TOOL_INSPECTION_CHARS,
): ToolPreview | undefined {
  if (!preview) return preview;
  if (preview.sources !== undefined) {
    const sources = normalizeSearchSources(preview.sources);
    const { sources: _sources, ...others } = preview;
    return boundedInspection(sources.length ? { ...others, sources } : others, max);
  }
  return boundedInspection(preview, max);
}

function boundedInspection(preview: ToolPreview, max: number): ToolPreview {
  if (preview.inspection === undefined) return preview;
  const value = preview.inspection as unknown;
  const { inspection: _inspection, ...rest } = preview;
  if (!value || typeof value !== "object") return rest;
  const row = value as Record<string, unknown>;
  if (
    (row.kind !== "diff" && row.kind !== "content" && row.kind !== "command") ||
    typeof row.text !== "string"
  )
    return rest;
  return {
    ...rest,
    inspection: {
      kind: row.kind,
      text: truncateCodeUnits(row.text, max),
      ...(row.truncated === true || row.text.length > max ? { truncated: true } : {}),
    },
  };
}
