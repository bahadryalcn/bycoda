import type { ManagedTool } from "../../conversation/tool-management";
import { formatSchemaAsTypeScript } from "../../conversation/tool-schema-signature";
import { OBSERVED_DEPTH } from "../hub/observed-outputs";
import { BYFUSE_STANDALONE_INSTRUCTIONS } from "../../../src/shared/model/bycoda-tool-guidance";

/** Claude Code cuts server instructions at 2,048 characters. */
const MAX_INSTRUCTION_CHARS = 2_000;
/** A session pays for this text on every turn, whether or not it queries MCP. */
const MAX_SESSION_CHARS = 1_200;
const MAX_TYPE_CHARS = 400;
const NAME = /^[\w.-]{1,100}$/;
const LITERAL = /^[\w.:/-]{0,40}$/;

const USAGE =
  "Use byfuse for MCP tools, resources, prompts and cross-server queries. Query in English. Code gets the rows of every page as one array, already unwrapped, so omit #path: {call:'srv/tool',arguments:{...},code:'rows=>rows.length'} or, to join, {reads:{a:'srv/x',b:'srv/y'},code:'m=>m.a().length+m.b().length'}. One read per row: {reads:{list:'srv/list',get:'srv/get'},code:'m=>m.list().map(r=>m.get({id:r.id})[0])'}. The tools below need no search or describe. allRowsRead in a reply: no page is missing. =>type shows raw reply fields; without it sample limit:1 first.";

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

type Line = { name: string; full: string; used: boolean };

const SESSION_USAGE =
  "MCP reads used before in this project. Query them with byfuse directly, without search or describe. Code gets the rows of every page as one array, already unwrapped: {call:'srv/tool',code:'rows=>rows.length'}. Join: {reads:{a:'srv/x',b:'srv/y'},code:'m=>m.a().length+m.b().length'}. One read per row: code:'m=>m.a().map(r=>m.b({id:r.id})[0])'. allRowsRead in a reply: no page is missing. =>type shows raw reply fields.";

/** The reads this project already uses, for a bycoda session. Undefined when there are none. */
export function byfuseSessionListing(tools: readonly ManagedTool[]) {
  let text = SESSION_USAGE;
  let server = "";
  for (const tool of tools) {
    if (!tool.external || !tool.observedOutput) continue;
    if (!NAME.test(tool.external.server) || !NAME.test(tool.external.tool)) continue;
    const next =
      (tool.external.server === server ? " " : "\n" + tool.external.server + "/ ") +
      toolLine(tool).full;
    if (text.length + next.length > MAX_SESSION_CHARS) continue;
    server = tool.external.server;
    text += next;
  }
  return server ? text : undefined;
}

function toolLine(tool: ManagedTool): Line {
  const name = tool.external!.tool;
  if (tool.authorization.legacyScope !== "read") return { name, full: name, used: false };
  const input = plainType(tool.inputSchema);
  const declared = tool.outputSchema && Object.keys(tool.outputSchema).length > 0;
  const output = plainType(declared ? tool.outputSchema : tool.observedOutput);
  const known = (declared || tool.observedOutput) && output !== undefined;
  return {
    name,
    full:
      input === undefined
        ? name
        : `${name}(${input === "{}" ? "" : input})${known ? `=>${output}` : ""}`,
    used: !!tool.observedOutput,
  };
}

/**
 * Server instructions of `/mcp/byfuse` with the indexed MCP tools, so a query needs no discovery
 * call first. The listing changes as the Host sees more replies. It must stay out of the tool
 * description: clients put tools at the start of the prompt, where a change discards their cache.
 */
export function byfuseInstructions(
  tools: readonly ManagedTool[],
  connections: readonly { name: string; indexed?: boolean }[],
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
  if (!servers.size) return BYFUSE_STANDALONE_INSTRUCTIONS;
  const shown = new Map<string, { name: string; text: string }[]>();
  const render = () =>
    [
      USAGE,
      ...[...shown].map(([server, lines]) => `${server}/ ${lines.map((l) => l.text).join(" ")}`),
      ...(hidden ? [`+${hidden} more: byfuse({search:'...'}).`] : []),
      ...(cold.length
        ? [`Not indexed, byfuse({describe:'server'}) first: ${cold.join(", ")}`]
        : []),
    ].join("\n");
  // Tools used before come with their types, then every name: a tool the model does not know about
  // costs it a whole discovery round. What is left goes to the types of the other tools.
  while (cold.length && render().length > MAX_INSTRUCTION_CHARS / 2) cold.pop();
  const all = [...servers]
    .flatMap(([server, lines]) => lines.map((line) => ({ server, line })))
    .sort((a, b) => Number(b.line.used) - Number(a.line.used));
  hidden += all.length;
  const kept: { entry: { name: string; text: string }; line: Line }[] = [];
  for (const { server, line } of all) {
    const list = shown.get(server) ?? [];
    const entry = { name: line.name, text: line.used ? line.full : line.name };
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
