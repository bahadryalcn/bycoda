import { truncateGraphemes } from "../../../src/shared/lib/text/truncate";
import { row, rows } from "./assistant-turn-evidence";

/**
 * What the model of one request was told, oldest first. A provider that keeps the conversation gets
 * only what is new. Every other one reads the whole of it at each step, so older observations are
 * shortened there: first the ones a newer look at the same target replaced, then the oldest ones.
 */
type Call = { family: string; action: string; input: Record<string, unknown> };
type Entry = {
  value: Record<string, unknown>;
  text: string;
  /** Only observations of tools are ever shortened, never the owner's words or a refusal. */
  observation?: { views: string[]; replaced: boolean; short?: string };
};

/** A page of history that every provider still answers well from. */
const MAX_CHARS = 96_000;
const MIN_CHARS = 12_000;
const KEPT_TEXT = 200;
const KEPT_ENTRY = 1500;

/** Names the full views in a result. A later one with the same name shows the same thing anew. */
function views({ family, action, input }: Call, value: unknown): string[] {
  const source = row(value);
  const data = row(source?.data);
  const seen: string[] = [];
  const add = (kind: string, view: unknown) => {
    const windowId = row(view)?.windowId;
    if (typeof windowId === "string") seen.push(`${kind}:${windowId}`);
  };
  // A page, a search or a filter shows a part, so it replaces nothing.
  if (!input.cursor) add("tree", source?.snapshot);
  add("tree", source?.next);
  if (row(data?.observation)?.unavailable !== true) {
    add("tree", data?.observation);
    add("text", data?.observation);
  }
  if (action === "desktop.ocr" && !input.query && typeof input.windowId === "string")
    seen.push(`text:${input.windowId}`);
  if (seen.length) return seen;
  const { requestId: _request, ...asked } = input;
  return [`${family}:${action}:${JSON.stringify(asked)}`];
}

type Words = readonly string[];
/** A long text by its start and the lines that hold a value the model used later. */
function shortText(text: string, used: Words, room: number): string {
  if (text.length <= room) return text;
  const start = truncateGraphemes(text, room);
  const lines = used.length
    ? text
        .slice(start.length)
        .split("\n")
        .filter((line) => used.some((word) => line.toLowerCase().includes(word)))
        .slice(0, 5)
        .map((line) => truncateGraphemes(line.trim(), KEPT_TEXT))
    : [];
  return [start, ...lines].join("\n");
}
function shortValue(value: unknown, used: Words, room: number, depth = 0): unknown {
  if (typeof value === "string") return shortText(value, used, room);
  if (!value || typeof value !== "object") return value;
  if (depth > 5) return "…";
  if (Array.isArray(value)) {
    const holds = (item: unknown) => {
      const text = JSON.stringify(item)?.toLowerCase() ?? "";
      return used.some((word) => text.includes(word));
    };
    const kept = value.filter((item, index) => index < 2 || holds(item)).slice(0, 6);
    const items = kept.map((item) => shortValue(item, used, room, depth + 1));
    return kept.length < value.length ? [...items, `… ${value.length} in total`] : items;
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, shortValue(item, used, room, depth + 1)]),
  );
}
/** The outcome, whatever the size of the rest. */
function outcomeOf(value: unknown): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  const source = row(value);
  for (const part of [source, row(source?.data), row(source?.operation)])
    for (const key of ["state", "status", "ok", "verified", "reason", "delivery", "effect", "code"])
      if (part?.[key] !== undefined && result[key] === undefined)
        result[key] = shortValue(part[key], [], KEPT_TEXT);
  const steps = rows(row(source?.data)?.steps).map(({ kind, delivery }) => ({ kind, delivery }));
  return { ...result, ...(steps.length ? { steps: steps.slice(0, 20) } : {}) };
}
function shorten(entry: Entry, used: Words): string {
  const { value, ...rest } = entry.value;
  const form = (shown: unknown, room: number) =>
    JSON.stringify({
      ...(shortValue(rest, [], room) as object),
      shortened: true,
      value: shown,
    });
  for (const room of [KEPT_TEXT, 60]) {
    const text = form(shortValue(value, used, room), room);
    if (text.length <= KEPT_ENTRY) return text;
  }
  // The found lines are worth more than the shape of a large result.
  const found = shortText(JSON.stringify(value) ?? "", used, KEPT_TEXT);
  return form({ ...outcomeOf(value), preview: truncateGraphemes(found, 700) }, 60);
}

/** Values a decision wrote, to recognize the observation they came from. */
function leaves(value: unknown, depth = 0): string[] {
  if (typeof value === "string")
    return value.trim().length >= 3 && value.length <= 200 ? [value.trim().toLowerCase()] : [];
  if (typeof value === "number") return String(value).length >= 3 ? [String(value)] : [];
  if (!value || typeof value !== "object" || depth > 5) return [];
  return Object.values(value).flatMap((item) => leaves(item, depth + 1));
}

export class TurnHistory {
  private readonly entries: Entry[] = [];
  private sent = 0;
  private readonly used = new Set<string>();

  tell(value: Record<string, unknown>): void {
    this.entries.push({ value, text: JSON.stringify(value) });
  }
  /** A tool's result. `seen` is the whole of it, `value` what fits the step. */
  observe(call: Call, entry: Record<string, unknown> & { value: unknown }, seen: unknown): void {
    const shown = views(call, seen);
    for (const { observation } of this.entries)
      if (observation?.views.every((view) => shown.includes(view))) observation.replaced = true;
    this.entries.push({
      value: entry,
      text: JSON.stringify(entry),
      observation: { views: shown, replaced: false },
    });
  }
  /** The model answered: it has read everything so far and wrote these values. */
  answered(decision: unknown): void {
    this.sent = this.entries.length;
    for (const word of leaves(decision)) this.used.add(word);
  }
  /** Only what is new since the last answer. */
  get news(): string {
    return this.entries
      .slice(this.sent)
      .map(({ text }) => text)
      .join("\n");
  }
  get empty(): boolean {
    return this.entries.length === 0;
  }
  /** Everything, for a provider that remembers nothing. New entries are always complete. */
  whole(remainingTokens: number): string {
    const limit = Math.min(MAX_CHARS, Math.max(MIN_CHARS, Math.floor(remainingTokens * 1.4)));
    const latest = this.entries.findLastIndex(({ observation }) => !!observation);
    const old = this.entries.filter(
      ({ observation }, index) => observation && index < this.sent && index !== latest,
    );
    let size = this.entries.reduce((sum, entry) => sum + this.shown(entry).length + 1, 0);
    for (const replaced of [true, false])
      for (const entry of old) {
        const observation = entry.observation!;
        if (observation.short !== undefined || observation.replaced !== replaced) continue;
        if (!replaced && size <= limit) break;
        size -= entry.text.length;
        const short = shorten(entry, [...this.used]);
        observation.short = short.length < entry.text.length ? short : entry.text;
        size += observation.short.length;
      }
    return this.entries.map((entry) => this.shown(entry)).join("\n");
  }
  private shown(entry: Entry): string {
    return entry.observation?.short ?? entry.text;
  }
}
