import { randomUUID } from "node:crypto";
import { z } from "zod";

import {
  ALWAYS_LOADED,
  BYWIRE,
  BYWIRE_RESOURCE_TOOL_PREFIX,
  bywireHasPlanOperators,
  bywirePromptTarget,
  bywireReference,
  bywireResourceTarget,
  bywireServerTarget,
} from "../../../src/shared/model/bycoda-tool-guidance";
import { assertDepth, canonicalJson } from "../hub/plan-arguments";
import { callsAlias, trimCode } from "../hub/plan-code";

const PATH = "[\\w-]+(?:\\.[\\w-]+){0,7}";
const field = z
  .string()
  .max(128)
  .regex(new RegExp(`^${PATH}$`));

const readValueSchema = z.union([
  z
    .string()
    .refine(
      (value) =>
        bywireResourceTarget(value, { splitPath: true, requireAt: true })?.uri !== undefined ||
        bywireReference(value) !== undefined,
    ),
  z.strictObject({
    server: z.string(),
    tool: z.string(),
    path: z.string().optional(),
    arguments: z.record(z.string(), z.unknown()).optional(),
  }),
  z.strictObject({
    server: z.string(),
    resource: z.string().min(1).max(2048),
    path: z.string().optional(),
  }),
]);

// The full plan validator still enforces path, size, argument and execution limits.
export const bywireInput = z.strictObject({
  search: z.string().max(200).optional(),
  describe: z
    .union([z.string().min(1).max(1024), z.array(z.string().min(1).max(1024)).min(1).max(4)])
    .optional(),
  call: z
    .string()
    .min(1)
    .max(1024)
    .refine((value) => bywireReference(value) !== undefined)
    .optional(),
  resource: z
    .string()
    .min(1)
    .max(2200)
    .refine((value) => bywireResourceTarget(value) !== undefined)
    .optional(),
  prompt: z
    .string()
    .min(1)
    .max(400)
    .refine((value) => bywirePromptTarget(value) !== undefined)
    .optional(),
  input: z.record(z.string(), z.unknown()).optional(),
  reads: z.record(z.string().regex(/^[a-z][a-zA-Z0-9]{0,31}$/), readValueSchema).optional(),
  arguments: z.record(z.string(), z.unknown()).optional(),
  max: field.optional(),
  min: field.optional(),
  groupBy: field.optional(),
  select: z.array(field).min(1).max(16).optional(),
  sortBy: field.optional(),
  descending: z.boolean().optional(),
  limit: z.number().int().min(0).max(100).optional(),
  code: z.string().optional(),
  requestId: z
    .string()
    .regex(/^[a-zA-Z0-9_-]{1,100}$/)
    .optional(),
  timeoutSeconds: z.number().int().min(1).max(110).optional(),
  cursor: z.string().max(200).optional(),
  offset: z.number().int().optional(),
  cachedOnly: z.boolean().optional(),
});

const text = { type: "string" };
const flag = { type: "boolean" };

// Model-facing schema: types only, formats live in the description. `bywireInput` stays the strict gate.
export const bywireTool = {
  name: BYWIRE,
  description:
    "MCP: {search?}; {describe:'srv'|'srv/tool'}; {call:'srv/tool',arguments?} (+select/groupBy/max/min/limit/code); {reads:{a:'server/tool#items'}}|{reads:{a:{server,tool,path?}}}; {resource:'srv/uri'}; {prompt:'srv/name'}. Sync code: m=>m.a().filter(r=>r.ok). Queries read all pages.",
  inputSchema: {
    type: "object",
    properties: {
      search: text,
      describe: {},
      call: text,
      resource: text,
      prompt: text,
      input: { type: "object" },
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
      timeoutSeconds: { type: "integer" },
      cursor: text,
      offset: { type: "integer" },
      cachedOnly: flag,
    },
    additionalProperties: false,
  },
  _meta: ALWAYS_LOADED,
};

function listReads(reads?: readonly string[]) {
  const normalized = new Set<string>();
  for (const read of reads ?? []) {
    const ref = bywireReference(read);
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

export function bywireToolFor(reads?: readonly string[]) {
  const listed = listReads(reads);
  return listed
    ? { ...bywireTool, description: `${bywireTool.description} Reads: ${listed}.` }
    : bywireTool;
}

type ReadInput = z.infer<typeof readValueSchema>;

function readSpec(read: ReadInput): {
  server: string;
  tool: string;
  path?: string;
  fixedArguments?: Record<string, unknown>;
} {
  if (typeof read === "string") {
    const resRef = bywireResourceTarget(read, { splitPath: true, requireAt: true });
    if (resRef?.uri) {
      return {
        server: resRef.server,
        tool: `${BYWIRE_RESOURCE_TOOL_PREFIX}${resRef.uri}`,
        ...(resRef.path ? { path: resRef.path } : {}),
      };
    }
    return bywireReference(read)!;
  }
  if ("resource" in read) {
    return {
      server: read.server,
      tool: `${BYWIRE_RESOURCE_TOOL_PREFIX}${read.resource}`,
      ...(read.path ? { path: read.path } : {}),
    };
  }
  const { arguments: readArgs, ...spec } = read;
  return readArgs && Object.keys(readArgs).length ? { ...spec, fixedArguments: readArgs } : spec;
}

function mergeReadArguments(
  fixedArguments: Record<string, unknown> | undefined,
  topArguments: Record<string, unknown> | undefined,
) {
  const hasFixed = !!fixedArguments && Object.keys(fixedArguments).length > 0;
  const hasTop = !!topArguments && Object.keys(topArguments).length > 0;
  if (hasFixed && hasTop) {
    assertDepth(fixedArguments!);
    assertDepth(topArguments!);
    if (canonicalJson(fixedArguments!) !== canonicalJson(topArguments!))
      throw new Error("Conflicting read arguments. Pass filters in one place only.");
    return fixedArguments;
  }
  return hasFixed ? fixedArguments : hasTop ? topArguments : undefined;
}

const READ_FORM =
  'Use "<server>/<tool>" or "<server>/<tool>#<rows.path>" with the exact MCP server name.';

function withAvailableReads(message: string, availableReads?: readonly string[]) {
  const listed = listReads(availableReads);
  return listed ? `${message} Available: ${listed}.` : message;
}

/** The tool a request names without its server, so the error can offer the full reference. */
export function bywireBareTool(raw: unknown): string | undefined {
  const { call, reads } = (raw ?? {}) as { call?: unknown; reads?: unknown };
  const values = [call, ...(reads && typeof reads === "object" ? Object.values(reads) : [])];
  return values.find(
    (value): value is string =>
      typeof value === "string" && !value.includes("/") && !value.startsWith("external:"),
  );
}

// Name the field and the fix instead of echoing validator internals or the caller's value.
function inputError(raw: unknown, issue: z.core.$ZodIssue, availableReads?: readonly string[]) {
  if (issue.code === "unrecognized_keys" && issue.path.length === 0) {
    const key = issue.keys[0];
    const label = /^[a-zA-Z][a-zA-Z0-9_]{0,31}$/.test(key) ? " " + key : "";
    return `Unknown field${label}. Allowed: ${Object.keys(bywireInput.shape).join(", ")}.`;
  }
  const [first, alias] = issue.path;
  if (first === "call") {
    const rawCall = (raw as { call?: unknown } | null)?.call;
    const message =
      typeof rawCall === "string" && !rawCall.includes("/") && !rawCall.startsWith("external:")
        ? `call has no server. ${READ_FORM}`
        : `Invalid call. ${READ_FORM}`;
    return withAvailableReads(message, availableReads);
  }
  if (first === "describe")
    return 'Invalid describe. Pass one MCP server name ("stripe") or 1 to 4 "<server>/<tool>" references.';
  if (first === "resource")
    return 'Invalid resource. Pass "<server>" to list resources or "<server>/<uri>" (or "<server>@<uri>") to read one.';
  if (first === "prompt")
    return 'Invalid prompt. Pass "<server>" to list prompts or "<server>/<name>" to get one.';
  if (
    (first === "arguments" || first === "input") &&
    typeof (raw as Record<string, unknown>)[first] === "string"
  )
    return `Invalid ${first}. Pass a JSON object, not a string.`;
  if (first === "select")
    return 'Invalid select. Pass 1 to 16 field names such as ["id","owner.name"].';
  if (first === "groupBy" || first === "sortBy" || first === "max" || first === "min")
    return `Invalid ${first}. Pass one field name such as "status" or "owner.name".`;
  if (first === "requestId") return 'Invalid requestId. Use 1 to 100 letters, digits, "_" or "-".';
  if (first !== "reads" || alias === undefined)
    return first && Object.hasOwn(bywireInput.shape, first)
      ? `Invalid ${String(first)}.`
      : "Expected a ByWire query object.";
  if (alias === "server" || alias === "tool")
    return 'Name the read: {"reads":{"a":"server/tool#items"}}. In code use m=>m.a().';
  if (issue.code === "invalid_key" || !/^[a-z][a-zA-Z0-9]{0,31}$/.test(String(alias)))
    return "Read aliases are short identifiers such as a or issues.";
  const read = (raw as { reads: Record<string, unknown> }).reads[String(alias)];
  const message =
    typeof read === "string" && !read.includes("/") && !read.startsWith("external:")
      ? `reads.${String(alias)} has no server. ${READ_FORM}`
      : `Invalid reads.${String(alias)}. ${READ_FORM} Or {server,tool,path?,arguments?}.`;
  return withAvailableReads(message, availableReads);
}

export type BywirePlanCall = {
  id: "conversation:mcp.execute";
  input: Record<string, unknown>;
};

export type BywireParsedRequest =
  | {
      kind: "search";
      query?: string;
      limit?: number;
      cursor?: string;
    }
  | {
      kind: "describe";
      connection?: string;
      tools?: { server: string; tool: string }[];
      cursor?: string;
    }
  | {
      kind: "call";
      server: string;
      tool: string;
      arguments: Record<string, unknown>;
      requestId?: string;
      timeoutSeconds?: number;
    }
  | {
      kind: "resource";
      server: string;
      uri?: string;
      timeoutSeconds?: number;
    }
  | {
      kind: "prompt";
      server: string;
      prompt?: string;
      arguments: Record<string, unknown>;
      timeoutSeconds?: number;
    }
  | {
      kind: "plan";
      plan: BywirePlanCall;
    };

function buildPlanFromReads(
  given: Record<string, ReadInput>,
  data: z.infer<typeof bywireInput>,
  singleCallTransform = false,
): BywirePlanCall {
  const {
    reads: _reads,
    call: _call,
    resource: _resource,
    prompt: _prompt,
    search: _search,
    describe: _describe,
    input: givenInput,
    arguments: givenArgs,
    cursor,
    timeoutSeconds,
    requestId,
    code,
    max,
    min,
    ...options
  } = data;
  if (cursor !== undefined)
    throw new Error(
      "cursor is only used with search or describe. Use offset and requestId to continue a paged query.",
    );
  const args = mergeReadArguments(givenInput, givenArgs);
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
  // Leave arbitrary JS (including comments and string literals) to the compiler.
  if (code !== undefined && /^\s*async\s*(?:\(|[\w$]+\s*=>|function\b)/.test(code))
    throw new Error("Read methods are synchronous. Remove async and await.");
  if (code !== undefined && /^\s*(?:const|let|var|return)\b/.test(code))
    throw new Error(
      "Wrap the code in a sync arrow: m=>{const rows=m.a({});return rows.length}. Use your read alias in place of a.",
    );
  const own = code === undefined ? undefined : trimCode(code);
  // `rows => ...` on a single call runs as a program over that one read.
  const programCode =
    singleCallTransform && own !== undefined
      ? // Nothing before the code, so its line numbers stay.
        `m => (${own}\n)(m.${Object.keys(reads)[0]}())`
      : own;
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
              ...(timeoutSeconds !== undefined ? { timeoutSeconds } : {}),
              collectCursor: true,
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
            ...(timeoutSeconds !== undefined ? { timeoutSeconds } : {}),
            collectCursor: true,
          },
        ],
      },
    };
  }
  if (timeoutSeconds !== undefined)
    for (const source of sources) Object.assign(source, { timeoutSeconds });
  return {
    id: "conversation:mcp.execute",
    input: {
      ...options,
      ...rank,
      // The code chose what to return, so do not cut it at the default of a plain listing.
      ...("extremum" in rank ? {} : { limit: options.limit ?? 100 }),
      program: {
        reads,
        code: programCode!,
        requestId: id,
        inferRowPath: true,
        allowImplicitAny: true,
        maxCalls: 64,
      },
    },
  };
}

const NON_SEARCH_FIELDS = [
  "input",
  "arguments",
  "max",
  "min",
  "groupBy",
  "select",
  "sortBy",
  "descending",
  "code",
  "requestId",
  "timeoutSeconds",
  "offset",
  "cachedOnly",
] as const;

const NON_DESCRIBE_FIELDS = [...NON_SEARCH_FIELDS, "limit"] as const;

/** Parses any standalone or session `bywire` request into search, describe, direct call, or plan. */
export function parseBywireRequest(
  raw: unknown,
  availableReads?: readonly string[],
): BywireParsedRequest {
  const parsed = bywireInput.safeParse(raw);
  if (!parsed.success) throw new Error(inputError(raw, parsed.error.issues[0], availableReads));
  const data = parsed.data;
  const modes = (["search", "describe", "call", "reads", "resource", "prompt"] as const).filter(
    (key) => data[key] !== undefined,
  );
  if (modes.length > 1)
    throw new Error(
      "Choose one ByWire operation per call: search, describe, call, reads, resource, or prompt.",
    );
  const mode = modes[0];
  if (mode === "reads") {
    return { kind: "plan", plan: buildPlanFromReads(data.reads!, data) };
  }
  if (mode === "resource") {
    if (data.cursor !== undefined) throw new Error("cursor is only used with search or describe.");
    if (data.input !== undefined || data.arguments !== undefined)
      throw new Error("resource does not take arguments; encode parameters in the resource URI.");
    const split = bywireHasPlanOperators(raw);
    const target = bywireResourceTarget(data.resource!, { splitPath: split })!;
    if (split) {
      if (!target.uri)
        throw new Error('Query operators on resource require a URI: "<server>/<uri>".');
      const usesAliasMethod = data.code !== undefined && callsAlias(data.code, "resource");
      return {
        kind: "plan",
        plan: buildPlanFromReads(
          {
            resource: {
              server: target.server,
              resource: target.uri,
              ...(target.path ? { path: target.path } : {}),
            },
          },
          data,
          data.code !== undefined && !usesAliasMethod,
        ),
      };
    }
    return {
      kind: "resource",
      server: target.server,
      ...(target.uri !== undefined ? { uri: target.uri } : {}),
      ...(data.timeoutSeconds !== undefined ? { timeoutSeconds: data.timeoutSeconds } : {}),
    };
  }
  if (mode === "prompt") {
    if (data.cursor !== undefined) throw new Error("cursor is only used with search or describe.");
    if (bywireHasPlanOperators(raw)) throw new Error("Query operators do not apply to prompt.");
    const target = bywirePromptTarget(data.prompt!)!;
    const mergedArgs = mergeReadArguments(data.input, data.arguments) ?? {};
    if (!target.prompt && Object.keys(mergedArgs).length > 0)
      throw new Error('Prompt arguments require a prompt name: "<server>/<prompt>".');
    return {
      kind: "prompt",
      server: target.server,
      ...(target.prompt !== undefined ? { prompt: target.prompt } : {}),
      arguments: mergedArgs,
      ...(data.timeoutSeconds !== undefined ? { timeoutSeconds: data.timeoutSeconds } : {}),
    };
  }
  if (mode === "call") {
    const ref = bywireReference(data.call!)!;
    if (bywireHasPlanOperators(raw)) {
      const alias = /^[a-z][a-zA-Z0-9]{0,31}$/.test(ref.tool) ? ref.tool : "read";
      const usesAliasMethod = data.code !== undefined && callsAlias(data.code, alias);
      return {
        kind: "plan",
        plan: buildPlanFromReads(
          { [alias]: data.call! },
          data,
          data.code !== undefined && !usesAliasMethod,
        ),
      };
    }
    if (data.cursor !== undefined) throw new Error("cursor is only used with search or describe.");
    const mergedArgs = mergeReadArguments(data.input, data.arguments) ?? {};
    return {
      kind: "call",
      server: ref.server,
      tool: ref.tool,
      arguments: mergedArgs,
      ...(data.requestId !== undefined ? { requestId: data.requestId } : {}),
      ...(data.timeoutSeconds !== undefined ? { timeoutSeconds: data.timeoutSeconds } : {}),
    };
  }
  if (mode === "describe") {
    if (NON_DESCRIBE_FIELDS.some((key) => data[key] !== undefined))
      throw new Error("describe accepts only describe and cursor.");
    const items = Array.isArray(data.describe) ? data.describe : [data.describe!];
    const connections: string[] = [];
    const tools: { server: string; tool: string }[] = [];
    for (const item of items) {
      const ref = bywireReference(item);
      if (ref) {
        tools.push({ server: ref.server, tool: ref.tool });
        continue;
      }
      const server = bywireServerTarget(item);
      if (server) {
        connections.push(server);
        continue;
      }
      throw new Error(
        'Invalid describe target. Pass one MCP server name ("stripe") or 1 to 4 "<server>/<tool>" references.',
      );
    }
    if (connections.length > 0 && items.length > 1)
      throw new Error(
        "Describe one MCP connection per call. Only tool references (server/tool) can be combined.",
      );
    return {
      kind: "describe",
      ...(connections[0] ? { connection: connections[0] } : { tools }),
      ...(data.cursor !== undefined ? { cursor: data.cursor } : {}),
    };
  }
  if (NON_SEARCH_FIELDS.some((key) => data[key] !== undefined)) {
    throw new Error(
      data.search !== undefined
        ? "search accepts only search, limit, and cursor."
        : 'Missing reads or call. Use {"reads":{"a":"<server>/<tool>"}} or {"call":"<server>/<tool>"}.',
    );
  }
  if (data.limit !== undefined && data.limit < 1)
    throw new Error("search limit must be at least 1.");
  return {
    kind: "search",
    ...(data.search !== undefined ? { query: data.search } : {}),
    ...(data.limit !== undefined ? { limit: data.limit } : {}),
    ...(data.cursor !== undefined ? { cursor: data.cursor } : {}),
  };
}

/** Translate a reads or fused-call request to the existing read-only execution plan. */
export function bywireCall(raw: unknown, availableReads?: readonly string[]): BywirePlanCall {
  const request = parseBywireRequest(raw, availableReads);
  if (request.kind !== "plan")
    throw new Error(
      'Expected a ByWire read plan. Pass {"reads":{"a":"<server>/<tool>"}} or {"call":"<server>/<tool>"} with query operators.',
    );
  return request.plan;
}
