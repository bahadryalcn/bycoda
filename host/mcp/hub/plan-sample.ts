type Data = Record<string, unknown>;
const isRecord = (value: unknown): value is Data =>
  !!value && typeof value === "object" && !Array.isArray(value);

const MAX_ITEMS = 12;
const MAX_KEYS = 20;
const SHOWN = 3;

/** Whether an object is a list keyed by name: many entries that are objects with the same fields. */
function isKeyedList(value: Data) {
  const items = Object.values(value);
  if (items.length <= MAX_KEYS || !items.every(isRecord)) return false;
  const fields = Object.keys(items[0]).join();
  return items.slice(0, MAX_KEYS).every((item) => Object.keys(item).join() === fields);
}

/**
 * Shortens what a reader needs only one example of. `series` cuts number lists inside rows, such
 * as the points of a chart. `sample` also cuts every other long list and keyed list in a row.
 * `cut` reports whether anything is missing.
 */
export function shortenLists(value: unknown, mode: "series" | "sample") {
  let cut = false;
  const visit = (item: unknown, inRow: boolean): unknown => {
    if (Array.isArray(item)) {
      const long = inRow && item.length > MAX_ITEMS;
      if (long && (mode === "sample" || item.every((entry) => typeof entry === "number"))) {
        cut = true;
        const shown = item.slice(0, SHOWN).map((entry) => visit(entry, true));
        return [...shown, `+${item.length - SHOWN} more`];
      }
      const rows = item.length > 1 && item.every(isRecord);
      return item.map((entry) => visit(entry, inRow || rows));
    }
    if (!isRecord(item)) return item;
    const entries = Object.entries(item);
    const keyed = mode === "sample" && isKeyedList(item);
    if (keyed) cut = true;
    return Object.fromEntries([
      ...(keyed ? entries.slice(0, SHOWN) : entries).map(([key, entry]) => [
        key,
        visit(entry, inRow),
      ]),
      ...(keyed ? [["...", `+${entries.length - SHOWN} more`]] : []),
    ]);
  };
  const shown = visit(value, mode === "sample");
  return { shown, cut };
}
