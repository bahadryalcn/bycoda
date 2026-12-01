// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
import {
  dictationPreviewRange,
  dictatedTextHeld,
  holdDictationDuringComposition,
  insertAtCaret,
  insertDictatedText,
  insertKeptDictation,
  keepDictatedText,
  subscribeDictationPreview,
} from "./composerTextareaEdit";
import { dictationBox } from "./dictatedText";

function textarea(value: string, start: number, end = start) {
  const el = document.createElement("textarea");
  el.value = value;
  el.setSelectionRange(start, end);
  return el;
}

it("inserts dictated text at the caret with word spacing and notifies draft listeners", () => {
  const el = textarea("Fix the bug", 7);
  const input = vi.fn();
  el.addEventListener("input", input);
  insertAtCaret(el, "login");
  expect(el.value).toBe("Fix the login bug");
  expect(el.selectionStart).toBe("Fix the login".length);
  expect(input).toHaveBeenCalledOnce();
});

it("appends to an empty or space-ended draft and replaces a selection", () => {
  const empty = textarea("", 0);
  insertAtCaret(empty, "Merhaba");
  expect(empty.value).toBe("Merhaba");
  const spaced = textarea("Merhaba ", 8);
  insertAtCaret(spaced, "dünya");
  expect(spaced.value).toBe("Merhaba dünya");
  const selected = textarea("Run old tests now", 4, 13);
  insertAtCaret(selected, "all");
  expect(selected.value).toBe("Run all now");
});

it("replaces a live dictation preview in place with each update and the final text", () => {
  const el = textarea("Fix bug", 3);
  insertDictatedText(el, "the", false, "one");
  expect(el.value).toBe("Fix the bug");
  insertDictatedText(el, "the login", false, "one");
  expect(el.value).toBe("Fix the login bug");
  insertDictatedText(el, "the logout", true, "one");
  expect(el.value).toBe("Fix the logout bug");
  // The final text is ordinary text: the next phrase is inserted at the caret.
  insertDictatedText(el, "page", true, "two");
  expect(el.value).toBe("Fix the logout page bug");
});

it("restores replaced text when the sound was not speech, and keeps foreign partial text", () => {
  const el = textarea("Run old tests", 4, 7);
  insertDictatedText(el, "uh", false, "one");
  expect(el.value).toBe("Run uh tests");
  insertDictatedText(el, "", true, "one");
  expect(el.value).toBe("Run old tests");
  el.setSelectionRange(13, 13);
  insertDictatedText(el, "left", false, "two");
  insertDictatedText(el, "new", true, "three");
  expect(el.value).toBe("Run old tests left new");
});

it("follows typing around the partial text and leaves the owner's caret alone", () => {
  const el = textarea("Fix", 3);
  insertDictatedText(el, "the", false, "one");
  el.value = "Please fix the";
  el.setSelectionRange(6, 6);
  expect(dictationPreviewRange(el)).toEqual({ start: 10, end: 14 });
  insertDictatedText(el, "the login page", false, "one");
  expect(el.value).toBe("Please fix the login page");
  expect([el.selectionStart, el.selectionEnd]).toEqual([6, 6]);
  el.value += " today";
  el.setSelectionRange(0, 6);
  insertDictatedText(el, "the logout page", true, "one");
  expect(el.value).toBe("Please fix the logout page today");
  expect([el.selectionStart, el.selectionEnd]).toEqual([0, 6]);
});

it("never inserts partial text again after the owner edits, deletes or sends it", () => {
  const el = textarea("Hello", 5);
  insertDictatedText(el, "world", false, "one");
  el.value = "Hello World";
  el.setSelectionRange(11, 11);
  expect(dictationPreviewRange(el)).toBeUndefined();
  insertDictatedText(el, "world again", false, "one");
  expect(el.value).toBe("Hello World");
  // Only words that were never on screen are added.
  insertDictatedText(el, "world again", true, "one", "world again");
  expect(el.value).toBe("Hello World again");

  const sent = textarea("", 0);
  insertDictatedText(sent, "fix the", false, "two");
  sent.value = "";
  insertDictatedText(sent, "fix the", true, "two");
  expect(sent.value).toBe("");
});

it("reports the faded range until the text is final", () => {
  const el = textarea("Fix", 3);
  const changed = vi.fn();
  const stop = subscribeDictationPreview(changed);
  insertDictatedText(el, "the", false, "one");
  expect(dictationPreviewRange(el)).toEqual({ start: 3, end: 7 });
  insertDictatedText(el, "the", true, "one");
  expect(dictationPreviewRange(el)).toBeUndefined();
  expect(changed).toHaveBeenCalledTimes(2);
  stop();
});

it.each([
  ["Japanese", "今日は", "今日はいい天気です", "いい天気です"],
  ["Chinese", "我想买", "我想买一本书", "一本书"],
])(
  "adds the later words of one phrase after the owner cleared it: %s",
  (_name, shown, final, rest) => {
    const el = textarea("", 0);
    insertDictatedText(el, shown, false, "one");
    el.value = "";
    insertDictatedText(el, final, true, "one", final);
    expect(el.value).toBe(rest);
    expect(dictationBox(el).kept).toEqual([]);
  },
);

it("keeps the whole final text when it cannot be placed, and inserts it with one action", () => {
  const el = textarea("", 0);
  insertDictatedText(el, "um so um I think", false, "one");
  el.value = "Later";
  el.setSelectionRange(0, 5);
  insertDictatedText(el, "so I think we should go", true, "one", "um so um I think we should go");
  expect(el.value).toBe("Later");
  expect(dictationBox(el).kept).toEqual([{ id: "one", text: "so I think we should go" }]);
  el.readOnly = true;
  expect(insertKeptDictation(el, "one")).toBe(false);
  el.readOnly = false;
  // The owner's selection is never replaced.
  expect(insertKeptDictation(el, "one")).toBe(true);
  expect(el.value).toBe("Later so I think we should go");
  expect(dictationBox(el).kept).toEqual([]);
  expect(insertKeptDictation(el, "one")).toBe(false);
});

it("inserts kept text after the partial text of a running phrase, which still settles", () => {
  const el = textarea("", 0);
  keepDictatedText(el, "kept words", true, "old");
  insertDictatedText(el, "open the", false, "new");
  el.setSelectionRange(4, 4);
  insertKeptDictation(el, "old");
  expect(el.value).toBe("open the kept words");
  insertDictatedText(el, "open the shop", true, "new", "open the shop");
  expect(el.value).toBe("open the shop kept words");
});

it("keeps final text while the draft is locked unless the same words are in it", () => {
  const el = textarea("", 0);
  insertDictatedText(el, "open", false, "one");
  keepDictatedText(el, "open the", false, "one");
  keepDictatedText(el, "open", true, "one");
  expect(dictationBox(el).kept).toEqual([]);
  expect(dictationPreviewRange(el)).toBeUndefined();
  keepDictatedText(el, "the shop", true, "two");
  expect(dictationBox(el).kept).toEqual([{ id: "two", text: "the shop" }]);
});

it("changes nothing during IME input, then applies the latest text in spoken order", () => {
  vi.useFakeTimers();
  const el = textarea("", 0);
  const release = holdDictationDuringComposition(el);
  insertDictatedText(el, "open", false, "one");
  el.dispatchEvent(new Event("compositionstart"));
  el.value = "open に";
  el.setSelectionRange(6, 6);
  const input = vi.fn();
  el.addEventListener("input", input);
  insertDictatedText(el, "open the", false, "one");
  insertDictatedText(el, "open the shop", true, "one", "open the shop");
  insertDictatedText(el, "and", false, "two");
  insertDictatedText(el, "and wait", false, "two");
  expect(el.value).toBe("open に");
  expect(input).not.toHaveBeenCalled();
  expect(dictatedTextHeld(el)).toBe(true);
  el.dispatchEvent(new Event("compositionend"));
  // A new composition right away still holds the text.
  el.dispatchEvent(new Event("compositionstart"));
  vi.advanceTimersByTime(1_000);
  expect(el.value).toBe("open に");
  el.dispatchEvent(new Event("compositionend"));
  vi.advanceTimersByTime(100);
  expect(el.value).toBe("open the shop に and wait");
  expect(dictatedTextHeld(el)).toBe(false);
  release();
  vi.useRealTimers();
});

it("keeps held text when its message box closes during IME input", () => {
  const el = textarea("", 0);
  const release = holdDictationDuringComposition(el);
  el.dispatchEvent(new Event("compositionstart"));
  insertDictatedText(el, "open the shop", true, "one", "open the shop");
  release();
  expect(el.value).toBe("");
  expect(dictationBox(el).kept).toEqual([{ id: "one", text: "open the shop" }]);
});

it.each([
  ["inside the text", 18],
  ["in other text", 3],
  ["after the text", 27],
])("adds later words after the edited text, not at a caret %s", (_name, caret) => {
  const el = textarea("Hi", 2);
  insertDictatedText(el, "please delete old logs", false, "one");
  el.value = "Hi please delete tmp logs";
  expect(dictationPreviewRange(el)).toBeUndefined();
  // Other edits still move the place.
  el.value = "Hi, please delete tmp logs";
  expect(dictationPreviewRange(el)).toBeUndefined();
  el.value += " today";
  expect(dictationPreviewRange(el)).toBeUndefined();
  el.setSelectionRange(caret, caret);
  const final = "please delete old logs but not the backups";
  insertDictatedText(el, final, true, "one", final);
  expect(el.value).toBe("Hi, please delete tmp logs but not the backups today");
  expect(el.selectionStart).toBe(caret === 27 ? 27 + " but not the backups".length : caret);
  expect(dictationBox(el).kept).toEqual([]);
});

it.each([
  ["replaced the last word", "delete old tmp"],
  ["removed the last word", "delete old"],
  ["typed into the last word", "delete tmp logsX"],
  ["repeated the last word", "delete tmp logs logs"],
])("keeps only the later words when the owner %s", (_name, value) => {
  const el = textarea("", 0);
  insertDictatedText(el, "delete old logs", false, "one");
  if (value.includes("tmp logs")) {
    el.value = "delete tmp logs";
    dictationPreviewRange(el);
  }
  el.value = value;
  insertDictatedText(el, "delete old logs but wait", true, "one", "delete old logs but wait");
  expect(el.value).toBe(value);
  expect(dictationBox(el).kept).toEqual([{ id: "one", text: "but wait" }]);
});

it("keeps only words that are not in a locked draft yet", () => {
  const el = textarea("", 0);
  insertDictatedText(el, "open the", false, "one");
  keepDictatedText(el, "open the shop", true, "one", "open the shop");
  expect(dictationBox(el).kept).toEqual([{ id: "one", text: "shop" }]);
});

it("keeps only the unseen words when the box closes during IME input", () => {
  const el = textarea("", 0);
  const release = holdDictationDuringComposition(el);
  insertDictatedText(el, "open the", false, "one");
  el.dispatchEvent(new Event("compositionstart"));
  insertDictatedText(el, "open the shop", false, "one");
  release();
  expect(dictationBox(el).kept).toEqual([{ id: "one", text: "shop" }]);
});
