function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function hasErrorMetadata(record: Record<string, unknown>): boolean {
  return record.isError === true || record.outcomeUnknown === true || record.error !== undefined;
}

const MAX_INSPECT_DEPTH = 8;

type RowInspection = {
  hasNonVacuous: boolean;
  hasZeroNumber: boolean;
  hasNonZeroNumber: boolean;
};

function inspectRowValues(value: unknown, state: RowInspection, depth = 0): void {
  if (state.hasNonVacuous && state.hasNonZeroNumber) return;
  if (value === null || value === undefined || value === false || value === "") return;
  if (typeof value === "number") {
    if (value === 0) {
      state.hasZeroNumber = true;
    } else {
      state.hasNonZeroNumber = true;
      state.hasNonVacuous = true;
    }
    return;
  }
  if (typeof value === "string" || typeof value === "boolean") {
    state.hasNonVacuous = true;
    return;
  }
  if (depth >= MAX_INSPECT_DEPTH) {
    state.hasNonVacuous = true;
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      inspectRowValues(item, state, depth + 1);
      if (state.hasNonVacuous && state.hasNonZeroNumber) return;
    }
    return;
  }
  if (isPlainRecord(value)) {
    for (const entry of Object.values(value)) {
      inspectRowValues(entry, state, depth + 1);
      if (state.hasNonVacuous && state.hasNonZeroNumber) return;
    }
    return;
  }
  state.hasNonVacuous = true;
}

function hasEmptyOrZeroRows(rows: unknown[]): boolean {
  if (rows.length === 0) return true;
  const state: RowInspection = {
    hasNonVacuous: false,
    hasZeroNumber: false,
    hasNonZeroNumber: false,
  };
  inspectRowValues(rows, state);
  return !state.hasNonVacuous || (state.hasZeroNumber && !state.hasNonZeroNumber);
}

function hasRecordedSourceReads(
  readRows: Record<string, unknown> | undefined,
): readRows is Record<string, unknown> {
  return readRows !== undefined && Object.keys(readRows).length > 0;
}

function hasEmptySourceRead(readRows: Record<string, unknown>): boolean {
  return Object.values(readRows).some(
    (count) => typeof count !== "number" || !Number.isFinite(count) || count <= 0,
  );
}

/**
 * Strip redundant success metadata from an unwrapped ByFuse execution-plan
 * value before `formatExternalMcpResult` wraps it in the untrusted MCP envelope.
 *
 * Preserves rows, tie evidence (`max`/`min`/`uniqueTop`), paging and
 * continuation metadata (`hasMore: true`, `nextOffset`, `requestId`, and
 * `total`/`matched` whenever paging or count-only makes them non-redundant),
 * `readRows` when useful (empty results, zero/vacuous aggregates, empty source
 * reads, paged slices, or requested `stats`), truthful plan-completion fields
 * (`transformApplied: true` and `hasMore: false`) on complete empty/zero
 * program answers with recorded reads, media/app/omission fields, and all error
 * or non-plan values.
 */
export function compactByfuseResult(value: unknown): unknown {
  if (!isPlainRecord(value) || hasErrorMetadata(value) || !Array.isArray(value.rows)) {
    return value;
  }

  const rows = value.rows;
  const hasCompleteFlag = value.hasMore === false;
  const hasNextOffset = value.nextOffset !== undefined;
  const totalMatchesRows = typeof value.total === "number" && value.total === rows.length;
  const complete = hasCompleteFlag && !hasNextOffset;
  const readRows = isPlainRecord(value.readRows) ? value.readRows : undefined;
  const emptyOrZeroRows = complete && readRows !== undefined && hasEmptyOrZeroRows(rows);
  // One field instead of two: the counts of reads that are known to have reached the last row.
  const everyRow = value.allRowsRead === true && readRows !== undefined;
  // Retain existing plan-completion metadata on complete empty/zero program
  // answers so callers see the transform ran on readRows and no further result
  // pages remain, without claiming upstream completeness or growing normal replies.
  const keepEmptyOrZeroProgramCompletion =
    complete &&
    value.transformApplied === true &&
    hasRecordedSourceReads(readRows) &&
    emptyOrZeroRows;
  const omitTransformApplied = !keepEmptyOrZeroProgramCompletion;
  const omitHasMore = complete && !keepEmptyOrZeroProgramCompletion;
  const omitTotal = complete && totalMatchesRows;
  const hasExtremum =
    typeof value.max === "string" ||
    typeof value.min === "string" ||
    typeof value.uniqueTop === "boolean";
  const omitMatched =
    typeof value.matched === "number" &&
    (omitTotal ||
      hasExtremum ||
      (typeof value.total === "number" && value.matched === value.total));
  const omitReadRows =
    readRows !== undefined &&
    complete &&
    omitTotal &&
    value.stats === undefined &&
    !hasEmptySourceRead(readRows) &&
    !emptyOrZeroRows;

  const out: Record<string, unknown> = {};
  let changed = false;

  for (const [key, entry] of Object.entries(value)) {
    if (everyRow && (key === "readRows" || key === "allRowsRead")) {
      if (key === "readRows") out.allRowsRead = entry;
      changed = true;
      continue;
    }
    if (key === "transformApplied" && typeof entry === "boolean" && omitTransformApplied) {
      changed = true;
      continue;
    }
    if (key === "reused" && typeof entry === "boolean") {
      changed = true;
      continue;
    }
    if (key === "hasMore" && omitHasMore) {
      changed = true;
      continue;
    }
    if (key === "total" && omitTotal) {
      changed = true;
      continue;
    }
    if (key === "matched" && omitMatched) {
      changed = true;
      continue;
    }
    if (key === "readRows" && omitReadRows) {
      changed = true;
      continue;
    }
    out[key] = entry;
  }

  return changed ? out : value;
}
