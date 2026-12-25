/** A plain decimal number. A leading zero, as in "007", marks an identifier. */
const DECIMAL = /^([+-]?)(0|[1-9]\d*)(?:\.(\d+))?$/;

export type SortKey = string | number | boolean;

/** Compares digit strings, so long identifiers and amounts keep every digit. */
function compareDecimals(a: string, b: string) {
  const [x, y] = [a, b].map((value) => {
    const [, sign, int, fraction = ""] = DECIMAL.exec(value)!;
    const digits = fraction.replace(/0+$/, "");
    const zero = int === "0" && !digits;
    return { negative: sign === "-" && !zero, int, digits };
  });
  if (x.negative !== y.negative) return x.negative ? -1 : 1;
  const size =
    x.int.length - y.int.length ||
    (x.int < y.int ? -1 : x.int > y.int ? 1 : 0) ||
    (x.digits < y.digits ? -1 : x.digits > y.digits ? 1 : 0);
  return x.negative ? -size : size;
}

/**
 * The ascending order of one column. Text that is a number in every row orders as numbers, because
 * many services send prices and counts as strings.
 */
export function keyOrder(keys: readonly unknown[]) {
  const numeric = keys.every(
    (key) => key === null || (typeof key === "string" && DECIMAL.test(key)),
  );
  return (a: SortKey, b: SortKey) => {
    if (typeof a !== typeof b) throw new Error("Mixed sort key types.");
    if (numeric) return compareDecimals(a as string, b as string);
    return a < b ? -1 : a > b ? 1 : 0;
  };
}
