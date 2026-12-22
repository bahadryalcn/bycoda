import type { Row } from "./plan-filter";

/** Reads started ahead of the program. They also bound what a loop that stops early can waste. */
const AHEAD = 8;
/** Searching a longer list for the origin of an argument would cost more than it saves. */
const MAX_ROWS = 2_000;

type Args = Record<string, unknown>;
/** `called` holds the row indexes the loop has read so far, in order. */
type Track = { rows: Row[]; field: string; argument: string; called: number[] };
const scalar = (value: unknown) => typeof value === "string" || typeof value === "number";
const comparable = (value: unknown) => value === null || typeof value !== "object";

/** The single scalar argument that differs between two otherwise equal calls. */
function changedArgument(before: Args, after: Args) {
  const keys = Object.keys(after);
  if (keys.length !== Object.keys(before).length) return undefined;
  const changed = keys.filter((key) => JSON.stringify(before[key]) !== JSON.stringify(after[key]));
  const [key] = changed;
  return changed.length === 1 && scalar(before[key]) && scalar(after[key]) ? key : undefined;
}

/**
 * Predicts the next reads of `list.map(r => m.get({id: r.id}))`. A program blocks on every read,
 * so without this a loop over 40 rows waits for 40 round trips in turn. Two calls in list order
 * start a prediction, and a call that leaves the order ends it. If the loop skips rows, only rows
 * that share what the read rows have in common and the skipped ones lack are predicted.
 */
export class Lookahead {
  private readonly lists: Row[][] = [];
  private readonly last = new Map<string, Args>();
  private readonly tracks = new Map<string, Track>();

  addRows(rows: Row[]) {
    if (rows.length > 2 && rows.length <= MAX_ROWS && !this.lists.includes(rows))
      this.lists.push(rows);
  }

  /** Arguments of the calls that probably follow this one. */
  next(alias: string, args: Args): Args[] {
    const before = this.last.get(alias);
    this.last.set(alias, args);
    const argument = before && changedArgument(before, args);
    if (!before || !argument) {
      this.tracks.delete(alias);
      return [];
    }
    let track = this.tracks.get(alias);
    const index = track?.argument === argument ? this.following(track, args[argument]) : -1;
    if (track && index > 0) track.called.push(index);
    else track = this.find(argument, before[argument], args[argument]);
    if (!track) {
      this.tracks.delete(alias);
      return [];
    }
    this.tracks.set(alias, track);
    const { field } = track;
    return this.likely(track)
      .slice(0, AHEAD)
      .flatMap((row) => (scalar(row[field]) ? [{ ...args, [argument]: row[field] }] : []));
  }

  private following({ rows, field, called }: Track, value: unknown) {
    const last = called.at(-1)!;
    return rows.findIndex((row, i) => i > last && row[field] === value);
  }

  /** The rows after the last read one that the loop will probably read. */
  private likely({ rows, called }: Track) {
    const last = called.at(-1)!;
    const rest = rows.slice(last + 1);
    const read = new Set(called);
    const skipped = rows.slice(0, last).filter((_, i) => !read.has(i));
    const traits = Object.entries(rows[last]).filter(
      ([key, value]) =>
        comparable(value) &&
        called.every((i) => rows[i][key] === value) &&
        skipped.every((row) => row[key] !== value),
    );
    if (skipped.length && traits.length)
      return rest.filter((row) => traits.every(([key, value]) => row[key] === value));
    // Rows before the first read one may be cut off by a slice. A gap without a common trait is
    // a filter this cannot follow.
    return skipped.length > called[0] ? [] : rest;
  }

  private find(argument: string, before: unknown, after: unknown): Track | undefined {
    let gap: Track | undefined;
    for (const rows of this.lists)
      for (const field of Object.keys(rows[0])) {
        const next = rows.findIndex(
          (row, i) => i > 0 && row[field] === after && rows[i - 1][field] === before,
        );
        if (next > 0) return { rows, field, argument, called: [next - 1, next] };
        const first = rows.findIndex((row) => row[field] === before);
        const second = rows.findIndex((row, i) => i > first && row[field] === after);
        // Without neighbouring rows only a field of distinct values is a safe origin.
        if (!gap && first >= 0 && second > 0 && distinct(rows, field))
          gap = { rows, field, argument, called: [first, second] };
      }
    return gap;
  }
}

const distinct = (rows: Row[], field: string) =>
  new Set(rows.map((row) => row[field])).size === rows.length;
