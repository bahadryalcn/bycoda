import { truncateCodeUnits, truncateGraphemes } from "../../../src/shared/lib/text/truncate";
import type { ReviewGuideStop } from "../../../src/shared/model/host-contracts/pull-requests";

/** Bounds of a written guide; the contract allows a little more so "Other files" always fits. */
export const GUIDE_LIMITS = {
  /** Stops kept from the model's answer; "Other files" may follow as one more. */
  stops: 8,
  excerptLines: 25,
  excerpts: 20,
  files: 500,
  notes: 40,
  questions: 10,
} as const;

export const OTHER_FILES_TITLE = "Other files";

export type LineRange = { start: number; end: number };
/** Changed line ranges of one file: `old` in the base, `new` in the head. */
export type FileHunks = { old: LineRange[]; new: LineRange[] };
/** What `git diff base...head` changed: paths in diff order and their exact hunks. */
export type GuideDiff = { files: string[]; hunks: Map<string, FileHunks> };

type Excerpt = ReviewGuideStop["excerpts"][number];
type Side = Excerpt["side"];
const ATTENTION_KINDS = ["tradeoff", "contract", "product", "risk", "accessibility"] as const;
type AttentionKind = (typeof ATTENTION_KINDS)[number];

/** At most `max` graphemes and never more than `max` code units (the contract counts units). */
function clip(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  return truncateCodeUnits(truncateGraphemes(value.trim(), max), max);
}

const ENCODER = new TextEncoder();

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

const lineNumber = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 1 && value <= 2_147_483_647
    ? value
    : undefined;

/** Paths of `git diff --name-only -z`, in order and without repeats. */
export function parseNameOnly(output: string): string[] {
  return [...new Set(output.split("\0").filter((path) => path.length > 0))];
}

/** Undoes git's C-style quoting of a path with special characters (`core.quotePath`). */
export function unquoteGitPath(raw: string): string {
  if (!raw.startsWith('"') || !raw.endsWith('"') || raw.length < 2) return raw;
  const body = raw.slice(1, -1);
  const bytes: number[] = [];
  const escapes: Record<string, number> = {
    a: 7,
    b: 8,
    t: 9,
    n: 10,
    v: 11,
    f: 12,
    r: 13,
    '"': 34,
    "\\": 92,
  };
  for (let index = 0; index < body.length; index++) {
    const char = body[index]!;
    if (char !== "\\") {
      bytes.push(...ENCODER.encode(char));
      continue;
    }
    const next = body[index + 1] ?? "";
    const octal = /^[0-7]{3}/.exec(body.slice(index + 1, index + 4));
    if (octal) {
      bytes.push(Number.parseInt(octal[0], 8));
      index += 3;
    } else if (next in escapes) {
      bytes.push(escapes[next]!);
      index += 1;
    } else bytes.push(92);
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(new Uint8Array(bytes));
}

/** The path of a `--- a/x` or `+++ b/x` line, or null for `/dev/null`. */
function headerPath(rest: string, prefix: "a/" | "b/"): string | null {
  const raw = unquoteGitPath(rest.endsWith("\t") ? rest.slice(0, -1) : rest);
  if (raw === "/dev/null") return null;
  return raw.startsWith(prefix) ? raw.slice(prefix.length) : raw;
}

/**
 * The changed line ranges of a `git diff --unified=0 --src-prefix=a/ --dst-prefix=b/` patch, by
 * path (the new path; the old one for a deletion). Hunk bodies are counted, so a removed line
 * that reads like a header (`--- x`) is never taken for one.
 */
export function parseZeroContextHunks(patch: string): Map<string, FileHunks> {
  const files = new Map<string, FileHunks>();
  let oldPath: string | null = null;
  let current: FileHunks | undefined;
  let oldLeft = 0;
  let newLeft = 0;
  for (const line of patch.split("\n")) {
    if (oldLeft > 0 || newLeft > 0) {
      if (line.startsWith("-")) oldLeft--;
      else if (line.startsWith("+")) newLeft--;
      else if (line.startsWith(" ")) {
        oldLeft--;
        newLeft--;
      }
      // `\ No newline at end of file` counts for neither side.
      continue;
    }
    if (line.startsWith("diff --git ")) {
      oldPath = null;
      current = undefined;
    } else if (line.startsWith("--- ")) oldPath = headerPath(line.slice(4), "a/");
    else if (line.startsWith("+++ ")) {
      const path = headerPath(line.slice(4), "b/") ?? oldPath;
      if (!path) continue;
      current = files.get(path) ?? { old: [], new: [] };
      files.set(path, current);
    } else if (line.startsWith("@@ ") && current) {
      const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
      if (!match) continue;
      const oldStart = Number(match[1]);
      const oldCount = match[2] === undefined ? 1 : Number(match[2]);
      const newStart = Number(match[3]);
      const newCount = match[4] === undefined ? 1 : Number(match[4]);
      if (oldCount > 0) current.old.push({ start: oldStart, end: oldStart + oldCount - 1 });
      if (newCount > 0) current.new.push({ start: newStart, end: newStart + newCount - 1 });
      oldLeft = oldCount;
      newLeft = newCount;
    }
  }
  return files;
}

/** The JSON object of a model answer, with or without a code fence or words around it. */
export function parseGuideJson(output: string): unknown {
  const start = output.indexOf("{");
  const end = output.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("The model's answer held no JSON object.");
  try {
    return JSON.parse(output.slice(start, end + 1));
  } catch {
    throw new Error("The model's answer was not valid JSON.");
  }
}

/** A path as the diff names it: the model may add `./`, `a/` or `b/`, or use backslashes. */
function knownPath(value: unknown, known: ReadonlySet<string>): string | undefined {
  if (typeof value !== "string") return undefined;
  const path = value.trim().replace(/\\/g, "/").replace(/^\.\//, "");
  if (known.has(path)) return path;
  const unprefixed = path.replace(/^[ab]\//, "");
  return known.has(unprefixed) ? unprefixed : undefined;
}

/** The excerpt's part inside the changed hunk it overlaps most, at most 25 lines. */
export function clampToHunks(range: LineRange, hunks: readonly LineRange[]): LineRange | undefined {
  let best: LineRange | undefined;
  let bestOverlap = 0;
  for (const hunk of hunks) {
    const overlap = Math.min(range.end, hunk.end) - Math.max(range.start, hunk.start) + 1;
    if (overlap > bestOverlap) {
      best = hunk;
      bestOverlap = overlap;
    }
  }
  if (!best) return undefined;
  const start = Math.max(range.start, best.start);
  const end = Math.min(range.end, best.end, start + GUIDE_LIMITS.excerptLines - 1);
  return { start, end };
}

function excerpts(raw: unknown, diff: GuideDiff, known: ReadonlySet<string>): Excerpt[] {
  const kept: Excerpt[] = [];
  const seen = new Set<string>();
  for (const item of list(raw)) {
    const value = record(item);
    const path = knownPath(value.path, known);
    let start = lineNumber(value.start);
    let end = lineNumber(value.end) ?? start;
    if (!path || start === undefined || end === undefined) continue;
    if (end < start) [start, end] = [end, start];
    const side: Side = value.side === "old" ? "old" : "new";
    const range = clampToHunks({ start, end }, diff.hunks.get(path)?.[side] ?? []);
    if (!range) continue;
    const key = `${path}\0${side}\0${range.start}\0${range.end}`;
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push({ path, side, ...range, caption: clip(value.caption, 500) });
    if (kept.length >= GUIDE_LIMITS.excerpts) break;
  }
  return kept;
}

function files(raw: unknown, known: ReadonlySet<string>): ReviewGuideStop["files"] {
  const kept = new Map<string, ReviewGuideStop["files"][number]>();
  for (const item of list(raw)) {
    const value = typeof item === "string" ? { path: item } : record(item);
    const path = knownPath(value.path, known);
    if (!path || kept.has(path)) continue;
    const note = clip(value.note, 1_000);
    kept.set(path, note ? { path, note } : { path });
    if (kept.size >= GUIDE_LIMITS.files) break;
  }
  return [...kept.values()];
}

/** Notes stay only on a line one of the stop's own excerpts shows. */
function notes(
  raw: unknown,
  shown: readonly Excerpt[],
  known: ReadonlySet<string>,
): ReviewGuideStop["notes"] {
  const kept: ReviewGuideStop["notes"] = [];
  for (const item of list(raw)) {
    const value = record(item);
    const path = knownPath(value.path, known);
    const line = lineNumber(value.line);
    const title = clip(value.title, 200);
    const body = clip(value.body, 4_000);
    if (!path || line === undefined || (!title && !body)) continue;
    if (
      !shown.some(
        (excerpt) => excerpt.path === path && excerpt.start <= line && line <= excerpt.end,
      )
    )
      continue;
    kept.push({ path, line, title, body });
    if (kept.length >= GUIDE_LIMITS.notes) break;
  }
  return kept;
}

function attention(raw: unknown): ReviewGuideStop["attention"] {
  const value = record(raw);
  const kind = value.kind;
  const note = clip(value.note, 1_000);
  if (!note || typeof kind !== "string" || !ATTENTION_KINDS.includes(kind as AttentionKind))
    return null;
  return { kind: kind as AttentionKind, note };
}

function questions(raw: unknown): string[] {
  return list(raw)
    .map((item) => clip(item, 1_000))
    .filter((item) => item.length > 0)
    .slice(0, GUIDE_LIMITS.questions);
}

/**
 * The model's stops checked against the diff: unknown paths go, excerpts shrink to the changed
 * hunk they overlap (at most 25 lines), notes stay only inside an excerpt, stops left with no
 * file go, and every changed file no stop placed lands in a last "Other files" stop.
 * Throws when no stop survives, so a useless answer fails the run instead of being saved.
 */
export function normalizeGuideStops(raw: unknown, diff: GuideDiff): ReviewGuideStop[] {
  const known = new Set(diff.files);
  const source = Array.isArray(raw) ? raw : list(record(raw).stops);
  const stops: ReviewGuideStop[] = [];
  for (const item of source) {
    if (stops.length >= GUIDE_LIMITS.stops) break;
    const value = record(item);
    const title = clip(value.title, 200);
    if (!title) continue;
    const shown = excerpts(value.excerpts, diff, known);
    const placed = files(value.files, known);
    if (!shown.length && !placed.length) continue;
    stops.push({
      title,
      summary: clip(value.summary, 4_000),
      attention: attention(value.attention),
      excerpts: shown,
      files: placed,
      notes: notes(value.notes, shown, known),
      questions: questions(value.questions),
    });
  }
  if (!stops.length) throw new Error("The model's answer held no stop about the changed files.");
  const placed = new Set(
    stops.flatMap((stop) => [
      ...stop.files.map((file) => file.path),
      ...stop.excerpts.map((excerpt) => excerpt.path),
    ]),
  );
  const rest = diff.files.filter((path) => !placed.has(path)).slice(0, GUIDE_LIMITS.files);
  if (rest.length)
    stops.push({
      title: OTHER_FILES_TITLE,
      summary: "",
      attention: null,
      excerpts: [],
      files: rest.map((path) => ({ path })),
      notes: [],
      questions: [],
    });
  return stops;
}
