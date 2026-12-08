import { MAX_INLINE_VISUAL_HTML_CHARS } from "../../../src/features/sessions/model/inlineVisual";
import { mcpRecord } from "../../../src/features/sessions/model/mcpApp";
import type { Rpc } from "./http-client";

const APP_MIME = /^text\/html\s*;\s*profile=(?:mcp-app|"mcp-app")$/i;
const MAX_APP_RESULT_BYTES = 1024 * 1024;

export function appResourceUri(tool: unknown): string | undefined {
  const meta = mcpRecord(mcpRecord(tool)?._meta);
  const uri = mcpRecord(meta?.ui)?.resourceUri ?? meta?.["ui/resourceUri"];
  if (typeof uri !== "string" || uri.length > 2048 || !/^ui:\/\/\S+$/.test(uri)) return;
  for (const char of uri) {
    if (char.charCodeAt(0) <= 0x1f) return;
  }
  return uri;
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
