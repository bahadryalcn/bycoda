const MAX_PAGES = 32;
const MAX_TOOLS = 4_096;
const MAX_BYTES = 4 * 1024 * 1024;

/** Collect one bounded, complete listing. Never cache a partial result as complete. */
export async function collectMcpTools(
  request: (params: { cursor?: string }) => Promise<unknown>,
): Promise<unknown[]> {
  const tools: unknown[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  let bytes = 0;
  for (let index = 0; index < MAX_PAGES; index += 1) {
    const response = (await request(cursor === undefined ? {} : { cursor })) as
      | { tools?: unknown; nextCursor?: unknown }
      | undefined;
    const page = response?.tools;
    if (!Array.isArray(page)) throw new Error("Invalid MCP tool list.");
    bytes += Buffer.byteLength(JSON.stringify(page));
    if (bytes > MAX_BYTES || tools.length + page.length > MAX_TOOLS)
      throw new Error("MCP tool list exceeds the discovery limit.");
    tools.push(...page);
    const next = response?.nextCursor;
    if (next === undefined) return tools;
    if (typeof next !== "string" || !next || next.length > 4_096 || seen.has(next))
      throw new Error("Invalid MCP tool list cursor.");
    seen.add(next);
    cursor = next;
  }
  throw new Error("MCP tool list exceeds the page limit.");
}
