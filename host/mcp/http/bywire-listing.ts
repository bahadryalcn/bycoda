import type { ManagedTool } from "../../conversation/tool-management";
import { formatSchemaAsTypeScript } from "../../conversation/tool-schema-signature";
import { OBSERVED_DEPTH } from "../hub/observed-outputs";
import { BYWIRE_STANDALONE_INSTRUCTIONS } from "../../../src/shared/model/bycoda-tool-guidance";

/** Claude Code cuts server instructions at 2,048 characters. */
const MAX_INSTRUCTION_CHARS = 2_000;
const MAX_TYPE_CHARS = 400;
const NAME = /^[\w.-]{1,100}$/;
const LITERAL = /^[\w.:/-]{0,40}$/;
const FIELD = /^[A-Za-z_$][\w$-]{0,39}$/;

const USAGE =
  "Use bywire for MCP tools, resources, prompts and cross-server queries. Query in English. Code gets the rows of every page as one array, already unwrapped, so omit #path: {call:'srv/tool',arguments:{...},code:'rows=>rows.length'} or, to join, {reads:{a:'srv/x',b:'srv/y'},code:'m=>m.a().length+m.b().length'}. One read per row: {reads:{list:'srv/list',get:'srv/get'},code:'m=>m.list().map(r=>m.get({id:r.id})[0])'}. The tools below need no search or describe. allRowsRead in a reply: no page is missing. =>type is the raw reply (names only when long): of =>{items:[]} code gets the items; without it sample limit:1 first.";

/**
 * A type for the instructions. Unlike a discovery reply they are not marked as untrusted data, so
 * they carry names and types only: no description, and nothing with free text in a key or literal.
 */
function plainType(schema: unknown) {
  const text = formatSchemaAsTypeScript(schema, { maxDepth: OBSERVED_DEPTH });
  const literals = text.match(/"(?:[^"\\]|\\.)*"/g) ?? [];
  if (literals.some((literal) => !LITERAL.test(literal.slice(1, -1)))) return undefined;
  const short = text.replaceAll("{ ", "{").replaceAll(" }", "}").replaceAll(": ", ":");
  return short.length <= MAX_TYPE_CHARS ? short.replaceAll("; ", ";") : undefined;
}

/** Field names of a reply whose types are too long to list: `{coins:{id,name,price}[]}`. */
function fieldNames(schema: unknown, depth: number): string {
  if (!schema || typeof schema !== "object") return "";
  const { properties, items, anyOf } = schema as {
    properties?: Record<string, unknown>;
    items?: unknown;
    anyOf?: unknown[];
  };
  if (items) return fieldNames(items, depth) + "[]";
  if (Array.isArray(anyOf))
    return anyOf.map((entry) => fieldNames(entry, depth)).find(Boolean) ?? "";
  if (!properties || !depth) return "";
  const names = Object.keys(properties);
  // A key that is not a plain name could carry instructions, or belongs to the data.
  if (!names.length || names.some((name) => !FIELD.test(name))) return "";
  return `{${names
    .map((name) => {
      const inner = fieldNames(properties[name], depth - 1);
      return inner ? `${name}:${inner}` : name;
    })
    .join(",")}}`;
}

function shortFields(schema: unknown) {
  for (let depth = 4; depth > 0; depth--) {
    const text = fieldNames(schema, depth);
    if (text.startsWith("{") && text.length <= MAX_TYPE_CHARS) return text;
  }
  return undefined;
}

type Line = { name: string; full: string; used: boolean; write: boolean };

const WRITES =
  "A tool with requestId? counts as a write: {call:'srv/tool',arguments:{...}} without code or other query fields. Send your own requestId to retry it safely.";

function toolLine(tool: ManagedTool): Line {
  const input = plainType(tool.inputSchema);
  if (tool.authorization.legacyScope !== "read") {
    // Part of the signature: a model copies a mark on the name into the call.
    const name = `${tool.external!.tool}(..,requestId?)`;
    const full =
      input === undefined
        ? name
        : `${tool.external!.tool}(${input === "{}" ? "" : `${input},`}requestId?)`;
    return { name, full, used: false, write: true };
  }
  const name = tool.external!.tool;
  const declared = tool.outputSchema && Object.keys(tool.outputSchema).length > 0;
  const schema = declared ? tool.outputSchema : tool.observedOutput;
  const output = schema && (plainType(schema) ?? shortFields(schema));
  return {
    name,
    full:
      input === undefined
        ? name
        : `${name}(${input === "{}" ? "" : input})${output ? `=>${output}` : ""}`,
    used: !!tool.observedOutput,
    write: false,
  };
}

/**
 * Server instructions of `/mcp/bywire` and of a bycoda session with the indexed MCP tools, so a
 * query needs no discovery call first: one such call costs more than this text. The listing changes
 * as the Host sees more replies. It must stay out of the tool description: clients put tools at the
 * start of the prompt, where a change discards their cache. Undefined when there is nothing to list.
 */
export function bywireListing(
  tools: readonly ManagedTool[],
  connections: readonly { name: string; indexed?: boolean; withheldTools?: number }[],
) {
  const servers = new Map<string, Line[]>();
  let hidden = 0;
  for (const tool of tools) {
    if (!tool.external) continue;
    const { server, tool: name } = tool.external;
    if (!NAME.test(server) || !NAME.test(name)) {
      hidden++;
      continue;
    }
    const lines = servers.get(server) ?? [];
    lines.push(toolLine(tool));
    servers.set(server, lines);
  }
  const cold = connections
    .filter(({ name, indexed }) => indexed === false && NAME.test(name))
    .map(({ name }) => name);
  if (!servers.size) return undefined;
  const withheld = connections
    .filter(({ name, withheldTools }) => withheldTools && !servers.has(name) && NAME.test(name))
    .slice(0, 5)
    .map(({ name }) => name);
  type Entry = { name: string; text: string; write: boolean };
  const shown = new Map<string, Entry[]>();
  const render = () =>
    [
      USAGE,
      ...([...shown.values()].some((lines) => lines.some((l) => l.write)) ? [WRITES] : []),
      ...[...shown].map(([server, lines]) => `${server}/ ${lines.map((l) => l.text).join(" ")}`),
      ...(hidden ? [`+${hidden} more: bywire({search:'...'}).`] : []),
      ...(cold.length
        ? [`Not indexed, bywire({describe:'server'}) first: ${cold.join(", ")}`]
        : []),
      ...(withheld.length
        ? [`No tool here is declared read-only, so none can be called: ${withheld.join(", ")}`]
        : []),
    ].join("\n");
  // Tools used before come with their types, then every name: a tool the model does not know about
  // costs it a whole discovery round. What is left goes to the types of the other tools.
  while (cold.length && render().length > MAX_INSTRUCTION_CHARS / 2) cold.pop();
  const all = [...servers]
    .flatMap(([server, lines]) => lines.map((line) => ({ server, line })))
    .sort(
      (a, b) =>
        Number(b.line.used) - Number(a.line.used) || Number(a.line.write) - Number(b.line.write),
    );
  hidden += all.length;
  const kept: { entry: Entry; line: Line }[] = [];
  for (const { server, line } of all) {
    const list = shown.get(server) ?? [];
    const entry = {
      name: line.name,
      text: line.used ? line.full : line.name,
      write: line.write,
    };
    list.push(entry);
    shown.set(server, list);
    if (line.used && render().length > MAX_INSTRUCTION_CHARS * 0.7) entry.text = line.name;
    hidden--;
    if (render().length <= MAX_INSTRUCTION_CHARS) {
      kept.push({ entry, line });
      continue;
    }
    list.pop();
    if (!list.length) shown.delete(server);
    hidden++;
  }
  for (const { entry, line } of kept) {
    const before = entry.text;
    entry.text = line.full;
    if (render().length > MAX_INSTRUCTION_CHARS) entry.text = before;
  }
  return render();
}

/** The listing, or how to discover tools for a client that has no other guidance. */
export const bywireInstructions = (...listed: Parameters<typeof bywireListing>) =>
  bywireListing(...listed) ?? BYWIRE_STANDALONE_INSTRUCTIONS;
