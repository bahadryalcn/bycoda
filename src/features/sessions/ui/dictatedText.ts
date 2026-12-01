import { graphemes } from "../../../shared/lib/text/truncate";

/** Final dictated text that could not be placed in the draft without losing or repeating words. */
export type KeptDictation = { id: string; text: string };

// The app's library typings do not include Intl.Segmenter; every supported webview has it.
type WordSegmenter = {
  segment(text: string): { containing(index: number): { index: number } | undefined };
};
const { Segmenter } = Intl as unknown as {
  Segmenter: new (locale: undefined, options: { granularity: "word" }) => WordSegmenter;
};
// Also finds words in languages without spaces, such as Japanese, Chinese and Thai.
const words = new Segmenter(undefined, { granularity: "word" });

const clean = (text: string) => text.normalize("NFC").trim().replace(/\s+/gu, " ");
/** A recognizer often ends partial text with punctuation that moves when more words follow. */
const withoutEnd = (text: string) => text.replace(/[\p{P}\s]+$/u, "");

/** Length of the start two texts share, in whole graphemes. */
function sharedStart(a: string, b: string): number {
  const other = graphemes(b);
  let length = 0;
  for (const [index, grapheme] of graphemes(a).entries()) {
    if (other[index] !== grapheme) break;
    length += grapheme.length;
  }
  return length;
}

/**
 * The part of the final text that was never on screen. `shown` is the last partial text in
 * the draft, `raw` the final text as it was recognized, and `text` the same text after the
 * dictionary, filler removal, cleanup or translation. Returns undefined when the part cannot
 * be told safely: the processing changed the text, words were revised, or the texts part in
 * the middle of a word. Nothing may then be added or dropped without the owner.
 */
export function unseenDictation(
  shown: string,
  raw: string | undefined,
  text: string,
): string | undefined {
  const final = clean(text);
  if (!final || final === clean(shown)) return "";
  if (raw === undefined || clean(raw) !== final) return undefined;
  const before = withoutEnd(clean(shown));
  const after = withoutEnd(final);
  if (!before || !after) return undefined;
  const shared = sharedStart(before, after);
  if (shared < before.length && shared < after.length) return undefined;
  const longer = before.length > after.length ? before : after;
  if (shared < longer.length && words.segment(longer).containing(shared)?.index !== shared)
    return undefined;
  // A shorter or equal final text has no words that were not on screen.
  if (shared === after.length) return "";
  // The shown text ends without this punctuation; the words start after it.
  return final.slice(shared).replace(/^[\s,.;:!?…、。，．！？；：]+/u, "");
}

type Box = { kept: readonly KeptDictation[]; notice: string };
const EMPTY: Box = { kept: [], notice: "" };
const boxes = new Map<string, Box>();
const keys = new WeakMap<HTMLTextAreaElement, string>();
const listeners = new Set<() => void>();

function keyOf(field: HTMLTextAreaElement): string {
  let key = keys.get(field);
  if (!key) keys.set(field, (key = crypto.randomUUID()));
  return key;
}

function update(field: HTMLTextAreaElement, change: Partial<Box>) {
  const key = keyOf(field);
  const next = { ...(boxes.get(key) ?? EMPTY), ...change };
  if (next.kept.length || next.notice) boxes.set(key, next);
  else boxes.delete(key);
  for (const listener of listeners) listener();
}

/**
 * Names the chat a message box belongs to, so its kept text is still there when the box is
 * opened again. It stays in memory until the app closes and is never stored.
 */
export function nameDictationBox(field: HTMLTextAreaElement, chat: string) {
  const key = `chat:${chat}`;
  const previous = keyOf(field);
  if (previous === key) return;
  keys.set(field, key);
  // A box that is reused for another chat leaves the first chat's text with that chat.
  const moved = previous.startsWith("chat:") ? undefined : boxes.get(previous);
  if (!moved) return;
  boxes.delete(previous);
  const kept = [...(boxes.get(key)?.kept ?? []), ...moved.kept];
  update(field, { kept, notice: moved.notice });
}

/** Kept text and a reason that concern one message box. The same object until they change. */
export const dictationBox = (field: HTMLTextAreaElement): Box => boxes.get(keyOf(field)) ?? EMPTY;

export function subscribeDictationBoxes(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Keeps final text for the owner, who inserts or dismisses it. */
export function keepDictation(field: HTMLTextAreaElement, id: string, text: string) {
  if (!text.trim()) return;
  const others = dictationBox(field).kept.filter((item) => item.id !== id);
  update(field, { kept: [...others, { id, text }] });
}

export function dropKeptDictation(field: HTMLTextAreaElement, id: string) {
  update(field, { kept: dictationBox(field).kept.filter((item) => item.id !== id) });
}

/** Says why a message was not sent; empty removes it. Later draft changes do not clear it. */
export function setDictationNotice(field: HTMLTextAreaElement, notice: string) {
  if (dictationBox(field).notice !== notice) update(field, { notice });
}
