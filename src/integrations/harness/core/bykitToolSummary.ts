import { asRecord } from "../../../shared/lib/records";
import { displayPath } from "../../../shared/lib/paths";

export type BykitMcpCommand =
  | "batch"
  | "read"
  | "find"
  | "symbol"
  | "diff"
  | "log"
  | "json"
  | "sql";

export type BykitToolSummary = {
  previewKind: "read" | "search" | "other";
  title: string;
  path?: string;
  query?: string;
};

const BYKIT_MCP_RE =
  /^(?:mcp__bykit__|bykit:)?(?:bykit_)?(batch|read|find|symbol|diff|log|json|sql)(?::\s*([\s\S]*))?$/i;

function isBykitIdentity(raw: string): boolean {
  const text = raw.trim();
  return /^(?:mcp__bykit__|bykit:|bykit_)(?:bykit_)?(?:batch|read|find|symbol|diff|log|json|sql)(?::|\s*$)/i.test(
    text,
  );
}

/** Recognizes a bykit MCP tool id (`mcp__bykit__bykit_read`, `bykit:bykit_batch: {...}`, `bykit_find`). */
export function parseBykitMcpCall(
  raw?: string,
): { cmd: BykitMcpCommand; inlineJson?: string } | undefined {
  if (!raw) return undefined;
  const text = raw.trim();
  if (!isBykitIdentity(text)) return undefined;
  const match = BYKIT_MCP_RE.exec(text);
  if (!match) return undefined;
  const cmd = match[1]!.toLowerCase() as BykitMcpCommand;
  const inlineJson = match[2]?.trim();
  return { cmd, ...(inlineJson ? { inlineJson } : {}) };
}

function parseJsonObject(raw?: string): Record<string, unknown> | undefined {
  if (!raw || !raw.startsWith("{")) return undefined;
  try {
    return asRecord(JSON.parse(raw)) ?? undefined;
  } catch {
    return undefined;
  }
}

function str(rec: Record<string, unknown> | undefined, key: string): string | undefined {
  const value = rec?.[key];
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function firstStringArrayItem(
  rec: Record<string, unknown> | undefined,
  key: string,
): string | undefined {
  const value = rec?.[key];
  if (!Array.isArray(value)) return undefined;
  for (const item of value) {
    if (typeof item === "string" && item.trim()) return item.trim();
  }
  return undefined;
}

function shortTarget(path: string, cwd?: string): string {
  const shown = displayPath(path, cwd);
  const parts = shown.replace(/\\/g, "/").split("/").filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1]! : shown;
}

function summarizeSingle(
  cmd: BykitMcpCommand,
  input: Record<string, unknown> | undefined,
  cwd?: string,
): BykitToolSummary {
  const path =
    str(input, "path") ??
    str(input, "file") ??
    str(input, "database") ??
    firstStringArrayItem(input, "paths");

  switch (cmd) {
    case "read":
      return {
        previewKind: "read",
        ...(path ? { path } : {}),
        title: path ? `Read ${displayPath(path, cwd)}` : "Read file",
      };
    case "json":
      return {
        previewKind: "read",
        ...(path ? { path } : {}),
        title: path ? `Read ${displayPath(path, cwd)}` : "Inspect JSON",
      };
    case "diff": {
      const target = path ?? str(input, "base");
      return {
        previewKind: "read",
        ...(path ? { path } : {}),
        title: target ? `Diff ${displayPath(target, cwd)}` : "Diff",
      };
    }
    case "find": {
      const pattern = str(input, "pattern");
      const glob = firstStringArrayItem(input, "glob");
      const filesOnly = input?.files === true;
      const query = filesOnly
        ? glob && glob !== "*"
          ? glob
          : path
            ? displayPath(path, cwd)
            : "files"
        : pattern && pattern !== "*"
          ? pattern
          : (glob ?? (path ? displayPath(path, cwd) : undefined));
      return {
        previewKind: "search",
        ...(query ? { query } : {}),
        ...(path ? { path } : {}),
        title: query ? `Find ${query}` : "Find files",
      };
    }
    case "symbol": {
      const name = str(input, "name");
      return {
        previewKind: "search",
        ...(name ? { query: name } : {}),
        title: name ? `Find ${name}` : "Find symbol",
      };
    }
    case "log": {
      const match = str(input, "match");
      return {
        previewKind: match ? "search" : "read",
        ...(path ? { path } : {}),
        ...(match ? { query: match } : {}),
        title: match ? `Find ${match}` : path ? `Read ${displayPath(path, cwd)}` : "Read log",
      };
    }
    case "sql": {
      const query = str(input, "query");
      const db = str(input, "database");
      const label = db ? displayPath(db, cwd) : query;
      return {
        previewKind: "search",
        ...(db ? { path: db } : {}),
        ...(query ? { query } : {}),
        title: label ? `Query ${label}` : "Query SQL",
      };
    }
    case "batch":
      return summarizeBatch(input, cwd);
  }
}

function summarizeBatch(
  input: Record<string, unknown> | undefined,
  cwd?: string,
): BykitToolSummary {
  const rawRequests = input?.requests;
  if (!Array.isArray(rawRequests) || rawRequests.length === 0) {
    return { previewKind: "read", title: "Batch lookup" };
  }
  const items = rawRequests
    .map((item) => asRecord(item))
    .filter((item): item is Record<string, unknown> => Boolean(item));
  if (items.length === 0) {
    return { previewKind: "read", title: "Batch lookup" };
  }
  if (items.length === 1) {
    const only = items[0]!;
    const sub = str(only, "cmd")?.toLowerCase() as BykitMcpCommand | undefined;
    if (sub && sub !== "batch") return summarizeSingle(sub, only, cwd);
  }

  const readPaths: string[] = [];
  const searchQueries: string[] = [];
  let reads = 0;
  let searches = 0;
  let diffs = 0;

  for (const item of items) {
    const sub = str(item, "cmd")?.toLowerCase();
    if (sub === "read" || sub === "json") {
      reads += 1;
      const p = str(item, "path") ?? str(item, "file");
      if (p) readPaths.push(shortTarget(p, cwd));
    } else if (sub === "find" || sub === "symbol" || sub === "log" || sub === "sql") {
      searches += 1;
      const q =
        str(item, "pattern") ?? str(item, "name") ?? str(item, "match") ?? str(item, "query");
      if (q && q !== "*") searchQueries.push(q);
    } else if (sub === "diff") {
      diffs += 1;
    } else {
      reads += 1;
    }
  }

  const parts: string[] = [];
  if (reads > 0) {
    if (reads === 1 && readPaths[0]) parts.push(`Read ${readPaths[0]}`);
    else if (reads === 2 && readPaths.length === 2 && searches === 0 && diffs === 0) {
      parts.push(`Read ${readPaths[0]}, ${readPaths[1]}`);
    } else {
      parts.push(reads === 1 ? "Read 1 file" : `Read ${reads} files`);
    }
  }
  if (searches > 0) {
    if (searches === 1 && searchQueries[0]) parts.push(`Find ${searchQueries[0]}`);
    else parts.push(searches === 1 ? "1 search" : `${searches} searches`);
  }
  if (diffs > 0) {
    parts.push(diffs === 1 ? "Diff" : `${diffs} diffs`);
  }

  const title = parts.join(" · ") || `${items.length} lookups`;
  const previewKind = searches > 0 && reads === 0 && diffs === 0 ? "search" : "read";
  return {
    previewKind,
    title,
    ...(previewKind === "search" && searches === 1 && searchQueries[0]
      ? { query: searchQueries[0] }
      : {}),
  };
}

/**
 * Turns a `bykit` MCP tool call into a readable action label and preview kind
 * (`Read foo.ts`, `Find pattern`, `Read 2 files · 2 searches`) instead of raw `bykit batch bykit`.
 */
export function summarizeBykitMcpTool(
  identities: readonly (string | undefined)[],
  rawInput?: unknown,
  cwd?: string,
): BykitToolSummary | undefined {
  for (const identity of identities) {
    const parsed = parseBykitMcpCall(identity);
    if (!parsed) continue;
    const input = asRecord(rawInput) ?? parseJsonObject(parsed.inlineJson) ?? undefined;
    return summarizeSingle(parsed.cmd, input, cwd);
  }
  return undefined;
}
