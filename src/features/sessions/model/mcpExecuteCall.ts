import { asRecord } from "../../../shared/lib/records";
import {
  BYWIRE_LABEL,
  BYWIRE_RESOURCE_TOOL_PREFIX,
  bywireHasPlanOperators,
  bywireReference,
  bywireResourceTarget,
} from "../../../shared/model/bycoda-tool-guidance";
import { stripAnsi } from "../../../shared/lib/ansi";
import { bycodaHubTarget, isBycodaHubCall } from "../../../shared/model/bycodaConversationLabels";
import type { BoundFormat, t as translate } from "../../../shared/i18n";
import { toolResultTexts } from "./commandInspection";
import type { Block } from "./session";
import { isStoppedBlock, needsApproval, toolCallState } from "./transcriptActivity";

/** Optional execution metrics emitted by `mcp.execute` when `includeStats` is set. */
export type McpExecuteStats = {
  processedRows?: number;
  sourcePages?: number;
  cacheHits?: number;
  elapsedMs?: number;
  inputBytes?: number;
  outputBytes?: number;
};

/** Optional live progress reported while an MCP execute/workflow call is running. */
export type McpExecuteProgress = {
  stage?: string;
  completed?: number;
  total?: number;
  stats?: McpExecuteStats;
};

export type McpExecuteSource = {
  server: string;
  tool: string;
};

export type McpExecutePhase =
  | "running"
  | "completed"
  | "failed"
  | "stopped"
  | "cancelled"
  | "interrupted";

/** Parsed frontend view of an `mcp.execute` / MCP workflow tool call; holds actual reported values only. */
export type McpExecuteCall = {
  template?: string;
  workflow?: boolean;
  phase: McpExecutePhase;
  sources: McpExecuteSource[];
  streaming?: boolean;
  returnedRows?: number;
  matched?: number;
  total?: number;
  hasMore?: boolean;
  reused?: boolean;
  transformApplied?: boolean;
  omittedParts?: number;
  attachmentsCount?: number;
  stats?: McpExecuteStats;
  progress?: McpExecuteProgress;
  error?: string;
};

export type McpExecuteMetricKey =
  | "processedRows"
  | "rows"
  | "total"
  | "sourcePages"
  | "cacheHits"
  | "elapsedMs"
  | "inputBytes"
  | "outputBytes"
  | "attachments"
  | "hasMore";

export type McpExecuteMetricItem = {
  key: McpExecuteMetricKey;
  label: string;
  value: string;
};

const DIRECT_EXECUTE_TOOL =
  /^(?:(?:mcp__)?bycoda[-_]conversation(?:__|:)(?:bywire|conversation_mcp_(?:execute|workflow))|(?:mcp__)?bywire(?:__|:)bywire|(?:conversation:)?mcp\.(?:execute|workflow))(?::[\s\S]*)?$/i;

const TOOL_ARGS_PREFIX = /^[\w.:@/-]+:\s*([{[][\s\S]*)$/;

function nonNegativeNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function positiveNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

function parseJsonRecord(text: string | undefined): Record<string, unknown> | undefined {
  if (!text) return undefined;
  const trimmed = text.trim();
  if (!trimmed.startsWith("{")) return undefined;
  try {
    return asRecord(JSON.parse(trimmed)) ?? undefined;
  } catch {
    return undefined;
  }
}

function parseCallArguments(text: string | undefined): Record<string, unknown> | undefined {
  if (!text) return undefined;
  const trimmed = text.trim();
  const direct = parseJsonRecord(trimmed);
  if (direct) return direct;
  const match = TOOL_ARGS_PREFIX.exec(trimmed);
  return match ? parseJsonRecord(match[1]) : undefined;
}

function parseStats(raw: unknown): McpExecuteStats | undefined {
  const record = asRecord(raw);
  if (!record) return undefined;
  const processedRows = nonNegativeNumber(record.processedRows);
  const sourcePages = nonNegativeNumber(record.sourcePages);
  const cacheHits = nonNegativeNumber(record.cacheHits);
  const elapsedMs = nonNegativeNumber(record.elapsedMs);
  const inputBytes = nonNegativeNumber(record.inputBytes);
  const outputBytes = nonNegativeNumber(record.outputBytes);
  if (
    processedRows === undefined &&
    sourcePages === undefined &&
    cacheHits === undefined &&
    elapsedMs === undefined &&
    inputBytes === undefined &&
    outputBytes === undefined
  ) {
    return undefined;
  }
  return {
    ...(processedRows !== undefined ? { processedRows } : {}),
    ...(sourcePages !== undefined ? { sourcePages } : {}),
    ...(cacheHits !== undefined ? { cacheHits } : {}),
    ...(elapsedMs !== undefined ? { elapsedMs } : {}),
    ...(inputBytes !== undefined ? { inputBytes } : {}),
    ...(outputBytes !== undefined ? { outputBytes } : {}),
  };
}

export function mcpProgressStage(stage: string, t: typeof translate) {
  if (stage === "reading") return t("Reading…");
  if (stage === "processing") return t("Working…");
  if (stage === "completed") return t("Completed");
  return stage;
}

function parseProgress(raw: unknown): McpExecuteProgress | undefined {
  const record = asRecord(raw);
  if (!record) return undefined;
  const progress = asRecord(record.progress);
  const stage =
    typeof progress?.stage === "string" && progress.stage.trim()
      ? progress.stage.trim()
      : undefined;
  const completed = nonNegativeNumber(progress?.completed);
  const total = positiveNumber(progress?.total);
  const hasCounts = completed !== undefined && total !== undefined;
  const stats = parseStats(progress?.stats ?? record.stats);
  if (!stage && !hasCounts && !stats) return undefined;
  return {
    ...(stage ? { stage } : {}),
    ...(hasCounts ? { completed, total } : {}),
    ...(stats ? { stats } : {}),
  };
}

function parseSources(planInput: Record<string, unknown> | undefined): {
  sources: McpExecuteSource[];
  streaming?: boolean;
} {
  if (!planInput) return { sources: [] };
  const reads = asRecord(asRecord(planInput.program)?.reads);
  const rawSources = reads
    ? Object.values(reads).slice(0, 8)
    : Array.isArray(planInput.sources)
      ? planInput.sources
      : [];
  const sources: McpExecuteSource[] = [];
  let streaming = false;
  for (const item of rawSources) {
    let parsedItem: unknown = item;
    if (typeof item === "string" && reads) {
      const resRef = bywireResourceTarget(item, { splitPath: true, requireAt: true });
      parsedItem = resRef?.uri
        ? { server: resRef.server, tool: `${BYWIRE_RESOURCE_TOOL_PREFIX}${resRef.uri}` }
        : bywireReference(item);
    }
    const entry = asRecord(parsedItem);
    const server = typeof entry?.server === "string" ? entry.server.trim() : "";
    const rawTool =
      typeof entry?.tool === "string"
        ? entry.tool.trim()
        : typeof entry?.resource === "string"
          ? `${BYWIRE_RESOURCE_TOOL_PREFIX}${entry.resource.trim()}`
          : "";
    if (server && rawTool) sources.push({ server, tool: rawTool });
    if (entry?.stream === true) streaming = true;
  }
  return { sources, ...(streaming ? { streaming: true } : {}) };
}

function extractPlanInput(block: Block): {
  template?: string;
  workflow?: boolean;
  matchedByInput: boolean;
  sources: McpExecuteSource[];
  streaming?: boolean;
} {
  const candidates = [block.tool?.preview?.inspection?.text, block.tool?.title, block.text];
  for (const candidate of candidates) {
    const args = parseCallArguments(candidate);
    if (!args) continue;
    if (asRecord(args.reads) && isDirectExecuteIdentity(block))
      return { matchedByInput: true, ...parseSources({ program: args }) };
    if (
      typeof args.call === "string" &&
      bywireHasPlanOperators(args) &&
      isDirectExecuteIdentity(block)
    ) {
      const ref = bywireReference(args.call);
      return {
        matchedByInput: true,
        sources: ref ? [{ server: ref.server, tool: ref.tool }] : [],
        ...(args.groupBy !== undefined ? { streaming: true } : {}),
      };
    }
    if (
      typeof args.resource === "string" &&
      bywireHasPlanOperators(args) &&
      isDirectExecuteIdentity(block)
    ) {
      const resRef = bywireResourceTarget(args.resource, { splitPath: true });
      return {
        matchedByInput: true,
        sources: resRef?.uri
          ? [{ server: resRef.server, tool: `${BYWIRE_RESOURCE_TOOL_PREFIX}${resRef.uri}` }]
          : [],
        ...(args.groupBy !== undefined ? { streaming: true } : {}),
      };
    }
    if (args.id === "conversation:mcp.templates") {
      const input = asRecord(args.input);
      if (input?.operation === "run" && typeof input.name === "string")
        return { matchedByInput: true, template: input.name, sources: [] };
    }
    if (args.id === "conversation:mcp.workflow") {
      const steps = asRecord(args.input)?.steps;
      const sources = Array.isArray(steps)
        ? steps.slice(0, 10).flatMap((step) => {
            const record = asRecord(step);
            const write = asRecord(record?.write);
            return parseSources(
              write ? { sources: [write] } : (asRecord(record?.plan) ?? undefined),
            ).sources;
          })
        : [];
      return { matchedByInput: true, workflow: true, sources };
    }
    if (args.id === "conversation:mcp.execute") {
      const inner = asRecord(args.input) ?? undefined;
      return { matchedByInput: true, ...parseSources(inner) };
    }
    const hub = bycodaHubTarget("conversation_tools_call", args);
    if (hub?.action === "mcp.execute") {
      return { matchedByInput: true, ...parseSources(hub.input) };
    }
    if (
      typeof args.id === "string" &&
      args.id.startsWith("external:") &&
      (args.transform === true || (typeof args.transform === "string" && args.transform.trim()))
    ) {
      const external = hub?.tool.split(":");
      const sources =
        external && external.length >= 2 && external[0] && external.slice(1).join(":")
          ? [{ server: external[0], tool: external.slice(1).join(":") }]
          : [];
      return { matchedByInput: true, sources };
    }
    if (Array.isArray(args.sources) || asRecord(args.program)?.reads) {
      return { matchedByInput: false, ...parseSources(args) };
    }
  }
  return { matchedByInput: false, sources: [] };
}

function unwrapMcpPayload(record: Record<string, unknown> | undefined): {
  untrustedEnvelope: boolean;
  data: Record<string, unknown> | undefined;
} {
  if (!record) return { untrustedEnvelope: false, data: undefined };
  const nested = record.untrusted === true ? asRecord(record.data) : null;
  if (nested) {
    return { untrustedEnvelope: true, data: nested };
  }
  return { untrustedEnvelope: false, data: record };
}

function isHubOrMcpBlock(block: Block): boolean {
  const names = [block.tool?.preview?.title, block.tool?.title, block.tool?.kind, block.text];
  return names.some((raw) => {
    const value = raw?.trim();
    if (!value) return false;
    const head = value.split(/:\s*[{[]/, 1)[0]?.trim() ?? value;
    return (
      isBycodaHubCall(head) ||
      /^MCP Tool\b/i.test(head) ||
      /^mcp__/i.test(head) ||
      /^[\w.-]+:[\w./-]+$/.test(head)
    );
  });
}

function isDirectExecuteIdentity(block: Block): boolean {
  const previewTitle = block.tool?.preview?.title?.trim();
  const actionTitle = block.tool?.preview?.actionTitle?.trim().toLowerCase();
  const bywire = BYWIRE_LABEL.toLowerCase();
  if (actionTitle === `${bywire} search` || actionTitle === `${bywire} describe`) return false;
  if (
    actionTitle &&
    actionTitle !== "mcp execute" &&
    previewTitle &&
    !DIRECT_EXECUTE_TOOL.test(previewTitle)
  )
    return false;
  if (
    actionTitle === "mcp execute" &&
    previewTitle &&
    /conversation_mcp_execute$/i.test(previewTitle)
  ) {
    return true;
  }
  return [previewTitle, block.tool?.title, block.tool?.kind, block.text].some(
    (value) => !!value && DIRECT_EXECUTE_TOOL.test(value.trim()),
  );
}

function hasExecuteOutputSignature(
  untrustedEnvelope: boolean,
  data: Record<string, unknown> | undefined,
): boolean {
  if (!data) return false;
  const stats = parseStats(data.stats);
  if (stats && (Array.isArray(data.rows) || untrustedEnvelope)) return true;
  return (
    untrustedEnvelope &&
    Array.isArray(data.rows) &&
    (data.transformApplied === true ||
      (nonNegativeNumber(data.matched) !== undefined &&
        nonNegativeNumber(data.total) !== undefined &&
        typeof data.hasMore === "boolean"))
  );
}

function extractResultRecord(block: Block): Record<string, unknown> | undefined {
  const { output } = toolResultTexts(block);
  for (const text of output) {
    const parsed = parseJsonRecord(text);
    if (parsed) return parsed;
  }
  return undefined;
}

function extractErrorText(
  block: Block,
  data: Record<string, unknown> | undefined,
  failed: boolean,
): string | undefined {
  const { error } = toolResultTexts(block);
  if (error?.trim()) return error.trim();
  if (data?.isError === true) {
    if (typeof data.error === "string" && data.error.trim()) return data.error.trim();
    if (typeof data.message === "string" && data.message.trim()) return data.message.trim();
  }
  if (failed && block.tool?.detail?.trim()) return block.tool.detail.trim();
  return undefined;
}

/**
 * Recognizes an `mcp.execute` (or transform-routed MCP plan) tool block and extracts only
 * actually reported lifecycle, progress, metrics and errors. Never invents missing stats.
 */
export function mcpExecuteCall(block: Block, requireIdentity = false): McpExecuteCall | undefined {
  if (block.role !== "tool" || needsApproval(block)) return undefined;

  const direct = isDirectExecuteIdentity(block);
  const mcpOrHub = direct || isHubOrMcpBlock(block);
  if (!mcpOrHub) return undefined;

  const inputInfo = extractPlanInput(block);
  const rawResult = extractResultRecord(block);
  const { untrustedEnvelope, data } = unwrapMcpPayload(rawResult);
  const outputMatch =
    !direct && !inputInfo.matchedByInput && hasExecuteOutputSignature(untrustedEnvelope, data);

  if (!direct && !inputInfo.matchedByInput && (requireIdentity || !outputMatch)) return undefined;

  const rawStatus = block.tool?.status?.toLowerCase() ?? "";
  const state = toolCallState(block);
  const dataError = data?.isError === true;

  let phase: McpExecutePhase;
  if (isStoppedBlock(block)) {
    phase = "stopped";
  } else if (rawStatus === "cancelled" || rawStatus === "canceled") {
    phase = "cancelled";
  } else if (rawStatus === "interrupted") {
    phase = "interrupted";
  } else if (state === "rejected" || dataError) {
    phase = "failed";
  } else if (state === "pending") {
    phase = "running";
  } else {
    phase = "completed";
  }

  // A running call's detail can hold its request arguments rather than a result;
  // only read explicit live progress/stats fields while running.
  const progress = phase === "running" ? parseProgress(data) : undefined;
  const stats = phase === "running" ? progress?.stats : parseStats(data?.stats);
  const returnedRows =
    phase !== "running" && Array.isArray(data?.rows) ? data.rows.length : undefined;
  const matched = phase !== "running" ? nonNegativeNumber(data?.matched) : undefined;
  const total = phase !== "running" ? nonNegativeNumber(data?.total) : undefined;
  const hasMore =
    phase !== "running" && typeof data?.hasMore === "boolean" ? data.hasMore : undefined;
  const reused = phase !== "running" && data?.reused === true ? true : undefined;
  const transformApplied =
    phase !== "running" && data?.transformApplied === true ? true : undefined;
  const omittedParts = phase !== "running" ? positiveNumber(data?.omittedParts) : undefined;
  const attachmentsCount =
    phase !== "running" && Array.isArray(data?.attachments) && data.attachments.length > 0
      ? data.attachments.length
      : undefined;
  const error = extractErrorText(block, data, phase === "failed");

  return {
    phase,
    ...(inputInfo.template ? { template: inputInfo.template } : {}),
    ...(inputInfo.workflow ||
    (direct &&
      [block.tool?.preview?.title, block.tool?.title, block.tool?.kind, block.text].some(
        (value) => value && /mcp[._]workflow\b/i.test(value),
      ))
      ? { workflow: true }
      : {}),
    sources: inputInfo.sources,
    ...(inputInfo.streaming ? { streaming: true } : {}),
    ...(returnedRows !== undefined ? { returnedRows } : {}),
    ...(matched !== undefined ? { matched } : {}),
    ...(total !== undefined ? { total } : {}),
    ...(hasMore !== undefined ? { hasMore } : {}),
    ...(reused ? { reused } : {}),
    ...(transformApplied ? { transformApplied } : {}),
    ...(omittedParts !== undefined ? { omittedParts } : {}),
    ...(attachmentsCount !== undefined ? { attachmentsCount } : {}),
    ...(stats ? { stats } : {}),
    ...(progress ? { progress } : {}),
    ...(error ? { error } : {}),
  };
}

/** Readable title for an `mcp.execute` row, naming actual sources when recorded. */
export function mcpExecuteLabel(call: McpExecuteCall): string {
  const base = BYWIRE_LABEL;
  if (call.workflow) return `${base} · mcp.workflow`;
  if (call.template) return `${base} · mcp.templates · ${call.template}`;
  if (!call.sources.length) return `${base} · mcp.execute`;
  const names = call.sources.map((source) => `${source.server}/${source.tool}`).join(", ");
  return `${base} · ${names}`;
}

/** Formats an actual duration in milliseconds through `src/shared/i18n`, preserving sub-second precision. */
export function formatMcpExecuteDuration(
  elapsedMs: number,
  format: Pick<BoundFormat, "formatNumber" | "formatDuration">,
): string {
  if (elapsedMs < 1000) {
    return format.formatNumber(Math.round(elapsedMs), {
      style: "unit",
      unit: "millisecond",
      unitDisplay: "short",
    });
  }
  return format.formatDuration(elapsedMs);
}

/**
 * Structured metric items for actually present values only. Missing fields are omitted
 * rather than defaulted to zero or estimated.
 */
export function mcpExecuteMetricItems(
  call: McpExecuteCall,
  t: typeof translate,
  format: Pick<BoundFormat, "formatNumber" | "formatBytes" | "formatDuration">,
): McpExecuteMetricItem[] {
  const items: McpExecuteMetricItem[] = [];
  const stats = call.stats;

  if (stats?.processedRows !== undefined) {
    items.push({
      key: "processedRows",
      label: t("Rows"),
      value: format.formatNumber(stats.processedRows),
    });
    if (call.total !== undefined && call.total !== stats.processedRows) {
      items.push({
        key: "total",
        label: t("Total"),
        value: format.formatNumber(call.total),
      });
    }
  } else if (call.returnedRows !== undefined) {
    const value =
      call.total !== undefined && call.total !== call.returnedRows
        ? t("{p0} of {p1}", {
            p0: format.formatNumber(call.returnedRows),
            p1: format.formatNumber(call.total),
          })
        : format.formatNumber(call.returnedRows);
    items.push({ key: "rows", label: t("Rows"), value });
  } else if (call.total !== undefined) {
    items.push({
      key: "total",
      label: t("Total"),
      value: format.formatNumber(call.total),
    });
  }

  if (stats?.sourcePages !== undefined) {
    items.push({
      key: "sourcePages",
      label: t("Page"),
      value: format.formatNumber(stats.sourcePages),
    });
  }
  if (stats?.cacheHits !== undefined) {
    items.push({
      key: "cacheHits",
      label: t("Cache"),
      value: format.formatNumber(stats.cacheHits),
    });
  }
  if (stats?.elapsedMs !== undefined) {
    items.push({
      key: "elapsedMs",
      label: t("Duration"),
      value: formatMcpExecuteDuration(stats.elapsedMs, format),
    });
  }
  if (stats?.inputBytes !== undefined) {
    const formatted = format.formatBytes(stats.inputBytes);
    if (formatted) items.push({ key: "inputBytes", label: t("Input"), value: formatted });
  }
  if (stats?.outputBytes !== undefined) {
    const formatted = format.formatBytes(stats.outputBytes);
    if (formatted) items.push({ key: "outputBytes", label: t("Output"), value: formatted });
  }
  if (call.attachmentsCount !== undefined) {
    items.push({
      key: "attachments",
      label: t("Attachments"),
      value: format.formatNumber(call.attachmentsCount),
    });
  }
  if (call.hasMore) {
    items.push({ key: "hasMore", label: t("More"), value: "" });
  }

  return items;
}

/** First readable error line for a collapsed failed row. */
export function mcpExecuteErrorLine(error: string): string {
  return stripAnsi(error).trim().split("\n", 1)[0]?.trim() ?? "";
}
