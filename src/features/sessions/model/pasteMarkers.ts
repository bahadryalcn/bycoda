/**
 * Which place in a draft belongs to which pending paste.
 *
 * The owner can delete, undo and repeat a paste while it is read. A marker that only has to be
 * new in the draft could then belong to two pastes, and one paste's file would land at the
 * other's place. So a marker stays held until its paste is done, for all drafts together.
 *
 * Text that is too large to read at once has no marker. Its copies are counted instead.
 */

const MARKERS_PER_SLICE = 2_000;

/** The markers of one paste. */
export type MarkerHold = Set<string>;
type Field = { readonly isConnected: boolean };
type Range = { start: number; end: number };
type Draft = Range & { value: string; field?: Field };

const holds = new Set<MarkerHold>();

export function holdMarkers(): MarkerHold {
  const hold: MarkerHold = new Set();
  holds.add(hold);
  return hold;
}

/**
 * Call it once the paste can change its draft no more, however it ended. A read that still adds
 * markers afterwards adds them only to its own set, which nothing looks at.
 */
export function releaseMarkers(hold: MarkerHold) {
  holds.delete(hold);
}

/** For tests: a paste that is never released would hold its markers until the app closes. */
export function pendingPasteCount(): number {
  return holds.size;
}

/** Every marker in the text, without the address that can follow it. */
export function* markersIn(text: string, found = new Set<string>()): Generator<void, Set<string>> {
  const part = " not attached: ";
  const marker = /\[(?:Image|Text) not attached: [^[\]\n]{0,1200}\]/y;
  let count = 0;
  for (let at = text.indexOf(part); at >= 0; at = text.indexOf(part, at + part.length)) {
    marker.lastIndex = Math.max(0, at - (text[at - 1] === "t" ? 5 : 6));
    const match = marker.exec(text);
    if (match) found.add(match[0]);
    if (++count % MARKERS_PER_SLICE === 0) yield;
  }
  return found;
}

/**
 * Makes markers that are in no pending paste and not in the live draft, and holds them. With
 * `hasFile` the draft is read again, because it can change between two slices.
 */
export function* uniqueMarkers(hold: MarkerHold, currentText: () => string) {
  const taken = yield* markersIn(currentText());
  const copies = new Map<string, number>();
  const isTaken = (marker: string, hasFile: boolean) => {
    if (taken.has(marker) || (hasFile && currentText().includes(marker))) return true;
    for (const held of holds) if (held.has(marker)) return true;
    // A released paste is not among them, but its own markers must still differ.
    return hold.has(marker);
  };
  return function* (
    kind: "Image" | "Text",
    name: string,
    hasFile: boolean,
  ): Generator<void, { name: string; marker: string }> {
    let label = name;
    let copy = copies.get(name) ?? 1;
    while (isTaken(`[${kind} not attached: ${label}]`, hasFile)) {
      label = `${name} (${++copy})`;
      if (copy % MARKERS_PER_SLICE === 0) yield;
    }
    copies.set(name, copy);
    const marker = `[${kind} not attached: ${label}]`;
    hold.add(marker);
    return { name: label, marker };
  };
}

/**
 * The places of one text in one field, in order, with the pending paste at each place. Null is
 * any other copy. When their number no longer fits the draft, nobody knows which copy is gone.
 */
type Copies = { text: string; field?: Field; owners: (object | null)[] };

const tracked = new Set<Copies>();

/** Follow a change that a paste makes: `by` replaces the range. Call it before the change. */
export function followEdit({ field, value, start, end }: Draft, by: string) {
  for (const copies of tracked) {
    if (copies.field === field) move(copies, { value, start, end }, by);
    // The same draft can be in a new field by now, so a copy in the old one is not certain.
    else if (!copies.field?.isConnected && by.includes(copies.text)) copies.owners = [];
  }
}

/** The paste's text is its own marker. Call it after `followEdit` for the same change. */
export function trackCopy({ field, value, start, end }: Draft, text: string, owner: object) {
  const after = placesOf(text, value.slice(0, start) + text + value.slice(end));
  let copies = [...tracked].find((item) => field && item.field === field && item.text === text);
  if (!copies) {
    copies = { text, field, owners: after.map(() => null) };
    tracked.add(copies);
  }
  const index = after.indexOf(start);
  if (index >= 0) copies.owners[index] = owner;
}

/** Where the paste's own copy is, or -1 when it is gone or could be another copy. */
export function findCopy(owner: object, value: string): number {
  for (const { text, owners } of tracked) {
    const index = owners.indexOf(owner);
    if (index < 0) continue;
    const places = placesOf(text, value);
    return places.length === owners.length ? places[index] : -1;
  }
  return -1;
}

export function releaseCopy(owner: object) {
  for (const copies of tracked) {
    copies.owners = copies.owners.map((item) => (item === owner ? null : item));
    if (copies.owners.every((item) => !item)) tracked.delete(copies);
  }
}

function move(copies: Copies, { value, start, end }: Range & { value: string }, by: string) {
  const { text, owners } = copies;
  const before = placesOf(text, value);
  const moved = new Map<number, object | null>();
  if (before.length === owners.length)
    before.forEach((at, index) => {
      if (at + text.length <= start) moved.set(at, owners[index]);
      else if (at >= end) moved.set(at + by.length - (end - start), owners[index]);
    });
  const after = value.slice(0, start) + by + value.slice(end);
  copies.owners = placesOf(text, after).map((at) => moved.get(at) ?? null);
}

function placesOf(text: string, value: string): number[] {
  const places: number[] = [];
  if (!text) return places;
  for (let at = value.indexOf(text); at >= 0; at = value.indexOf(text, at + text.length))
    places.push(at);
  return places;
}
