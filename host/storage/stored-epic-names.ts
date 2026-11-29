import type { SQLInputValue } from "node:sqlite";

/**
 * Epics were called goals when the live Host DB was written. Until the owner approves the
 * one-time conversion (work-hub plan, Faz 8), rows keep the old JSON key names: every
 * statement writes them back and reads them as epic names. Raw SQL keeps `$.goalId` paths.
 * shortcut: textual key swap on JSON text; delete this module with the stored-data conversion.
 */
const KEYS = [
  ["epicId", "goalId"],
  ["epicIds", "goalIds"],
  ["epicMissingTicks", "goalMissingTicks"],
] as const;
/** Assistant job deletion records also hold the epic snapshot itself under `goal`. */
const DELETION_KEYS = [...KEYS, ["epic", "goal"], ["epicValue", "goalValue"]] as const;
const DELETION_TABLE = /\bassistant_job_deletion/;

type Pairs = readonly (readonly [string, string])[];
const pairsFor = (sql: string): Pairs => (DELETION_TABLE.test(sql) ? DELETION_KEYS : KEYS);

/** JSON keys are always `"name":`; the same text inside a JSON string value is escaped. */
function swap(text: string, pairs: Pairs, from: 0 | 1): string {
  const marker = from === 0 ? '"epic' : '"goal';
  if (!text.includes(marker)) return text;
  let result = text;
  for (const pair of pairs)
    result = result.replaceAll(`"${pair[from]}":`, `"${pair[from === 0 ? 1 : 0]}":`);
  return result;
}

export function toStoredParams(sql: string, params: SQLInputValue[]): SQLInputValue[] {
  const pairs = pairsFor(sql);
  let changed: SQLInputValue[] | undefined;
  params.forEach((value, index) => {
    if (typeof value !== "string") return;
    const stored = swap(value, pairs, 0);
    if (stored === value) return;
    changed ??= [...params];
    changed[index] = stored;
  });
  return changed ?? params;
}

export function fromStoredRow<T>(sql: string, row: T): T {
  if (!row || typeof row !== "object") return row;
  const pairs = pairsFor(sql);
  for (const [key, value] of Object.entries(row as Record<string, unknown>))
    if (typeof value === "string") (row as Record<string, unknown>)[key] = swap(value, pairs, 1);
  return row;
}
