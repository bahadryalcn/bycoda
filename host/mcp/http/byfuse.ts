import { randomUUID } from "node:crypto";
import { z } from "zod";

import { BYFUSE, byfuseReference } from "../../../src/shared/model/bycoda-tool-guidance";
import { assertDepth, canonicalJson } from "../hub/plan-arguments";

const PATH = "[\\w-]+(?:\\.[\\w-]+){0,7}";
const field = z.string().regex(new RegExp(`^${PATH}$`));

// The full plan validator still enforces path, size, argument and execution limits.
export const byfuseInput = z.strictObject({
  reads: z.record(
    z.string().regex(/^[a-z][a-zA-Z0-9]{0,31}$/),
    z.union([
      z.string().refine((value) => byfuseReference(value) !== undefined),
      z.strictObject({
        server: z.string(),
        tool: z.string(),
        path: z.string().optional(),
        arguments: z.record(z.string(), z.unknown()).optional(),
      }),
    ]),
  ),
  arguments: z.record(z.string(), z.unknown()).optional(),
  max: field.optional(),
  min: field.optional(),
  groupBy: z.string().optional(),
  select: z.array(z.string()).optional(),
  sortBy: z.string().optional(),
  descending: z.boolean().optional(),
  limit: z.number().int().min(0).max(100).optional(),
  code: z.string().optional(),
  requestId: z.string().optional(),
  offset: z.number().int().optional(),
  cachedOnly: z.boolean().optional(),
});

const text = { type: "string" };
const flag = { type: "boolean" };

// Model-facing schema: types only, formats live in the description. `byfuseInput` stays the strict gate.
export const byfuseTool = {
  name: BYFUSE,
  description:
    "One call: {reads:{a:'server/tool#items'}} or {reads:{a:{server,tool,path?}}}. Sync code: m=>m.a().filter(r=>r.ok). Code/groupBy follow nextCursor. Don't recheck solely because a count is zero.",
  inputSchema: {
    type: "object",
    properties: {
      reads: { type: "object" },
      arguments: { type: "object" },
      max: text,
      min: text,
      groupBy: text,
      select: { type: "array", items: text },
      sortBy: text,
      descending: flag,
      limit: { type: "integer", minimum: 0, maximum: 100 },
      code: text,
      requestId: text,
      offset: { type: "integer" },
      cachedOnly: flag,
    },
    required: ["reads"],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true },
};

function listReads(reads?: readonly string[]) {
  const normalized = new Set<string>();
  for (const read of reads ?? []) {
    const ref = byfuseReference(read);
    if (ref) normalized.add(`${ref.server}/${ref.tool}`);
  }
  const entries = [...normalized];
  const shown: string[] = [];
  for (const entry of entries) {
    if (shown.length === 16 || [...shown, entry].join(", ").length > 240) break;
    shown.push(entry);
  }
  const remaining = entries.length - shown.length;
  return shown.length ? `${shown.join(", ")}${remaining ? ` (+${remaining} more)` : ""}` : "";
}

export function byfuseToolFor(reads?: readonly string[]) {
  const listed = listReads(reads);
  return listed
    ? { ...byfuseTool, description: `${byfuseTool.description} Reads: ${listed}.` }
    : byfuseTool;
}

function readSpec(read: z.infer<typeof byfuseInput>["reads"][string]): {
  server: string;
  tool: string;
  path?: string;
  fixedArguments?: Record<string, unknown>;
} {
  if (typeof read === "string") return byfuseReference(read)!;
  const { arguments: readArgs, ...spec } = read;
  return readArgs && Object.keys(readArgs).length ? { ...spec, fixedArguments: readArgs } : spec;
}

function mergeReadArguments(
  fixedArguments: Record<string, unknown> | undefined,
  topArguments: Record<string, unknown> | undefined,
) {
  const hasTop = !!topArguments && Object.keys(topArguments).length > 0;
  if (fixedArguments && hasTop) {
    assertDepth(fixedArguments);
    assertDepth(topArguments);
    if (canonicalJson(fixedArguments) !== canonicalJson(topArguments))
      throw new Error("Conflicting read arguments. Pass filters in one place only.");
    return fixedArguments;
  }
  return fixedArguments ?? (hasTop ? topArguments : undefined);
}

const READ_FORM =
  'Use "<server>/<tool>" or "<server>/<tool>#<rows.path>" with the exact MCP server name.';

// Name the field and the fix instead of echoing validator internals or the caller's value.
function inputError(raw: unknown, issue: z.core.$ZodIssue, availableReads?: readonly string[]) {
  if (issue.code === "unrecognized_keys" && issue.path.length === 0) {
    const key = issue.keys[0];
    const label = /^[a-zA-Z][a-zA-Z0-9_]{0,31}$/.test(key) ? " " + key : "";
    return `Unknown field${label}. Allowed: ${Object.keys(byfuseInput.shape).join(", ")}.`;
  }
  const [field, alias] = issue.path;
  if (field !== "reads" || alias === undefined)
    return field && Object.hasOwn(byfuseInput.shape, field)
      ? `Invalid ${String(field)}.`
      : "Expected a ByFuse query object.";
  if (alias === "server" || alias === "tool")
    return 'Name the read: {"reads":{"a":"server/tool#items"}}. In code use m=>m.a().';
  if (issue.code === "invalid_key" || !/^[a-z][a-zA-Z0-9]{0,31}$/.test(String(alias)))
    return "Read aliases are short identifiers such as a or issues.";
  const read = (raw as { reads: Record<string, unknown> }).reads[String(alias)];
  const message =
    typeof read === "string" && !read.includes("/") && !read.startsWith("external:")
      ? `reads.${String(alias)} has no server. ${READ_FORM}`
      : `Invalid reads.${String(alias)}. ${READ_FORM} Or {server,tool,path?,arguments?}.`;
  const listed = listReads(availableReads);
  return listed ? `${message} Available: ${listed}.` : message;
}

/** Translate only to the existing read-only plan. Never accept a caller-supplied action. */
export function byfuseCall(raw: unknown, availableReads?: readonly string[]) {
  const parsed = byfuseInput.safeParse(raw);
  if (!parsed.success) throw new Error(inputError(raw, parsed.error.issues[0], availableReads));
  const { reads: given, arguments: args, requestId, code, max, min, ...options } = parsed.data;
  if ((options.cachedOnly || options.offset) && !requestId)
    throw new Error(
      "offset and cachedOnly continue an earlier result: pass its requestId and nextOffset. For a full answer, query again without limit or offset.",
    );
  // A continuation always reads the cached result of that requestId; only an explicit refusal conflicts.
  if (options.offset) {
    if (options.cachedOnly === false)
      throw new Error("A continuation reads cached rows. Remove cachedOnly:false.");
    options.cachedOnly = true;
  }
  const top = max ?? min;
  const rank =
    top !== undefined && options.limit === undefined && options.offset === undefined
      ? { extremum: true }
      : {};
  if (top !== undefined) {
    if (max !== undefined && min !== undefined) throw new Error("Use max or min, not both.");
    if (options.sortBy !== undefined || options.descending !== undefined)
      throw new Error("max and min replace sortBy and descending.");
    options.sortBy = top;
    options.descending = max !== undefined;
    options.limit ??= 1;
  }
  const reads = Object.fromEntries(
    Object.entries(given).map(([alias, read]) => [alias, readSpec(read)]),
  );
  const id = requestId ?? randomUUID();
  const sources = Object.values(reads);
  if (code === undefined && sources.length !== 1)
    throw new Error(
      "Several reads need code: sync JS that calls each alias once and returns only the answer, e.g. m=>{const a=m.a({}),b=m.b({});return {n:a.filter(r=>b.some(s=>s.id==r.id)).length}}. Use #path for nested rows.",
    );
  if (code !== undefined && args && Object.keys(args).length) {
    if (sources.length !== 1)
      throw new Error(
        'With code, move arguments into each read call, e.g. m.a({state:"open"}). Top-level arguments require a single read.',
      );
    // Never distribute a filter to other servers or interpolate it into code.
    Object.assign(sources[0], {
      fixedArguments: mergeReadArguments(sources[0].fixedArguments, args),
    });
  }
  // Leave arbitrary JS (including comments and string literals) to the compiler.
  if (code !== undefined && /^\s*async\s*(?:\(|[\w$]+\s*=>|function\b)/.test(code))
    throw new Error("Read methods are synchronous. Remove async and await.");
  if (code !== undefined && /^\s*(?:const|let|var|return)\b/.test(code))
    throw new Error(
      "Wrap the code in a sync arrow: m=>{const rows=m.a({});return rows.length}. Use your read alias in place of a.",
    );
  if (code === undefined) {
    const { fixedArguments, ...source } = sources[0];
    const sourceArguments = mergeReadArguments(fixedArguments, args) ?? {};
    if (options.groupBy !== undefined) {
      const { groupBy, ...page } = options;
      return {
        id: "conversation:mcp.execute",
        input: {
          ...page,
          ...rank,
          sources: [
            {
              ...source,
              arguments: sourceArguments,
              requestId: id,
              stream: true,
              countBy: groupBy,
            },
          ],
        },
      };
    }
    return {
      id: "conversation:mcp.execute",
      input: {
        ...options,
        ...rank,
        sources: [
          {
            ...source,
            arguments: sourceArguments,
            requestId: id,
            ...(options.sortBy === undefined ? { collectCursor: true } : {}),
          },
        ],
      },
    };
  }
  return {
    id: "conversation:mcp.execute",
    input: {
      ...options,
      ...rank,
      program: {
        reads,
        code,
        requestId: id,
        inferRowPath: true,
        allowImplicitAny: true,
      },
    },
  };
}
