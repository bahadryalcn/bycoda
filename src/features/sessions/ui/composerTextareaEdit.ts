import { changesBetween } from "./composerInlineHistory";
import { applyComposerInlineDeletion, markComposerInlinePreview } from "./composerInlineInput";
import { dictationBox, dropKeptDictation, keepDictation, unseenDictation } from "./dictatedText";
import { attachmentTokens, findTokens, rewriteTokenMatches } from "../model/attachmentTokens";
import type { Attachment } from "../model/session";

/** Extract the whole chips that intersect the selection and renumber the copied references. */
export function selectedComposerAttachments(
  value: string,
  selectionStart: number,
  selectionEnd: number,
  attachments: Attachment[],
) {
  if (selectionStart === selectionEnd) return;
  const matches = findTokens(value, attachments).filter(
    (token) => token.start < selectionEnd && token.end > selectionStart,
  );
  if (!matches.length) return;
  const start = Math.min(selectionStart, matches[0].start);
  const end = Math.max(selectionEnd, matches[matches.length - 1].end);
  const indices = [...new Set(matches.map((match) => match.index))].sort((a, b) => a - b);
  const selected = indices.map((index) => attachments[index]);
  const tokens = attachmentTokens(selected);
  const text = rewriteTokenMatches(
    value.slice(start, end),
    matches.map((match) => ({ ...match, start: match.start - start, end: match.end - start })),
    (match) => tokens[indices.indexOf(match.index)],
  );
  return { attachments, selected, text, start, end };
}

/** Edits the textarea the way typing would, so React and every draft listener see it. */
export function applyTextareaEdit(el: HTMLTextAreaElement, text: string, caret: number) {
  el.value = text;
  el.setSelectionRange(caret, caret);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

/** Replace text in one native undo step, or apply the edit for the caller's fallback history. */
export function applyUndoableTextareaEdit(
  el: HTMLTextAreaElement,
  text: string,
  caret: number,
  applying: { current: boolean },
): boolean {
  if (applyComposerInlineDeletion(el, text, caret)) return true;
  applying.current = true;
  try {
    let native = false;
    if (el.ownerDocument.activeElement === el) {
      el.select();
      native = text
        ? Boolean(el.ownerDocument.execCommand?.("insertText", false, text))
        : Boolean(el.ownerDocument.execCommand?.("delete"));
    }
    if (!native) applyTextareaEdit(el, text, caret);
    el.setSelectionRange(caret, caret);
    return native;
  } finally {
    applying.current = false;
  }
}

/** Delete only the reference range, preserving native or CodeMirror undo history. */
export function applyMentionDeletion(
  field: HTMLTextAreaElement,
  edit: { text: string; caret: number; end: number },
) {
  if (applyComposerInlineDeletion(field, edit.text, edit.caret, "delete")) return true;
  if (field.ownerDocument.activeElement === field) {
    field.setSelectionRange(edit.caret, edit.end);
    if (field.ownerDocument.execCommand?.("delete")) return true;
  }
  applyTextareaEdit(field, edit.text, edit.caret);
  return false;
}

/** Type directly before an existing skill without joining the invocation to the new word. */
export function keepSkillBoundary(
  field: HTMLTextAreaElement,
  event: InputEvent,
  isSkillStart: (text: string, position: number) => boolean,
) {
  const { value, selectionStart: caret, selectionEnd } = field;
  const text = event.data;
  if (
    event.defaultPrevented ||
    !event.cancelable ||
    event.isComposing ||
    event.inputType !== "insertText" ||
    !text ||
    /\s$/.test(text) ||
    field.readOnly ||
    caret !== selectionEnd ||
    !/[/$]/.test(value[caret] ?? "") ||
    !isSkillStart(value, caret)
  )
    return;
  event.preventDefault();
  const end = caret + text.length;
  // The native insertion keeps this keystroke in the textarea's undo history.
  if (field.ownerDocument.execCommand?.("insertText", false, `${text} `)) {
    field.setSelectionRange(end, end);
  } else {
    applyTextareaEdit(field, `${value.slice(0, caret)}${text} ${value.slice(caret)}`, end);
  }
}

/** Inserts spoken or generated text at the caret, separated from neighboring words. */
export function insertAtCaret(el: HTMLTextAreaElement, text: string) {
  const start = el.selectionStart ?? el.value.length;
  const before = el.value.slice(0, start);
  const after = el.value.slice(el.selectionEnd ?? start);
  const inserted = `${before && !/\s$/.test(before) ? " " : ""}${text}`;
  const tail = after && !/^\s/.test(after) ? " " : "";
  applyTextareaEdit(el, before + inserted + tail + after, before.length + inserted.length);
}

/** The partial text of one utterance in a message box. */
type DictationPreview = {
  utterance: string;
  start: number;
  end: number;
  /** The whole draft when the range was last right; later edits are found against it. */
  value: string;
  /** Selected text that the first partial text replaced. */
  replaced: string;
  /** The partial text as it was last put in the draft. */
  shown: string;
  /** The owner changed, removed or sent the partial text. */
  edited: boolean;
};

const dictationPreviews = new WeakMap<HTMLTextAreaElement, DictationPreview>();
const previewListeners = new Set<() => void>();

export function subscribeDictationPreview(listener: () => void): () => void {
  previewListeners.add(listener);
  return () => previewListeners.delete(listener);
}

function setPreview(el: HTMLTextAreaElement, preview: DictationPreview | undefined) {
  if (preview) dictationPreviews.set(el, preview);
  else dictationPreviews.delete(el);
  markComposerInlinePreview(el, preview?.edited ? undefined : preview);
  notifyPreview();
}

function notifyPreview() {
  for (const listener of previewListeners) listener();
}

/** Moves the range with edits outside it. An edit inside it makes the text the owner's. */
function trackPreview(el: HTMLTextAreaElement): DictationPreview | undefined {
  const live = dictationPreviews.get(el);
  if (!live || live.edited || live.value === el.value) return live;
  const { from, to, insert } = changesBetween(live.value, el.value);
  const shift = to <= live.start ? insert.length - (to - from) : 0;
  const next = {
    ...live,
    start: live.start + shift,
    end: live.end + shift,
    value: el.value,
    edited: to > live.start && from < live.end,
  };
  dictationPreviews.set(el, next);
  return next;
}

/** Where the unedited partial text is now, for painting it faded. */
export function dictationPreviewRange(
  el: HTMLTextAreaElement,
): { start: number; end: number } | undefined {
  const live = trackPreview(el);
  if (!live?.edited) return live && { start: live.start, end: live.end };
  // A change in the rich editor could end the owner's IME input; its end updates this again.
  if (!compositions.get(el)?.active) markComposerInlinePreview(el, undefined);
  return undefined;
}

/** Replaces a range. A caret or selection elsewhere keeps its place; one at its end follows. */
function replaceKeepingSelection(
  el: HTMLTextAreaElement,
  start: number,
  end: number,
  text: string,
) {
  const { selectionStart, selectionEnd, selectionDirection, scrollTop } = el;
  const follows = selectionEnd === end;
  const move = (at: number) =>
    at >= end ? at + text.length - (end - start) : Math.min(at, start + text.length);
  el.value = el.value.slice(0, start) + text + el.value.slice(end);
  el.setSelectionRange(move(selectionStart), move(selectionEnd), selectionDirection);
  if (!follows) el.scrollTop = scrollTop;
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

type DictationUpdate = { text: string; final: boolean; raw?: string };
type Composition = {
  active: boolean;
  timer?: ReturnType<typeof setTimeout>;
  /** The latest update of each utterance, in spoken order. */
  waiting: Map<string, DictationUpdate>;
};

/** The rich editor finishes its own update up to 50 ms after IME input ends. */
const COMPOSITION_SETTLE_MS = 60;
const compositions = new WeakMap<HTMLTextAreaElement, Composition>();

/** Whether dictated text waits for IME input to end. */
export const dictatedTextHeld = (el: HTMLTextAreaElement): boolean =>
  !!compositions.get(el)?.waiting.size;

/** Holds dictated text back while the owner uses an IME, until the returned function runs. */
export function holdDictationDuringComposition(el: HTMLTextAreaElement): () => void {
  const composition: Composition = { active: false, waiting: new Map() };
  compositions.set(el, composition);
  const start = () => {
    clearTimeout(composition.timer);
    composition.active = true;
  };
  const end = () => {
    clearTimeout(composition.timer);
    composition.timer = setTimeout(() => {
      composition.active = false;
      const updates = [...composition.waiting];
      composition.waiting.clear();
      for (const [utterance, { text, final, raw }] of updates)
        writeDictatedText(el, text, final, utterance, raw);
      notifyPreview();
    }, COMPOSITION_SETTLE_MS);
  };
  el.addEventListener("compositionstart", start);
  el.addEventListener("compositionend", end);
  return () => {
    el.removeEventListener("compositionstart", start);
    el.removeEventListener("compositionend", end);
    clearTimeout(composition.timer);
    if (compositions.get(el) === composition) compositions.delete(el);
    // The box is closing, so its draft can no longer take these words.
    for (const [utterance, { text }] of composition.waiting) keepDictation(el, utterance, text);
    composition.waiting.clear();
    notifyPreview();
  };
}

/**
 * Writes dictated text into the draft. The first partial text of an utterance goes to the
 * caret. Later text of the same utterance replaces it in place, and the owner's caret stays
 * where it is. Once the owner changes, removes or sends partial text, it is never inserted
 * again. Only final text that was not shown yet is added, and when that cannot be told
 * safely, the whole final text is kept for the owner. `raw` is the final text as it was
 * recognized, before any processing. Nothing changes during IME input.
 */
export function insertDictatedText(
  el: HTMLTextAreaElement,
  text: string,
  final: boolean,
  utterance: string,
  raw?: string,
) {
  const composition = compositions.get(el);
  if (composition?.active) composition.waiting.set(utterance, { text, final, raw });
  else writeDictatedText(el, text, final, utterance, raw);
}

/** Keeps final text for the owner when the draft cannot be changed. */
export function keepDictatedText(
  el: HTMLTextAreaElement,
  text: string,
  final: boolean,
  utterance: string,
) {
  if (!final) return;
  const live = trackPreview(el);
  const shown = live?.utterance === utterance ? live : undefined;
  if (shown) setPreview(el, undefined);
  if (!shown || shown.edited || shown.shown !== text) keepDictation(el, utterance, text);
}

/** Inserts kept text at the caret without replacing a selection or splitting partial text. */
export function insertKeptDictation(el: HTMLTextAreaElement, id: string): boolean {
  const kept = dictationBox(el).kept.find((item) => item.id === id);
  if (!kept || el.readOnly || el.disabled || compositions.get(el)?.active) return false;
  const live = dictationPreviewRange(el);
  const caret = el.selectionEnd;
  insertAfter(el, kept.text, live && caret > live.start && caret < live.end ? live.end : caret);
  trackPreview(el);
  dropKeptDictation(el, id);
  notifyPreview();
  return true;
}

function insertAfter(el: HTMLTextAreaElement, text: string, caret: number) {
  el.setSelectionRange(caret, caret);
  insertAtCaret(el, text);
}

function writeDictatedText(
  el: HTMLTextAreaElement,
  text: string,
  final: boolean,
  utterance: string,
  raw: string | undefined,
) {
  const tracked = trackPreview(el);
  const live = tracked?.utterance === utterance ? tracked : undefined;
  if (live?.edited) {
    if (!final) return;
    const rest = unseenDictation(live.shown, raw, text);
    setPreview(el, undefined);
    if (rest === undefined) keepDictation(el, utterance, text);
    else if (rest) insertAfter(el, rest, el.selectionEnd);
    return;
  }
  if (!live && !text) return;
  const start = live?.start ?? el.selectionStart;
  const end = live?.end ?? el.selectionEnd;
  const replaced = live?.replaced ?? el.value.slice(start, end);
  const before = el.value.slice(0, start);
  const after = el.value.slice(end);
  const inserted = text
    ? `${before && !/\s$/.test(before) ? " " : ""}${text}${after && !/^\s/.test(after) ? " " : ""}`
    : replaced;
  // Drop the old range first: the input event below must not read it against the new text.
  dictationPreviews.delete(el);
  if (live) replaceKeepingSelection(el, start, end, inserted);
  else insertAtCaret(el, text);
  setPreview(
    el,
    final
      ? undefined
      : {
          utterance,
          start,
          end: start + inserted.length,
          value: before + inserted + after,
          replaced,
          shown: text,
          edited: false,
        },
  );
}

export function hasFiles(data: DataTransfer | null): data is DataTransfer {
  if (!data) return false;
  return (
    data.files.length > 0 ||
    [...data.types].some((type) => type === "Files" || type === "application/x-moz-file") ||
    Array.from(data.items ?? []).some((item) => item.kind === "file")
  );
}
