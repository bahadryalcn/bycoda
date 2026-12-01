// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
import {
  dictationPreviewRange,
  insertAtCaret,
  insertDictatedText,
  subscribeDictationPreview,
} from "./composerTextareaEdit";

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
  insertDictatedText(el, "world again", true, "one");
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
