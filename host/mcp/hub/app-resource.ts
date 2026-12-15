import { MAX_INLINE_VISUAL_HTML_CHARS } from "../../../src/features/sessions/model/inlineVisual";
import { mcpRecord } from "../../../src/features/sessions/model/mcpApp";
import type { Rpc } from "./http-client";
import type { CallResult } from "./tool-results";

const APP_MIME = /^text\/html\s*;\s*profile=(?:mcp-app|"mcp-app")$/i;
const MAX_APP_RESULT_BYTES = 1024 * 1024;
/** A view may read its own HTML again, which is up to 512,000 characters before encoding. */
export const MAX_APP_RESOURCE_BYTES = 2 * 1024 * 1024;

/** A `ui://` URI without whitespace or control characters; anything else is undefined. */
export function appUiUri(uri: unknown): string | undefined {
  if (typeof uri !== "string" || uri.length > 2048 || !/^ui:\/\/\S+$/.test(uri)) return;
  for (const char of uri) {
    if (char.charCodeAt(0) <= 0x1f) return;
  }
  return uri;
}

export function appResourceUri(tool: unknown): string | undefined {
  const meta = mcpRecord(mcpRecord(tool)?._meta);
  return appUiUri(mcpRecord(meta?.ui)?.resourceUri ?? meta?.["ui/resourceUri"]);
}

/** MCP Apps `_meta.ui.visibility`: absent means the model and the app both see the tool. */
export function visibleToApp(tool: unknown): boolean {
  const visibility = mcpRecord(mcpRecord(mcpRecord(tool)?._meta)?.ui)?.visibility;
  return visibility === undefined || (Array.isArray(visibility) && visibility.includes("app"));
}

/** A capped gateway result in the `tools/call` shape an app view expects. */
export function appToolResult(result: Omit<CallResult, "appView">): Record<string, unknown> {
  return {
    content: [
      ...(result.text ? [{ type: "text", text: result.text }] : []),
      ...(result.media?.flatMap((item) => item.part ?? []) ?? []),
    ],
    ...(result.structuredContent ? { structuredContent: result.structuredContent } : {}),
    ...(result.isError ? { isError: true } : {}),
  };
}

/**
 * The `ui://` contents of a `resources/read` reply, with only the fields a view reads. Anything
 * over the cap is refused instead of cut, since a cut document or blob is not usable.
 */
export function appResourceResult(result: unknown): { contents: Record<string, unknown>[] } {
  const contents = mcpRecord(result)?.contents;
  const kept: Record<string, unknown>[] = [];
  for (const entry of Array.isArray(contents) ? contents : []) {
    const item = mcpRecord(entry);
    const uri = appUiUri(item?.uri);
    if (!item || !uri) continue;
    const text = typeof item.text === "string" ? item.text : undefined;
    const blob = text === undefined && typeof item.blob === "string" ? item.blob : undefined;
    if (text === undefined && blob === undefined) continue;
    const meta = mcpRecord(item._meta);
    kept.push({
      uri,
      ...(typeof item.mimeType === "string" && item.mimeType.length <= 200
        ? { mimeType: item.mimeType }
        : {}),
      ...(text === undefined ? { blob } : { text }),
      ...(meta ? { _meta: meta } : {}),
    });
  }
  const value = { contents: kept };
  if (Buffer.byteLength(JSON.stringify(value)) > MAX_APP_RESOURCE_BYTES)
    throw new Error("MCP app resource is too large.");
  return value;
}

/** Only the exact resource declared by the called tool can supply its HTML. */
export function appResourceHtml(result: unknown, uri: string): string | undefined {
  const contents = mcpRecord(result)?.contents;
  if (!Array.isArray(contents)) return;
  const resource = contents
    .map(mcpRecord)
    .find(
      (item) =>
        item?.uri === uri && typeof item.mimeType === "string" && APP_MIME.test(item.mimeType),
    );
  if (!resource) return;
  let html = typeof resource.text === "string" ? resource.text : undefined;
  if (html === undefined && typeof resource.blob === "string") {
    const blob = resource.blob;
    if (
      blob.length > MAX_INLINE_VISUAL_HTML_CHARS * 2 ||
      blob.length % 4 !== 0 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(blob)
    )
      return;
    try {
      html = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(blob, "base64"));
    } catch {
      return;
    }
  }
  if (!html?.trim() || html.length > MAX_INLINE_VISUAL_HTML_CHARS || html.includes("\0")) return;
  return html;
}

/** The view a called tool declares, read over that tool's connection; a large result gets none. */
export async function readAppView(
  tool: unknown,
  result: Record<string, unknown>,
  connect: () => Rpc | Promise<Rpc>,
): Promise<{ html: string; result: Record<string, unknown> } | undefined> {
  const uri = appResourceUri(tool);
  if (!uri || Buffer.byteLength(JSON.stringify(result)) > MAX_APP_RESULT_BYTES) return;
  const rpc = await connect();
  try {
    const html = appResourceHtml(await rpc("resources/read", { uri }), uri);
    return html ? { html, result } : undefined;
  } finally {
    await rpc.close?.();
  }
}
