const MAX_PAGES = 32;
const MAX_ITEMS = 4_096;
const MAX_BYTES = 4 * 1024 * 1024;

export type McpListKey = "tools" | "resources" | "resourceTemplates" | "prompts";

/** Collect one bounded, complete paginated MCP listing. Never cache a partial result as complete. */
export async function collectMcpList(
  key: McpListKey,
  label: string,
  request: (params: { cursor?: string }) => Promise<unknown>,
): Promise<unknown[]> {
  const items: unknown[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  let bytes = 0;
  for (let index = 0; index < MAX_PAGES; index += 1) {
    const response = (await request(cursor === undefined ? {} : { cursor })) as
      | Record<string, unknown>
      | undefined;
    const page = response?.[key];
    if (!Array.isArray(page)) throw new Error(`Invalid MCP ${label}.`);
    bytes += Buffer.byteLength(JSON.stringify(page));
    if (bytes > MAX_BYTES || items.length + page.length > MAX_ITEMS)
      throw new Error(`MCP ${label} exceeds the discovery limit.`);
    items.push(...page);
    const next = response?.nextCursor;
    if (next === undefined || next === null || next === "") return items;
    if (typeof next !== "string" || next.length > 4_096 || seen.has(next))
      throw new Error(`Invalid MCP ${label} cursor.`);
    seen.add(next);
    cursor = next;
  }
  throw new Error(`MCP ${label} exceeds the page limit.`);
}

/** Collect one bounded, complete tool listing. Never cache a partial result as complete. */
export async function collectMcpTools(
  request: (params: { cursor?: string }) => Promise<unknown>,
): Promise<unknown[]> {
  return await collectMcpList("tools", "tool list", request);
}
