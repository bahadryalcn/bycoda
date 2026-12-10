import { truncateGraphemes } from "../../src/shared/lib/text/truncate";

const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const DEFAULT_MAX_DEPTH = 5;
const DEFAULT_MAX_PROPERTIES = 32;
const DEFAULT_MAX_ENUM_VALUES = 32;
const DEFAULT_MAX_BRANCHES = 24;
const DEFAULT_MAX_VISITS = 512;
const DEFAULT_MAX_DESCRIPTION = 120;
const MAX_KEY_GRAPHEMES = 120;
const MAX_LITERAL_GRAPHEMES = 80;
const MAX_NAME_GRAPHEMES = 200;

export type FormatSignatureOptions = {
  /** Maximum total grapheme length of the formatted output. */
  maxChars?: number;
  /** Include short inline descriptions for object properties when present. */
  includeDescriptions?: boolean;
  /** Maximum recursion depth for nested object/array/union schemas. */
  maxDepth?: number;
  /** Maximum number of object properties rendered before summarizing the remainder. */
  maxProperties?: number;
  /** Maximum number of enum literals rendered before summarizing the remainder. */
  maxEnumValues?: number;
  /** Maximum combinator/tuple/type branches rendered before summarizing the remainder. */
  maxBranches?: number;
  /** Maximum total schema nodes visited to guard against `$ref` DAG fan-out. */
  maxVisits?: number;
};

type SchemaObject = Record<string, unknown>;

type RenderContext = {
  root: SchemaObject;
  includeDescriptions: boolean;
  maxDepth: number;
  maxProperties: number;
  maxEnumValues: number;
  maxBranches: number;
  maxVisits: number;
  visits: number;
  seenRefs: Set<string>;
};

const isRecord = (value: unknown): value is SchemaObject =>
  !!value && typeof value === "object" && !Array.isArray(value);

const sanitizeInlineText = (text: string, maxGraphemes: number): string =>
  truncateGraphemes(
    text
      .replace(/[\p{Cc}\p{Cf}]+/gu, " ")
      .replace(/\s+/g, " ")
      .trim(),
    maxGraphemes,
    "",
  );

const sanitizeToolName = (name: string): string => {
  const cleaned = sanitizeInlineText(name, MAX_NAME_GRAPHEMES);
  return cleaned || "tool";
};

const formatPropertyKey = (key: string): string => {
  const bounded = truncateGraphemes(key, MAX_KEY_GRAPHEMES, "...");
  return IDENTIFIER.test(bounded) ? bounded : JSON.stringify(bounded);
};

const sanitizeComment = (text: string): string =>
  truncateGraphemes(
    text
      .replace(/[\p{Cc}\p{Cf}]+/gu, " ")
      .replace(/\s+/g, " ")
      .replaceAll("*/", "* /")
      .trim(),
    DEFAULT_MAX_DESCRIPTION,
  );

function resolveLocalRef(root: SchemaObject, ref: string): SchemaObject | undefined {
  if (!ref.startsWith("#/")) return undefined;
  let current: unknown = root;
  for (const segment of ref.slice(2).split("/")) {
    const key = segment.replaceAll("~1", "/").replaceAll("~0", "~");
    if (!isRecord(current) || !Object.hasOwn(current, key)) return undefined;
    current = current[key];
  }
  return isRecord(current) ? current : undefined;
}

function refLabel(ref: string): string {
  const raw = ref.split("/").pop() ?? "";
  return IDENTIFIER.test(raw) ? truncateGraphemes(raw, MAX_KEY_GRAPHEMES, "") : "unknown";
}

function formatLiteral(value: unknown): string {
  if (typeof value === "string")
    return JSON.stringify(truncateGraphemes(value, MAX_LITERAL_GRAPHEMES, "..."));
  if (typeof value === "number" || typeof value === "boolean" || value === null)
    return JSON.stringify(value);
  return "unknown";
}

function wrapIfComposite(typeText: string): string {
  return typeText.includes(" | ") || typeText.includes(" & ") ? `(${typeText})` : typeText;
}

function dedupeTypes(types: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of types) {
    if (!item || seen.has(item)) continue;
    seen.add(item);
    result.push(item);
  }
  return result;
}

function renderObject(schema: SchemaObject, ctx: RenderContext, depth: number): string {
  const properties = isRecord(schema.properties) ? schema.properties : undefined;
  const entries = properties ? Object.entries(properties) : [];
  const required = new Set(
    Array.isArray(schema.required)
      ? schema.required.filter((item): item is string => typeof item === "string")
      : [],
  );
  const additional = schema.additionalProperties;

  if (!entries.length) {
    if (additional === false) return "{}";
    if (isRecord(additional)) {
      return `Record<string, ${renderSchema(additional, ctx, depth + 1)}>`;
    }
    if (additional === true) return "Record<string, unknown>";
    return properties ? "{}" : "Record<string, unknown>";
  }

  const shown = entries.slice(0, ctx.maxProperties);
  const omitted = entries.length - shown.length;
  const indent = ctx.includeDescriptions ? "  ".repeat(depth + 1) : "";
  const closeIndent = ctx.includeDescriptions ? "  ".repeat(depth) : "";

  const fields = shown.map(([key, value]) => {
    const opt = required.has(key) ? "" : "?";
    const typeText = renderSchema(value, ctx, depth + 1);
    const desc =
      ctx.includeDescriptions && isRecord(value) && typeof value.description === "string"
        ? sanitizeComment(value.description)
        : "";
    const line = `${formatPropertyKey(key)}${opt}: ${typeText}`;
    return desc ? `${indent}/** ${desc} */\n${indent}${line};` : `${indent}${line}`;
  });

  if (isRecord(additional)) {
    const line = `[key: string]: ${renderSchema(additional, ctx, depth + 1)}`;
    fields.push(ctx.includeDescriptions ? `${indent}${line};` : line);
  } else if (additional === true) {
    const line = "[key: string]: unknown";
    fields.push(ctx.includeDescriptions ? `${indent}${line};` : line);
  }

  if (omitted > 0) {
    const note = `/* +${omitted} more */`;
    fields.push(ctx.includeDescriptions ? `${indent}${note}` : note);
  }

  return ctx.includeDescriptions
    ? `{\n${fields.join("\n")}\n${closeIndent}}`
    : `{ ${fields.join("; ")} }`;
}

function renderArray(schema: SchemaObject, ctx: RenderContext, depth: number): string {
  const tupleItems = Array.isArray(schema.prefixItems)
    ? schema.prefixItems
    : Array.isArray(schema.items)
      ? schema.items
      : undefined;
  if (tupleItems) {
    const shown = tupleItems.slice(0, ctx.maxBranches);
    const omitted = tupleItems.length - shown.length;
    const members = shown.map((item) => renderSchema(item, ctx, depth + 1));
    if (omitted > 0) members.push(`/* +${omitted} more */`);
    return `[${members.join(", ")}]`;
  }
  if (schema.items !== undefined) {
    const itemType = renderSchema(schema.items, ctx, depth + 1);
    return `${wrapIfComposite(itemType)}[]`;
  }
  return "unknown[]";
}

function renderPrimitiveType(
  kind: string,
  schema: SchemaObject,
  ctx: RenderContext,
  depth: number,
): string {
  if (kind === "string") return "string";
  if (kind === "number" || kind === "integer") return "number";
  if (kind === "boolean") return "boolean";
  if (kind === "null") return "null";
  if (kind === "array") return renderArray(schema, ctx, depth);
  if (kind === "object") return renderObject(schema, ctx, depth);
  return "unknown";
}

function renderCombinator(
  branches: unknown[],
  separator: " | " | " & ",
  ctx: RenderContext,
  depth: number,
): string {
  const shown = branches.slice(0, ctx.maxBranches);
  const omitted = branches.length - shown.length;
  const rendered = shown.map((branch) => {
    const item = renderSchema(branch, ctx, depth + 1);
    return separator === " & " ? wrapIfComposite(item) : item;
  });
  const parts = dedupeTypes(rendered);
  const joined = parts.join(separator) || "unknown";
  return omitted > 0 ? `${joined} /* +${omitted} more */` : joined;
}

function renderSchema(schema: unknown, ctx: RenderContext, depth: number): string {
  if (schema === true) return "unknown";
  if (schema === false) return "never";
  if (!isRecord(schema)) return "unknown";
  if (depth > ctx.maxDepth || ctx.visits >= ctx.maxVisits) return "unknown";
  ctx.visits++;

  if (typeof schema.$ref === "string") {
    if (ctx.seenRefs.has(schema.$ref)) return refLabel(schema.$ref);
    const resolved = resolveLocalRef(ctx.root, schema.$ref);
    if (!resolved) return refLabel(schema.$ref);
    ctx.seenRefs.add(schema.$ref);
    try {
      return renderSchema(resolved, ctx, depth + 1);
    } finally {
      ctx.seenRefs.delete(schema.$ref);
    }
  }

  if (Object.hasOwn(schema, "const")) return formatLiteral(schema.const);

  if (Array.isArray(schema.enum) && schema.enum.length > 0) {
    const shown = dedupeTypes(schema.enum.slice(0, ctx.maxEnumValues).map(formatLiteral));
    const omitted = schema.enum.length - ctx.maxEnumValues;
    const union = shown.join(" | ") || "unknown";
    return omitted > 0 ? `${union} /* +${omitted} more */` : union;
  }

  const unionBranches = Array.isArray(schema.anyOf)
    ? schema.anyOf
    : Array.isArray(schema.oneOf)
      ? schema.oneOf
      : undefined;
  const allOfBranches =
    Array.isArray(schema.allOf) && schema.allOf.length > 0 ? schema.allOf : undefined;
  const hasSiblingProperties =
    isRecord(schema.properties) && Object.keys(schema.properties).length > 0;

  if ((unionBranches && unionBranches.length > 0) || allOfBranches) {
    const parts: string[] = [];
    if (hasSiblingProperties) parts.push(renderObject(schema, ctx, depth));
    if (allOfBranches) parts.push(renderCombinator(allOfBranches, " & ", ctx, depth));
    if (unionBranches && unionBranches.length > 0) {
      const union = renderCombinator(unionBranches, " | ", ctx, depth);
      parts.push(parts.length > 0 ? wrapIfComposite(union) : union);
    }
    return parts.join(" & ") || "unknown";
  }

  if (Array.isArray(schema.type) && schema.type.length > 0) {
    const kinds = schema.type.filter((item): item is string => typeof item === "string");
    const shown = kinds.slice(0, ctx.maxBranches);
    const omitted = kinds.length - shown.length;
    const parts = dedupeTypes(shown.map((kind) => renderPrimitiveType(kind, schema, ctx, depth)));
    const joined = parts.join(" | ") || "unknown";
    return omitted > 0 ? `${joined} /* +${omitted} more */` : joined;
  }

  if (typeof schema.type === "string") return renderPrimitiveType(schema.type, schema, ctx, depth);
  if (isRecord(schema.properties) || schema.additionalProperties !== undefined)
    return renderObject(schema, ctx, depth);
  if (schema.items !== undefined || Array.isArray(schema.prefixItems))
    return renderArray(schema, ctx, depth);
  return "unknown";
}

function hasUnclosedBlockComment(text: string): boolean {
  const open = text.lastIndexOf("/*");
  if (open === -1) return false;
  return text.lastIndexOf("*/") < open;
}

function boundText(text: string, maxChars?: number): string {
  if (maxChars === undefined) return text;
  if (maxChars <= 3) return truncateGraphemes(text, maxChars, "");
  const trimmed = truncateGraphemes(text, maxChars, "...");
  if (trimmed === text) return text;
  if (!hasUnclosedBlockComment(trimmed)) return trimmed;
  if (maxChars <= 6) return truncateGraphemes(text, maxChars, "");
  // Close an interrupted JSDoc comment so subsequent multi-tool declarations stay uncommented.
  const withoutOpen = truncateGraphemes(text, maxChars - 6, "");
  return hasUnclosedBlockComment(withoutOpen) ? `${withoutOpen} */...` : `${withoutOpen}...`;
}

/** Converts a JSON Schema into a compact, deterministic TypeScript type representation. */
export function formatSchemaAsTypeScript(
  schema: unknown,
  options: FormatSignatureOptions = {},
): string {
  const root = isRecord(schema) ? schema : {};
  const ctx: RenderContext = {
    root,
    includeDescriptions: options.includeDescriptions ?? false,
    maxDepth: options.maxDepth ?? DEFAULT_MAX_DEPTH,
    maxProperties: options.maxProperties ?? DEFAULT_MAX_PROPERTIES,
    maxEnumValues: options.maxEnumValues ?? DEFAULT_MAX_ENUM_VALUES,
    maxBranches: options.maxBranches ?? DEFAULT_MAX_BRANCHES,
    maxVisits: options.maxVisits ?? DEFAULT_MAX_VISITS,
    visits: 0,
    seenRefs: new Set(),
  };
  return boundText(renderSchema(schema, ctx, 0), options.maxChars);
}

function isEmptyClosedObject(schema: unknown): boolean {
  if (!isRecord(schema)) return false;
  if (schema.type !== "object" && !isRecord(schema.properties)) return false;
  if (Array.isArray(schema.required) && schema.required.some((item) => typeof item === "string"))
    return false;
  const properties = isRecord(schema.properties) ? Object.keys(schema.properties) : [];
  if (properties.length > 0) return false;
  if (schema.additionalProperties === true || isRecord(schema.additionalProperties)) return false;
  return isRecord(schema.properties) || schema.additionalProperties === false;
}

function hasRequiredInput(
  schema: unknown,
  root: SchemaObject,
  seenRefs: Set<string>,
  depth = 0,
): boolean {
  if (!isRecord(schema) || depth > DEFAULT_MAX_DEPTH) return false;
  if (typeof schema.$ref === "string") {
    if (seenRefs.has(schema.$ref)) return false;
    const resolved = resolveLocalRef(root, schema.$ref);
    if (!resolved) return false;
    seenRefs.add(schema.$ref);
    try {
      return hasRequiredInput(resolved, root, seenRefs, depth + 1);
    } finally {
      seenRefs.delete(schema.$ref);
    }
  }
  if (Array.isArray(schema.required) && schema.required.some((item) => typeof item === "string"))
    return true;
  if (Array.isArray(schema.allOf)) {
    return schema.allOf
      .slice(0, DEFAULT_MAX_BRANCHES)
      .some((branch) => hasRequiredInput(branch, root, seenRefs, depth + 1));
  }
  const unionBranches = Array.isArray(schema.anyOf)
    ? schema.anyOf
    : Array.isArray(schema.oneOf)
      ? schema.oneOf
      : undefined;
  if (unionBranches && unionBranches.length > 0 && unionBranches.length <= DEFAULT_MAX_BRANCHES) {
    return unionBranches.every((branch) => hasRequiredInput(branch, root, seenRefs, depth + 1));
  }
  return false;
}

/** Formats a tool name and its JSON Schema input as a concise TypeScript function signature. */
export function formatToolSignature(
  name: string,
  inputSchema: unknown,
  options: FormatSignatureOptions = {},
): string {
  const safeName = sanitizeToolName(name);
  if (isEmptyClosedObject(inputSchema)) return boundText(`${safeName}()`, options.maxChars);
  const root = isRecord(inputSchema) ? inputSchema : {};
  const typeText = formatSchemaAsTypeScript(
    Object.keys(root).length > 0 ? root : { type: "object", additionalProperties: true },
    { ...options, maxChars: undefined },
  );
  const optional = hasRequiredInput(inputSchema, root, new Set()) ? "" : "?";
  return boundText(`${safeName}(input${optional}: ${typeText})`, options.maxChars);
}

/** Extracts top-level parameter names from a JSON Schema for search indexing. */
export function extractSchemaPropertyNames(schema: unknown, maxProps = 40): string[] {
  if (!isRecord(schema)) return [];
  const names = new Set<string>();
  const seenRefs = new Set<string>();
  let visits = 0;
  const maxVisits = 128;
  const collect = (node: unknown, depth: number) => {
    if (names.size >= maxProps || depth > 2 || visits >= maxVisits || !isRecord(node)) return;
    visits++;
    if (typeof node.$ref === "string" && !seenRefs.has(node.$ref)) {
      seenRefs.add(node.$ref);
      const resolved = resolveLocalRef(schema, node.$ref);
      if (resolved) collect(resolved, depth + 1);
    }
    if (isRecord(node.properties)) {
      for (const key of Object.keys(node.properties)) {
        names.add(key);
        if (names.size >= maxProps) return;
      }
    }
    for (const branchKey of ["allOf", "anyOf", "oneOf"] as const) {
      const branches = node[branchKey];
      if (Array.isArray(branches)) {
        for (const branch of branches) {
          collect(branch, depth + 1);
          if (names.size >= maxProps || visits >= maxVisits) return;
        }
      }
    }
  };
  collect(schema, 0);
  return [...names];
}
