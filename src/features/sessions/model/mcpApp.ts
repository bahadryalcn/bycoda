export const MCP_APP_CHANNEL = "bycoda-mcp-app";
export const MCP_APP_PROTOCOL = "2026-01-26";
export const MCP_APP_MESSAGE_LIMIT = 16_000;

export type McpAppData = {
  server: string;
  /** The tool whose result the view shows; absent on views stored before it was recorded. */
  tool?: string;
  sessionId: string;
  input: Record<string, unknown>;
  result: Record<string, unknown>;
};

export function mcpRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function readMcpAppData(value: unknown): McpAppData | undefined {
  const item = mcpRecord(value);
  const input = mcpRecord(item?.input);
  const result = mcpRecord(item?.result);
  if (!input || !result || typeof item?.server !== "string" || typeof item.sessionId !== "string")
    return;
  if (
    !item.server.trim() ||
    item.server.length > 100 ||
    !item.sessionId ||
    item.sessionId.length > 256
  )
    return;
  const tool = item.tool;
  if (tool !== undefined && (typeof tool !== "string" || !tool.trim() || tool.length > 200)) return;
  return {
    server: item.server,
    ...(tool === undefined ? {} : { tool }),
    sessionId: item.sessionId,
    input,
    result,
  };
}

export function mcpAppMessage(params: unknown): string | undefined {
  const item = mcpRecord(params);
  if (item?.role !== "user") return;
  const blocks = Array.isArray(item.content) ? item.content : [item.content];
  if (blocks.length === 0 || blocks.length > 16) return;
  const texts: string[] = [];
  let length = blocks.length - 1;
  for (const block of blocks) {
    const part = mcpRecord(block);
    if (part?.type !== "text" || typeof part.text !== "string" || part.text.includes("\0")) return;
    length += part.text.length;
    if (length > MCP_APP_MESSAGE_LIMIT) return;
    texts.push(part.text);
  }
  return texts.join("\n").trim() || undefined;
}
