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
type Names = { pattern: RegExp; to: ReadonlyMap<string, string> };
/** One pass for all names: a stored conversation can be tens of megabytes. */
const names = (pairs: Pairs, from: 0 | 1): Names => {
  const to = new Map(
    pairs.map((pair) => [`"${pair[from]}":`, `"${pair[from === 0 ? 1 : 0]}":`] as const),
  );
  return { pattern: new RegExp([...to.keys()].join("|"), "g"), to };
};
type Directions = readonly [toStored: Names, fromStored: Names];
const PLAIN: Directions = [names(KEYS, 0), names(KEYS, 1)];
const DELETION: Directions = [names(DELETION_KEYS, 0), names(DELETION_KEYS, 1)];
const namesFor = (sql: string): Directions => (DELETION_TABLE.test(sql) ? DELETION : PLAIN);

/** JSON keys are always `"name":`; the same text inside a JSON string value is escaped. */
function swap(text: string, { pattern, to }: Names): string {
  return text.replace(pattern, (key) => to.get(key)!);
}

export function toStoredParams(sql: string, params: SQLInputValue[]): SQLInputValue[] {
  const [toStored] = namesFor(sql);
  let changed: SQLInputValue[] | undefined;
  params.forEach((value, index) => {
    if (typeof value !== "string") return;
    const stored = swap(value, toStored);
    if (stored === value) return;
    changed ??= [...params];
    changed[index] = stored;
  });
  return changed ?? params;
}

export function fromStoredRow<T>(sql: string, row: T): T {
  if (!row || typeof row !== "object") return row;
  const [, fromStored] = namesFor(sql);
  for (const [key, value] of Object.entries(row as Record<string, unknown>))
    if (typeof value === "string") (row as Record<string, unknown>)[key] = swap(value, fromStored);
  return row;
}
