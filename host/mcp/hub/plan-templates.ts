import { randomUUID } from "node:crypto";
import { z } from "zod";
import { elapsedSince, monotonicNow } from "../../../src/shared/lib/time/timestamps";
import { planFilter } from "./plan-filter";
import { parseExecutionPlan } from "./execution-plan";
import { MAX_PLAN_SOURCES, planJoinSchema, validateJoin } from "./plan-join";

const DEFAULT_TTL_MS = 30 * 60_000;
const DEFAULT_MAX_SESSIONS = 256;
const DEFAULT_MAX_PER_SESSION = 32;
const DEFAULT_MAX_TEMPLATE_BYTES = 64 * 1024;
const DEFAULT_MAX_TOTAL_BYTES = 4 * 1024 * 1024;
const MAX_SCOPE_ID_LENGTH = 256;
const MAX_INPUT_DEPTH = 16;
const MAX_INPUT_NODES = 10_000;

const TEMPLATE_NAME = /^[A-Za-z0-9](?:(?:[A-Za-z0-9_-]|\.(?!\.)){0,62}[A-Za-z0-9_-])?$/;
const PROTO_KEYS = new Set(["__proto__", "prototype", "constructor"]);

const isForbiddenTemplateName = (name: string): boolean =>
  PROTO_KEYS.has(name) || Object.hasOwn(Object.prototype, name);

const pathSchema = z
  .string()
  .max(128)
  .regex(/^[\w-]+(?:\.[\w-]+){0,7}$/)
  .refine((value) => value.split(".").every((part) => !PROTO_KEYS.has(part)), {
    message: "Invalid path segment.",
  });

const templateSourceSchema = z.strictObject({
  inferTypes: z.boolean().optional(),
  analysis: z.enum(["ocr", "transcribe", "document", "video"]).optional(),
  format: z.enum(["json", "text", "values", "media"]).optional(),
  pagination: z
    .strictObject({
      mode: z.enum(["cursor", "page", "offset"]),
      argument: z
        .string()
        .regex(/^(?!__proto__$|prototype$|constructor$)[\w-]{1,64}$/)
        .optional(),
      nextPath: pathSchema.optional(),
      morePath: pathSchema.optional(),
      lastPath: pathSchema.optional(),
      totalPath: pathSchema.optional(),
      pageSize: z.number().int().positive().max(10000).optional(),
    })
    .optional(),
  reduce: z
    .strictObject({
      initial: z.record(
        z.string().regex(/^(?!__proto__$|prototype$|constructor$)[a-zA-Z_]\w{0,63}$/),
        z.union([z.string().max(4096), z.number().finite(), z.boolean()]),
      ),
      code: z.string().min(1).max(8192),
    })
    .optional(),
  stream: z.boolean().optional(),
  countTrue: pathSchema.optional(),
  countBy: pathSchema.optional(),
  server: z.string().min(1).max(100),
  tool: z.string().min(1).max(200),
  arguments: z.record(z.string(), z.unknown()).optional(),
  timeoutSeconds: z.number().int().min(1).max(110).optional(),
  requestId: z
    .string()
    .regex(/^[a-zA-Z0-9_-]{1,100}$/)
    .optional(),
  path: pathSchema.optional(),
});

const templatePlanSchema = z.strictObject({
  streamMaxRows: z.number().int().positive().max(1000000).optional(),
  streamMaxPages: z.number().int().positive().max(1000).optional(),
  deadlineSeconds: z.number().int().min(1).max(110).optional(),
  includeStats: z.boolean().optional(),
  includeMedia: z.boolean().optional(),
  transform: z.string().min(1).max(8192).optional(),
  sources: z.array(templateSourceSchema).min(1).max(MAX_PLAN_SOURCES),
  cachedOnly: z.boolean().optional(),
  join: planJoinSchema(pathSchema),
  where: z.string().min(1).max(512).optional(),
  groupBy: pathSchema.optional(),
  sortBy: pathSchema.optional(),
  extremum: z.boolean().optional(),
  descending: z.boolean().optional(),
  select: z.array(pathSchema).min(1).max(16).optional(),
  offset: z.number().int().min(0).max(10000).optional(),
  limit: z.number().int().min(0).max(100).optional(),
});

type ParsedPlan = z.infer<typeof templatePlanSchema>;
type ParsedSource = z.infer<typeof templateSourceSchema>;
type StoredSource = Omit<ParsedSource, "arguments" | "requestId">;
type StoredPlan = Omit<ParsedPlan, "cachedOnly" | "sources"> & { sources: StoredSource[] };

type Entry = {
  json: string;
  bytes: number;
  savedAt: number;
};

export type PlanTemplatesOptions = {
  ttlMs?: number;
  maxSessions?: number;
  maxPerSession?: number;
  maxTemplateBytes?: number;
  maxTotalBytes?: number;
  now?: () => number;
};

function positiveInt(label: string, value: number | undefined, fallback: number): number {
  const resolved = value ?? fallback;
  if (!Number.isSafeInteger(resolved) || resolved < 1) {
    throw new Error(`Invalid MCP plan templates ${label}.`);
  }
  return resolved;
}

function validateScopeId(label: string, value: unknown): string {
  if (
    typeof value !== "string" ||
    value.trim().length === 0 ||
    value.length > MAX_SCOPE_ID_LENGTH
  ) {
    throw new Error(`Invalid MCP plan template ${label}.`);
  }
  return value;
}

function validateName(name: unknown): string {
  if (typeof name !== "string" || !TEMPLATE_NAME.test(name) || isForbiddenTemplateName(name)) {
    throw new Error("Invalid MCP plan template name.");
  }
  return name;
}

function assertPlainJsonTree(root: unknown): void {
  const seen = new WeakSet<object>();
  let visited = 0;

  function walk(value: unknown, depth: number, allowUndefined: boolean): void {
    if (++visited > MAX_INPUT_NODES || depth > MAX_INPUT_DEPTH) {
      throw new Error("Invalid MCP plan template structure.");
    }
    if (value === null || typeof value === "string" || typeof value === "boolean") return;
    if (value === undefined) {
      if (allowUndefined) return;
      throw new Error("Invalid MCP plan template structure.");
    }
    if (typeof value === "number") {
      if (!Number.isFinite(value)) throw new Error("Invalid MCP plan template structure.");
      return;
    }
    if (typeof value !== "object") {
      throw new Error("Invalid MCP plan template structure.");
    }
    if (seen.has(value)) throw new Error("Invalid MCP plan template structure.");
    seen.add(value);

    const proto = Object.getPrototypeOf(value);
    if (Object.getOwnPropertySymbols(value).length > 0) {
      throw new Error("Invalid MCP plan template structure.");
    }

    if (Array.isArray(value)) {
      if (proto !== Array.prototype) throw new Error("Invalid MCP plan template structure.");
      const ownNames = Object.getOwnPropertyNames(value);
      if (ownNames.length !== value.length + 1) {
        throw new Error("Invalid MCP plan template structure.");
      }
      for (const key of ownNames) {
        if (key === "length") continue;
        if (PROTO_KEYS.has(key)) throw new Error("Invalid MCP plan template structure.");
        const index = Number(key);
        if (
          !Number.isInteger(index) ||
          index < 0 ||
          index >= value.length ||
          String(index) !== key
        ) {
          throw new Error("Invalid MCP plan template structure.");
        }
        const desc = Object.getOwnPropertyDescriptor(value, key);
        if (!desc || desc.get || desc.set) throw new Error("Invalid MCP plan template structure.");
        walk(desc.value, depth + 1, false);
      }
      seen.delete(value);
      return;
    }

    if (proto !== Object.prototype && proto !== null) {
      throw new Error("Invalid MCP plan template structure.");
    }
    for (const key of Object.getOwnPropertyNames(value)) {
      if (PROTO_KEYS.has(key)) throw new Error("Invalid MCP plan template structure.");
      const desc = Object.getOwnPropertyDescriptor(value, key);
      if (!desc || desc.get || desc.set) throw new Error("Invalid MCP plan template structure.");
      walk(desc.value, depth + 1, true);
    }
    seen.delete(value);
  }

  if (!root || typeof root !== "object" || Array.isArray(root)) {
    throw new Error("Invalid MCP plan template.");
  }
  walk(root, 0, false);
}

function validateTemplateSource(source: ParsedSource): void {
  const { stream, countBy, countTrue, reduce, pagination: p, format, analysis, path } = source;
  if (analysis && format !== "media") {
    throw new Error("Media analysis requires format media.");
  }
  if (format === "media" && path) {
    throw new Error("Media selects native parts directly. Omit path.");
  }
  if ((stream && !!reduce === !!countBy) || (countTrue && !countBy) || (!stream && (reduce || p))) {
    throw new Error(
      "stream needs exactly one of countBy or reduce. countTrue requires countBy. pagination and reduce require stream.",
    );
  }
  if (format === "text" && (stream || path)) {
    throw new Error("Plain text uses a single text row without path or stream.");
  }
  if (
    reduce &&
    (!Object.keys(reduce.initial).length ||
      Buffer.byteLength(JSON.stringify(reduce.initial)) > 16384)
  ) {
    throw new Error("Reducer needs a nonempty initial state up to 16 KiB.");
  }
  if (!p) return;
  if (p.morePath && p.lastPath) throw new Error("Choose morePath or lastPath.");
  if (p.mode === "cursor") {
    if (p.pageSize || p.totalPath) {
      throw new Error("Cursor pagination uses nextPath and optional morePath or lastPath.");
    }
    return;
  }
  if (p.nextPath || !(p.morePath || p.lastPath || p.totalPath || p.pageSize)) {
    throw new Error("Numeric pagination needs a stop condition without nextPath.");
  }
  if (p.totalPath && p.mode === "page" && !p.pageSize) {
    throw new Error("Page totals require pageSize and one-based pages.");
  }
}

function sanitizePlan(input: unknown): string {
  assertPlainJsonTree(input);
  if (input && typeof input === "object" && Object.hasOwn(input, "program")) {
    const { program, cachedOnly: _cache, ...plan } = parseExecutionPlan(input).data;
    if (!program) throw new Error("Invalid MCP program template.");
    const { arguments: _args, requestId: _id, ...declaration } = program;
    return JSON.stringify({ ...plan, program: declaration });
  }
  const parsed = templatePlanSchema.safeParse(input);
  if (!parsed.success) {
    const field = parsed.error.issues[0]?.path.join(".");
    throw new Error(
      field ? `Invalid MCP plan template. Check ${field}.` : "Invalid MCP plan template.",
    );
  }
  const { cachedOnly: _droppedCache, sources, ...rest } = parsed.data;
  validateJoin(sources.length, rest.join);
  for (const source of sources) validateTemplateSource(source);
  if (
    rest.includeMedia &&
    (sources.length !== 1 ||
      sources[0].format !== "media" ||
      sources[0].countBy ||
      sources[0].stream ||
      rest.transform ||
      rest.groupBy)
  ) {
    throw new Error("includeMedia needs one untransformed, ungrouped media source.");
  }
  if (rest.where) planFilter(rest.where);

  // Never retain tool arguments, cache settings or read receipts in stored templates.
  const stored: StoredPlan = {
    ...rest,
    sources: sources.map(
      ({ arguments: _droppedArgs, requestId: _droppedRequestId, ...source }) => source,
    ),
  };
  return JSON.stringify(stored);
}

/** Bounded session-local in-memory read plan templates with TTL and LRU eviction. */
export class PlanTemplates {
  private readonly ttlMs: number;
  private readonly maxSessions: number;
  private readonly maxPerSession: number;
  private readonly maxTemplateBytes: number;
  private readonly maxTotalBytes: number;
  private readonly now: () => number;
  private readonly scopes = new Map<string, Map<string, Entry>>();
  private totalBytes = 0;

  constructor(options: PlanTemplatesOptions = {}) {
    this.ttlMs = positiveInt("ttlMs", options.ttlMs, DEFAULT_TTL_MS);
    this.maxSessions = positiveInt("maxSessions", options.maxSessions, DEFAULT_MAX_SESSIONS);
    this.maxPerSession = positiveInt(
      "maxPerSession",
      options.maxPerSession,
      DEFAULT_MAX_PER_SESSION,
    );
    this.maxTemplateBytes = positiveInt(
      "maxTemplateBytes",
      options.maxTemplateBytes,
      DEFAULT_MAX_TEMPLATE_BYTES,
    );
    this.maxTotalBytes = positiveInt(
      "maxTotalBytes",
      options.maxTotalBytes,
      DEFAULT_MAX_TOTAL_BYTES,
    );
    if (this.maxTemplateBytes > this.maxTotalBytes) {
      throw new Error("Invalid MCP plan templates byte limits.");
    }
    this.now = options.now ?? monotonicNow;
  }

  save(sessionId: string, projectId: string, name: string, plan: unknown): void {
    const scopeKey = this.scopeKey(sessionId, projectId);
    const validName = validateName(name);
    const json = sanitizePlan(plan);
    const bytes = Buffer.byteLength(json);
    if (bytes > this.maxTemplateBytes) {
      throw new Error("MCP plan template exceeds the size limit.");
    }

    const now = this.now();
    this.purgeScope(scopeKey, now);

    let scope = this.scopes.get(scopeKey);
    if (scope) {
      const existing = scope.get(validName);
      if (existing) {
        scope.delete(validName);
        this.totalBytes -= existing.bytes;
      }
    } else {
      if (this.scopes.size >= this.maxSessions) {
        this.purgeAll(now);
        while (this.scopes.size >= this.maxSessions) {
          this.evictOldestScope();
        }
      }
      scope = new Map<string, Entry>();
      this.scopes.set(scopeKey, scope);
    }

    while (scope.size >= this.maxPerSession) {
      this.evictOldestFromScope(scopeKey, scope);
    }

    if (this.totalBytes + bytes > this.maxTotalBytes) {
      this.purgeAll(now);
      scope = this.scopes.get(scopeKey);
      if (!scope) {
        scope = new Map<string, Entry>();
        this.scopes.set(scopeKey, scope);
      }
      while (this.totalBytes + bytes > this.maxTotalBytes) {
        if (!this.evictOneGlobal(scopeKey)) break;
      }
    }

    scope.set(validName, { json, bytes, savedAt: now });
    this.totalBytes += bytes;
    this.touchScope(scopeKey, scope);
  }

  list(sessionId: string, projectId: string): string[] {
    const scopeKey = this.scopeKey(sessionId, projectId);
    const scope = this.purgeScope(scopeKey, this.now());
    if (!scope) return [];
    return [...scope.keys()].sort();
  }

  load(sessionId: string, projectId: string, name: string): Record<string, unknown> {
    const scopeKey = this.scopeKey(sessionId, projectId);
    const validName = validateName(name);
    const now = this.now();
    const scope = this.purgeScope(scopeKey, now);
    const entry = scope?.get(validName);
    if (!scope || !entry) {
      throw new Error(`MCP plan template "${validName}" not found.`);
    }

    // Refresh LRU order on active use without extending TTL.
    scope.delete(validName);
    scope.set(validName, entry);
    this.touchScope(scopeKey, scope);

    const stored = JSON.parse(entry.json) as StoredPlan | { program: Record<string, unknown> };
    if ("program" in stored)
      return {
        ...stored,
        program: { ...stored.program, arguments: {}, requestId: `tpl_${randomUUID()}` },
      };
    return {
      ...stored,
      sources: stored.sources.map((source) => ({
        ...source,
        arguments: {},
        requestId: `tpl_${randomUUID()}`,
      })),
    };
  }

  remove(sessionId: string, projectId: string, name: string): boolean {
    const scopeKey = this.scopeKey(sessionId, projectId);
    const validName = validateName(name);
    const scope = this.purgeScope(scopeKey, this.now());
    if (!scope) return false;
    const entry = scope.get(validName);
    if (!entry) return false;
    scope.delete(validName);
    this.totalBytes -= entry.bytes;
    if (scope.size === 0) this.scopes.delete(scopeKey);
    return true;
  }

  private scopeKey(sessionId: string, projectId: string): string {
    return JSON.stringify([
      validateScopeId("sessionId", sessionId),
      validateScopeId("projectId", projectId),
    ]);
  }

  private isExpired(entry: Entry, now: number): boolean {
    return elapsedSince(entry.savedAt, now) >= this.ttlMs;
  }

  private touchScope(scopeKey: string, scope: Map<string, Entry>): void {
    this.scopes.delete(scopeKey);
    this.scopes.set(scopeKey, scope);
  }

  private purgeScope(scopeKey: string, now: number): Map<string, Entry> | undefined {
    const scope = this.scopes.get(scopeKey);
    if (!scope) return undefined;
    for (const [name, entry] of scope) {
      if (this.isExpired(entry, now)) {
        scope.delete(name);
        this.totalBytes -= entry.bytes;
      }
    }
    if (scope.size === 0) {
      this.scopes.delete(scopeKey);
      return undefined;
    }
    return scope;
  }

  private purgeAll(now: number): void {
    for (const scopeKey of this.scopes.keys()) {
      this.purgeScope(scopeKey, now);
    }
  }

  private evictOldestFromScope(scopeKey: string, scope: Map<string, Entry>): boolean {
    const oldest = scope.entries().next().value as [string, Entry] | undefined;
    if (!oldest) return false;
    scope.delete(oldest[0]);
    this.totalBytes -= oldest[1].bytes;
    if (scope.size === 0) this.scopes.delete(scopeKey);
    return true;
  }

  private evictOldestScope(): void {
    const oldest = this.scopes.entries().next().value as [string, Map<string, Entry>] | undefined;
    if (!oldest) return;
    for (const entry of oldest[1].values()) {
      this.totalBytes -= entry.bytes;
    }
    this.scopes.delete(oldest[0]);
  }

  private evictOneGlobal(preferredKeepScopeKey: string): boolean {
    for (const [scopeKey, scope] of this.scopes) {
      if (scopeKey === preferredKeepScopeKey) continue;
      if (this.evictOldestFromScope(scopeKey, scope)) return true;
    }
    const ownScope = this.scopes.get(preferredKeepScopeKey);
    return ownScope ? this.evictOldestFromScope(preferredKeepScopeKey, ownScope) : false;
  }
}
