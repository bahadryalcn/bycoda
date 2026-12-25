import { BYWIRE_LABEL } from "../../../src/shared/model/bycoda-tool-guidance";
import { searchManagedTools, type ManagedTool } from "../../conversation/tool-management";
import { formatSchemaAsTypeScript } from "../../conversation/tool-schema-signature";
import { rankConnectionName } from "../../conversation/tool-search";
import { OBSERVED_DEPTH } from "../hub/observed-outputs";
import { serverNameCore, similarServerHint } from "../hub/mcp-primitives";

const MAX_TYPE_CHARS = 8_000;
const MAX_TOP_TOOL_CHARS = 1_500;
const MAX_TOOL_CHARS = 700;

// Without a declared output a model tends to page raw rows into its context and count them itself.
const QUERY_HINT =
  "Count, sum, rank or join with code, groupBy, max or min: they read every page. Code gets the row array itself, already unwrapped: rows=>rows.filter(r=>r.ok).length. With reads, call each alias: m=>m.a().length+m.b().length. One read per row: m=>m.list().map(r=>m.get({id:r.id})[0]).";
const SAMPLE_HINT =
  " A tool without output or seenOutput has unknown fields, so sample one row with limit:1 before writing code.";
const SEEN_HINT =
  " seenOutput is the raw reply of an earlier read: write the query from it without sampling.";

type Connection = Record<string, unknown> & { id: string; name: string };
type Page = Record<string, unknown> & {
  tools: { id: string; summary?: string }[];
  total: number;
  families?: Record<string, unknown>;
};

function compactConnection({
  id: _id,
  indexed: _indexed,
  toolCount,
  withheldTools,
  ...entry
}: Connection) {
  return {
    ...entry,
    ...(toolCount ? { toolCount } : {}),
    ...(withheldTools ? { withheld: withheldReason(Number(withheldTools)) } : {}),
  };
}

const withheldReason = (count: number) =>
  `The server does not declare ${count} of its tools read-only, so they cannot be called through this read-only access. Tell the user instead of trying another way: the owner can choose them under Read-only tools in Bycoda Settings > MCP.`;

type Listed = { name: string; indexed?: boolean; withheldTools?: number };

export const bywireUnavailable = () => new Error(`${BYWIRE_LABEL} is unavailable in this session.`);

/** Why a tool is missing, so the caller does not look for a way around it. */
export function unknownToolMessage(connections: readonly Listed[], server: string) {
  const withheld = connections.find(({ name }) => name === server)?.withheldTools;
  const names = connections.map(({ name }) => name);
  return withheld
    ? `Unknown or unavailable MCP tool. ${withheldReason(withheld)}`
    : `Unknown or unavailable MCP tool.${similarServerHint(names, server)} Call bywire({}) or bywire({"describe":"<server>"}) first.`;
}

/** A server started with the session has its own tools there, so `bywire` does not offer it twice. */
export const attachedServerMessage = (server: string) =>
  `"${server}" is attached to this session. Call its own tool directly.`;

/** Whether a search names this server: "Hugging Face models" names `bycoda-huggingface-1a2b3c4d5e6f`. */
export function namesConnection(query: string, name: string) {
  const core = serverNameCore(name);
  const words = query.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  return (
    core.length > 2 &&
    words.some((word, i) => word === core || word + (words[i + 1] ?? "") === core)
  );
}

/** Connections with withheld tools that a search asks for. */
export function withheldConnections(connections: readonly Listed[], query: string | undefined) {
  const entries = connections
    .filter(({ name, withheldTools }) => withheldTools && (!query || namesConnection(query, name)))
    .slice(0, 10)
    .map(({ name, withheldTools }) => ({ name, reason: withheldReason(withheldTools!) }));
  return entries.length ? { withheldConnections: entries } : {};
}

type Connected = { id: string; name: string; indexed: boolean; error?: string };

/** Connections without a tool list yet, those a search names first, and the ones that failed. */
export function coldConnections<T extends Connected>(connections: readonly T[], query = "") {
  const cold = connections
    .filter((entry) => !entry.indexed && !entry.error)
    .sort((a, b) => rankConnectionName(b.name, query) - rankConnectionName(a.name, query));
  const shown = cold.slice(0, query ? 10 : 100);
  return {
    unindexedConnections: shown,
    ...(cold.length > shown.length ? { moreUnindexed: cold.length - shown.length } : {}),
    ...(cold.length ? { index: 'Pass {"describe":"<server>"} to index a connection.' } : {}),
    connectionErrors: connections
      .filter((entry) => entry.error)
      .map(({ id, name, error }) => ({ id, name, error })),
  };
}

/**
 * What a search of bycoda's own tools adds when MCP servers fit it too: the `bywire` arguments that
 * continue there. An overview names the servers.
 */
export function bywirePointer(
  tools: readonly ManagedTool[],
  connections: readonly Connected[],
  query: string | undefined,
) {
  const names = connections.filter(({ error }) => !error);
  if (!query)
    return names.length ? { bywire: { describe: names.slice(0, 20).map(({ name }) => name) } } : {};
  const byId = new Map(tools.map((tool) => [tool.id, tool.external!]));
  const call = searchManagedTools(tools, { query, limit: 4 }).tools.map(({ id }) => {
    const { server, tool } = byId.get(id)!;
    return `${server}/${tool}`;
  });
  const describe = names
    .filter(({ name, indexed }) => !indexed && namesConnection(query, name))
    .slice(0, 4)
    .map(({ name }) => name);
  return call.length || describe.length
    ? {
        bywire: {
          ...(call.length ? { call } : {}),
          ...(describe.length ? { describe } : {}),
        },
      }
    : {};
}

const isEmpty = (value: unknown) =>
  value === null ||
  (typeof value === "object" && !Array.isArray(value) && !Object.keys(value as object).length) ||
  (Array.isArray(value) && !value.length);

/**
 * Discovery reply for `bywire`: one callable reference per tool with its input and output types.
 * The catalog's IDs, families, effects and capability fields only serve the bycoda tool hub.
 */
export function compactBywireDiscovery(page: Page, catalog: readonly ManagedTool[]) {
  const byId = new Map(catalog.map((entry) => [entry.id, entry]));
  let remaining = MAX_TYPE_CHARS;
  let unknownOutput = false;
  let seenOutput = false;
  const types = (schema: unknown, max: number, includeDescriptions: boolean) => {
    const text = formatSchemaAsTypeScript(schema, {
      includeDescriptions,
      maxDepth: OBSERVED_DEPTH,
      maxChars: Math.max(40, Math.min(max, remaining)),
    });
    remaining -= text.length;
    return text;
  };
  const tools = page.tools.flatMap(({ id, summary }, i) => {
    const entry = byId.get(id);
    if (!entry?.external) return [];
    const read = entry.authorization.legacyScope === "read";
    const max = i ? MAX_TOOL_CHARS : MAX_TOP_TOOL_CHARS;
    const input = types(entry.inputSchema, max, true);
    const output =
      entry.outputSchema && Object.keys(entry.outputSchema).length
        ? types(entry.outputSchema, max, false)
        : undefined;
    const seen =
      !output && entry.observedOutput ? types(entry.observedOutput, max, false) : undefined;
    if (seen) seenOutput = true;
    else if (read && !output) unknownOutput = true;
    return [
      {
        tool: `${entry.external.server}/${entry.external.tool}`,
        ...(read ? {} : { write: true }),
        ...(summary ? { summary } : {}),
        ...(input === "{}" ? {} : { input }),
        ...(output ? { output } : {}),
        ...(seen ? { seenOutput: seen } : {}),
        // The full types of a shortened tool need one describe call.
        ...(input.endsWith("...") || output?.endsWith("...") ? { shortened: true } : {}),
      },
    ];
  });
  const {
    revision: _revision,
    total,
    tools: _tools,
    indexedConnection,
    unindexedConnections,
    connectionErrors,
    ...rest
  } = page;
  const compact = {
    ...(indexedConnection
      ? { indexedConnection: compactConnection(indexedConnection as Connection) }
      : {}),
    ...(total > tools.length ? { total } : {}),
    tools,
    ...(unknownOutput || seenOutput
      ? {
          hint: QUERY_HINT + (seenOutput ? SEEN_HINT : "") + (unknownOutput ? SAMPLE_HINT : ""),
        }
      : {}),
    ...rest,
    unindexedConnections: ((unindexedConnections ?? []) as Connection[]).map(compactConnection),
    connectionErrors: ((connectionErrors ?? []) as Connection[]).map(compactConnection),
  };
  return Object.fromEntries(
    Object.entries(compact).filter(([key, value]) => key === "tools" || !isEmpty(value)),
  );
}
