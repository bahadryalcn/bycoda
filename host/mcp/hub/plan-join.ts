import { z } from "zod";
import type { Row } from "./plan-filter";
import { scalar } from "./plan-stream";

export const JOIN_SLOTS = [
  "left",
  "right",
  "third",
  "fourth",
  "fifth",
  "sixth",
  "seventh",
  "eighth",
] as const;

export const MAX_PLAN_SOURCES = JOIN_SLOTS.length;
export const MAX_JOIN_ROWS = 5000;

export type JoinSlot = (typeof JOIN_SLOTS)[number];
export type JoinKind = "inner" | "left" | "full";

export type PlanJoin = {
  kind?: JoinKind;
  left: string;
  right: string;
  third?: string;
  fourth?: string;
  fifth?: string;
  sixth?: string;
  seventh?: string;
  eighth?: string;
};

export type NormalizedJoin = {
  kind: JoinKind;
  keys: { slot: JoinSlot; path: string }[];
};

type Scalar = string | number | boolean;

const NULL_BUCKET: readonly (Row | null)[] = [null];
const JOIN_LIMIT_ERROR =
  "Join exceeds 5000 rows. Use countBy on each source and join on key for frequency comparisons.";

export function planJoinSchema(path: z.ZodString) {
  return z
    .strictObject({
      kind: z
        .enum(["inner", "left", "full"])
        .optional()
        .describe("Default inner. Left and full fill unmatched slots with null."),
      left: path,
      right: path,
      third: path.optional(),
      fourth: path.optional(),
      fifth: path.optional(),
      sixth: path.optional(),
      seventh: path.optional(),
      eighth: path.optional(),
    })
    .optional()
    .describe(
      "Required for multiple sources. Match scalar fields in source order. After countBy join on key, e.g. left.count.",
    );
}

export function validateJoin(
  sourceCount: number,
  join: PlanJoin | undefined,
): NormalizedJoin | undefined {
  if (sourceCount < 1 || sourceCount > MAX_PLAN_SOURCES) {
    throw new Error(`Plans support between 1 and ${MAX_PLAN_SOURCES} sources.`);
  }
  if (sourceCount === 1) {
    if (join) {
      throw new Error("Remove join for a single source.");
    }
    return undefined;
  }
  if (!join) {
    throw new Error(
      "Multiple sources require join with one key per source. For independent reads use separate single-source plans or program.reads.",
    );
  }
  const keys: { slot: JoinSlot; path: string }[] = [];
  for (let index = 0; index < JOIN_SLOTS.length; index++) {
    const slot = JOIN_SLOTS[index];
    const keyPath = join[slot];
    if (index < sourceCount) {
      if (!keyPath) {
        throw new Error(
          `Use distinct request IDs and one join key per source for multiple reads. Missing join.${slot}.`,
        );
      }
      keys.push({ slot, path: keyPath });
    } else if (keyPath !== undefined) {
      throw new Error(
        `Use distinct request IDs and one join key per source for multiple reads. Unexpected join.${slot}.`,
      );
    }
  }
  return { kind: join.kind ?? "inner", keys };
}

export function joinCacheKey(join: NormalizedJoin | undefined) {
  return join ? [join.kind, ...join.keys.map(({ path }) => path)] : undefined;
}

export function isSharedJoinKeySort(
  join: NormalizedJoin | undefined,
  sortBy: string,
  hasTransform: boolean,
  hasGroupBy: boolean,
) {
  return (
    sortBy === "key" &&
    !!join &&
    !hasTransform &&
    !hasGroupBy &&
    join.keys.every(({ path }) => path === "key")
  );
}

export function sharedJoinSortKey(row: Row, join: NormalizedJoin) {
  for (const { slot, path } of join.keys) {
    const value = row[slot];
    if (value && typeof value === "object" && !Array.isArray(value)) {
      return scalar(value as Row, path);
    }
  }
  throw new Error("Expected a scalar join, group or sort key.");
}

function indexRows(input: Row[], keyPath: string) {
  const index = new Map<Scalar, Row[]>();
  for (const row of input) {
    const key = scalar(row, keyPath);
    const bucket = index.get(key);
    if (bucket) bucket.push(row);
    else index.set(key, [row]);
  }
  return index;
}

function emitCartesian(
  slots: readonly JoinSlot[],
  buckets: readonly (readonly (Row | null)[])[],
  rows: Row[],
) {
  let product = 1;
  for (const bucket of buckets) {
    product *= bucket.length;
    if (rows.length + product > MAX_JOIN_ROWS) {
      throw new Error(JOIN_LIMIT_ERROR);
    }
  }
  const current: Row = {};
  function fill(index: number) {
    if (index === slots.length) {
      rows.push({ ...current });
      return;
    }
    const slot = slots[index];
    for (const item of buckets[index]) {
      current[slot] = item;
      fill(index + 1);
    }
  }
  fill(0);
}

export function joinRows(sets: Row[][], join: NormalizedJoin): Row[] {
  const count = join.keys.length;
  if (sets.length !== count || count < 2) {
    throw new Error("Join requires one row set per configured join key.");
  }
  const slots = join.keys.map(({ slot }) => slot);
  const indexes: (Map<Scalar, Row[]> | undefined)[] = [undefined];
  for (let i = 1; i < count; i++) {
    indexes.push(indexRows(sets[i], join.keys[i].path));
  }
  const rows: Row[] = [];
  const earlierKeys = join.kind === "full" ? new Set<Scalar>() : undefined;
  const maxDriver = join.kind === "full" ? count : 1;

  for (let driver = 0; driver < maxDriver; driver++) {
    const driverPath = join.keys[driver].path;
    for (const row of sets[driver]) {
      const key = scalar(row, driverPath);
      if (driver > 0 && earlierKeys?.has(key)) continue;
      if (driver === 0) earlierKeys?.add(key);

      const buckets: (readonly (Row | null)[])[] = [];
      let matched = true;
      for (let i = 0; i < count; i++) {
        if (i < driver) {
          buckets.push(NULL_BUCKET);
        } else if (i === driver) {
          buckets.push([row]);
        } else {
          const found = indexes[i]!.get(key);
          if (!found) {
            if (join.kind === "inner") {
              matched = false;
              break;
            }
            buckets.push(NULL_BUCKET);
          } else {
            buckets.push(found);
          }
        }
      }
      if (!matched) continue;
      emitCartesian(slots, buckets, rows);
    }
    if (earlierKeys && driver > 0 && driver + 1 < count) {
      for (const key of indexes[driver]!.keys()) earlierKeys.add(key);
    }
  }

  return rows;
}
