import type { Block } from "../../src/features/sessions/model/session";
import { executionUserIndex } from "../../src/features/sessions/model/executionTurn";
import { mcpExecuteCall } from "../../src/features/sessions/model/mcpExecuteCall";
import { asRecord } from "../../src/shared/lib/records";
import { truncateGraphemes } from "../../src/shared/lib/text/truncate";
import { scrubRuntimeLogText } from "../execution/runtime-logs";
import type { PlanProgress } from "../mcp/hub/execution-plan";

/** Minimum interval between live `mcp.execute` progress updates pushed to the session transcript. */
export const MCP_EXECUTE_PROGRESS_THROTTLE_MS = 150;
const MAX_STAGE_GRAPHEMES = 120;
const TOOL_ARGS_PREFIX = /^[\w.:@/-]+:\s*([{[][\s\S]*)$/;
const TERMINAL_TOOL_STATUSES = new Set([
  "completed",
  "success",
  "failed",
  "error",
  "stopped",
  "cancelled",
  "canceled",
  "interrupted",
]);

export type McpExecuteProgressSource = {
  server: string;
  tool: string;
  requestId?: string;
};

export type McpExecuteProgressTarget = {
  template?: string;
  workflow?: boolean;
  sources: McpExecuteProgressSource[];
};

export type McpExecuteProgressReporter = {
  update(detail: string): void;
  clear(replacement?: string): void;
  release(): void;
};

export type McpProgressFinishOutcome =
  | { kind: "completed" }
  | { kind: "cancelled" }
  | { kind: "failed"; error: string };

export type McpExecuteProgressPayload = {
  progress: {
    stage?: string;
    completed?: number;
    total?: number;
    stats?: {
      processedRows?: number;
      sourcePages?: number;
      cacheHits?: number;
      elapsedMs?: number;
      inputBytes?: number;
    };
  };
};

function nonNegativeNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function positiveNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

function sanitizeStage(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const cleaned = scrubRuntimeLogText(value, MAX_STAGE_GRAPHEMES * 4)
    .replace(/[\p{Cc}\p{Cf}]+/gu, " ")
    .trim();
  if (!cleaned) return undefined;
  return truncateGraphemes(cleaned, MAX_STAGE_GRAPHEMES);
}

/**
 * Projects a Host `PlanProgress` update onto the strict allowlisted `{ progress: { ... } }`
 * wire contract parsed by `mcpExecuteCall`. Never forwards rows, arguments, credentials or
 * unallowlisted fields.
 */
export function sanitizeMcpExecuteProgress(
  raw: PlanProgress | unknown,
): McpExecuteProgressPayload | undefined {
  const record = asRecord(raw);
  if (!record) return undefined;
  const stage = sanitizeStage(record.stage);
  const completed = nonNegativeNumber(record.completed);
  const total = positiveNumber(record.total);
  const rawStats = asRecord(record.stats);
  const processedRows = nonNegativeNumber(rawStats?.processedRows);
  const sourcePages = nonNegativeNumber(rawStats?.sourcePages);
  const cacheHits = nonNegativeNumber(rawStats?.cacheHits);
  const elapsedMs = nonNegativeNumber(rawStats?.elapsedMs);
  const inputBytes = nonNegativeNumber(rawStats?.inputBytes);
  const stats =
    processedRows !== undefined ||
    sourcePages !== undefined ||
    cacheHits !== undefined ||
    elapsedMs !== undefined ||
    inputBytes !== undefined
      ? {
          ...(processedRows !== undefined ? { processedRows } : {}),
          ...(sourcePages !== undefined ? { sourcePages } : {}),
          ...(cacheHits !== undefined ? { cacheHits } : {}),
          ...(elapsedMs !== undefined ? { elapsedMs } : {}),
          ...(inputBytes !== undefined ? { inputBytes } : {}),
        }
      : undefined;
  if (!stage && completed === undefined && total === undefined && !stats) return undefined;
  return {
    progress: {
      ...(stage ? { stage } : {}),
      ...(completed !== undefined ? { completed } : {}),
      ...(total !== undefined ? { total } : {}),
      ...(stats ? { stats } : {}),
    },
  };
}

/** Extracts safe source/requestId metadata for matching the active transcript tool block. */
export function extractMcpExecuteProgressTarget(
  args: Record<string, unknown>,
  workflow = false,
): McpExecuteProgressTarget {
  const sources: McpExecuteProgressSource[] = [];
  const pushSource = (raw: unknown) => {
    const entry = asRecord(raw);
    const server = typeof entry?.server === "string" ? entry.server.trim() : "";
    const tool = typeof entry?.tool === "string" ? entry.tool.trim() : "";
    const requestId =
      typeof entry?.requestId === "string" && entry.requestId.trim()
        ? entry.requestId.trim()
        : undefined;
    if (server && tool) sources.push({ server, tool, ...(requestId ? { requestId } : {}) });
  };
  if (workflow) {
    const steps = Array.isArray(args.steps) ? args.steps : [];
    for (const step of steps.slice(0, 10)) {
      const record = asRecord(step);
      if (record?.write) pushSource(record.write);
      const plan = asRecord(record?.plan);
      if (plan) sources.push(...extractMcpExecuteProgressTarget(plan).sources);
    }
    return { workflow: true, sources };
  }
  const program = asRecord(args.program);
  const reads = asRecord(program?.reads);
  if (program && reads) {
    for (const read of Object.values(reads).slice(0, 8))
      pushSource({ ...asRecord(read), requestId: program.requestId });
    return { sources };
  }
  const rawSources = Array.isArray(args.sources) ? args.sources : [];
  for (const source of rawSources) pushSource(source);
  return { sources };
}

export function isTerminalToolStatus(status: string | undefined): boolean {
  return !!status && TERMINAL_TOOL_STATUSES.has(status.trim().toLowerCase());
}

export function isRunningToolBlock(block: Block | undefined): boolean {
  return !!(
    block &&
    block.role === "tool" &&
    block.streaming !== false &&
    (!block.approval || !!block.approval.decided) &&
    block.tool?.callId &&
    !isTerminalToolStatus(block.tool.status)
  );
}

function parseCallArguments(text: string | undefined): Record<string, unknown> | undefined {
  if (!text) return undefined;
  const trimmed = text.trim();
  const raw = trimmed.startsWith("{") ? trimmed : TOOL_ARGS_PREFIX.exec(trimmed)?.[1];
  if (!raw || !raw.startsWith("{")) return undefined;
  try {
    return asRecord(JSON.parse(raw)) ?? undefined;
  } catch {
    return undefined;
  }
}

function extractBlockRequestIds(block: Block): Set<string> {
  const ids = new Set<string>();
  const addFromSources = (rawSources: unknown) => {
    if (!Array.isArray(rawSources)) return;
    for (const item of rawSources) {
      const requestId = asRecord(item)?.requestId;
      if (typeof requestId === "string" && requestId.trim()) ids.add(requestId.trim());
    }
  };
  const candidates = [
    block.tool?.preview?.inspection?.text,
    block.tool?.detail,
    block.tool?.title,
    block.text,
  ];
  for (const candidate of candidates) {
    const args = parseCallArguments(candidate);
    if (!args) continue;
    if (typeof args.requestId === "string" && args.requestId.trim()) ids.add(args.requestId.trim());
    addFromSources(args.sources);
    const input = asRecord(args.input);
    const programId = asRecord(input?.program ?? args.program)?.requestId;
    if (typeof programId === "string" && programId.trim()) ids.add(programId.trim());
    if (input) {
      if (typeof input.requestId === "string" && input.requestId.trim())
        ids.add(input.requestId.trim());
      addFromSources(input.sources);
      if (Array.isArray(input.steps)) {
        for (const step of input.steps.slice(0, 10)) {
          const rec = asRecord(step);
          const writeReq = asRecord(rec?.write)?.requestId;
          if (typeof writeReq === "string" && writeReq.trim()) ids.add(writeReq.trim());
          const plan = asRecord(rec?.plan);
          const baseId = asRecord(plan?.program)?.requestId;
          if (typeof baseId === "string" && baseId.trim()) ids.add(baseId.trim());
          addFromSources(plan?.sources);
        }
      }
    }
  }
  return ids;
}

function sameSourceList(
  a: ReadonlyArray<{ server: string; tool: string }>,
  b: ReadonlyArray<{ server: string; tool: string }>,
): boolean {
  if (a.length === 0 || a.length !== b.length) return false;
  return a.every((item, index) => item.server === b[index].server && item.tool === b[index].tool);
}

/**
 * Finds the unique running `mcp.execute` (or `mcp.workflow`) tool block in the current
 * turn matching `target`. Returns `undefined` when ambiguous so concurrent calls never
 * cross-contaminate blocks.
 */
export function findRunningMcpExecuteBlock(
  blocks: readonly Block[],
  target: McpExecuteProgressTarget,
  claimedCallIds?: ReadonlySet<string>,
): Block | undefined {
  const turn = executionUserIndex(blocks, (block) => !block.draft && !block.internal);
  const candidates: Array<{
    block: Block;
    sources: ReadonlyArray<{ server: string; tool: string }>;
  }> = [];
  for (let index = turn + 1; index < blocks.length; index++) {
    const block = blocks[index];
    if (!isRunningToolBlock(block)) continue;
    if (claimedCallIds?.has(block.tool!.callId!)) continue;
    const parsed = mcpExecuteCall(block);
    if (!parsed || parsed.phase !== "running") continue;
    if (Boolean(parsed.workflow) !== Boolean(target.workflow)) continue;
    if (parsed.template !== target.template) continue;
    candidates.push({ block, sources: parsed.sources });
  }
  if (candidates.length === 0) return undefined;

  let remaining = candidates;

  const targetRequestIds = target.sources
    .map((source) => source.requestId)
    .filter((id): id is string => !!id);
  if (targetRequestIds.length > 0) {
    const withIds = remaining.map((candidate) => ({
      ...candidate,
      blockIds: extractBlockRequestIds(candidate.block),
    }));
    const exactIdMatches = withIds.filter(
      ({ blockIds }) =>
        blockIds.size > 0 && targetRequestIds.every((requestId) => blockIds.has(requestId)),
    );
    if (exactIdMatches.length === 1) return exactIdMatches[0].block;
    if (exactIdMatches.length > 1) return undefined;

    const overlapIdMatches = withIds.filter(({ blockIds }) =>
      targetRequestIds.some((requestId) => blockIds.has(requestId)),
    );
    if (overlapIdMatches.length === 1) return overlapIdMatches[0].block;
    if (overlapIdMatches.length > 1) return undefined;

    // Exclude candidates whose explicit requestIds belong to a different call.
    remaining = withIds.filter(({ blockIds }) => blockIds.size === 0);
  }

  if (target.sources.length > 0) {
    const sourceMatches = remaining.filter(({ sources }) =>
      sameSourceList(sources, target.sources),
    );
    if (sourceMatches.length === 1) return sourceMatches[0].block;
    if (sourceMatches.length > 1) return undefined;

    // Exclude candidates whose explicit sources belong to a different call.
    remaining = remaining.filter(({ sources }) => sources.length === 0);
  }

  return remaining.length === 1 ? remaining[0].block : undefined;
}

/**
 * Leading + trailing throttled progress forwarder with strict sanitization, abort
 * handling and guaranteed timer/listener cleanup on settlement.
 */
export function createThrottledMcpProgress(options: {
  emit: (detail: string) => void;
  finish: (outcome: McpProgressFinishOutcome) => void;
  signal?: AbortSignal;
  throttleMs?: number;
  now?: () => number;
}): {
  push: (progress: PlanProgress) => void;
  finish: (outcome: McpProgressFinishOutcome) => void;
} {
  const throttleMs = options.throttleMs ?? MCP_EXECUTE_PROGRESS_THROTTLE_MS;
  const now = options.now ?? (() => performance.now());
  let closed = false;
  let lastEmitAt = Number.NEGATIVE_INFINITY;
  let lastSent: string | undefined;
  let pending: string | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const clearTimer = () => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  };

  const deliver = (serialized: string) => {
    if (closed || options.signal?.aborted) return;
    if (serialized === lastSent) return;
    lastEmitAt = now();
    lastSent = serialized;
    try {
      options.emit(serialized);
    } catch {
      // A disconnected progress observer must never alter tool execution.
    }
  };

  const finish = (outcome: McpProgressFinishOutcome) => {
    if (closed) return;
    closed = true;
    clearTimer();
    pending = undefined;
    if (options.signal && onAbort) {
      options.signal.removeEventListener("abort", onAbort);
    }
    try {
      options.finish(outcome);
    } catch {
      // Cleanup failures must not mask the tool's real outcome.
    }
  };

  const onAbort =
    options.signal && !options.signal.aborted
      ? () => {
          finish({ kind: "cancelled" });
        }
      : undefined;
  if (onAbort && options.signal) {
    options.signal.addEventListener("abort", onAbort, { once: true });
  }

  const push = (raw: PlanProgress) => {
    if (closed || options.signal?.aborted) return;
    const sanitized = sanitizeMcpExecuteProgress(raw);
    if (!sanitized) return;
    const serialized = JSON.stringify(sanitized);
    if (serialized === lastSent && pending === undefined) return;
    const elapsed = now() - lastEmitAt;
    if (sanitized.progress.stage === "completed" || elapsed >= throttleMs) {
      clearTimer();
      pending = undefined;
      deliver(serialized);
      return;
    }
    pending = serialized;
    if (timer === undefined) {
      const delay = Math.max(1, Math.ceil(throttleMs - elapsed));
      timer = setTimeout(() => {
        timer = undefined;
        const next = pending;
        pending = undefined;
        if (next !== undefined) deliver(next);
      }, delay);
      timer.unref?.();
    }
  };

  return { push, finish };
}
