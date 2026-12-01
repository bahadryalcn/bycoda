// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
import {
  dictationBox,
  dropKeptDictation,
  keepDictation,
  nameDictationBox,
  setDictationNotice,
  subscribeDictationBoxes,
  unseenDictation,
} from "./dictatedText";

/** The final text as recognized, with no processing after it. */
const unseen = (shown: string, final: string) => unseenDictation(shown, final, final);

it.each([
  ["English", "so I think", "so I think we should go.", "we should go."],
  ["moved punctuation", "open the shop.", "open the shop, then check", "then check"],
  ["Japanese", "今日は", "今日はいい天気です", "いい天気です"],
  ["Chinese", "我想买", "我想买一本书", "一本书"],
  ["a family emoji", "👩‍👩‍👧 ok", "👩‍👩‍👧 ok go", "go"],
  ["other Unicode forms", "café", "café now", "now"],
])("finds only the words that were not shown: %s", (_name, shown, final, rest) => {
  expect(unseen(shown, final)).toBe(rest);
});

it("adds nothing when the final text is the same, shorter or empty", () => {
  expect(unseen("so I think we should go", "so I think we should go.")).toBe("");
  expect(unseen("so I think we should go", "so I think")).toBe("");
  expect(unseen("今日はいい天気です", "今日はいい天気")).toBe("");
  expect(unseen("uh", "")).toBe("");
});

it.each([
  ["a revised word", "send the male", "send the mail today"],
  ["a revised start", "their shop is open", "there is a shop"],
  ["revised Japanese", "橋を見た", "箸を見たよ"],
  ["revised Chinese", "我想卖书", "我想买书和笔"],
  ["a longer word", "I can", "I cannot do it"],
  ["a shorter word", "I cannot", "I can"],
  ["a different emoji of one family", "👩‍👩‍👧", "👩‍👩‍👦 go"],
])("keeps the whole final text after %s", (_name, shown, final) => {
  expect(unseen(shown, final)).toBeUndefined();
});

it.each([
  ["fillers", "um so um I think", "um so um I think we should go", "so I think we should go"],
  ["the dictionary", "open by coda", "open by coda now", "open bycoda now"],
  ["cleanup", "open the shop", "open the shop i guess", "Open the shop."],
  ["translation", "bugün hava", "bugün hava çok güzel", "The weather is lovely today."],
  ["Japanese translation", "今日は", "今日はいい天気です", "Nice weather today."],
])("keeps the whole final text when processing changed it: %s", (_name, shown, raw, text) => {
  expect(unseenDictation(shown, raw, text)).toBeUndefined();
});

it("keeps the whole final text when the recognized text is unknown", () => {
  expect(unseenDictation("open", undefined, "open the shop")).toBeUndefined();
});

it("keeps text for the owner until it is dropped and tells its listeners", () => {
  const field = document.createElement("textarea");
  const changed = vi.fn();
  const stop = subscribeDictationBoxes(changed);
  keepDictation(field, "one", "open the shop");
  keepDictation(field, "two", "and the orders");
  keepDictation(field, "three", "  ");
  expect(dictationBox(field).kept).toEqual([
    { id: "one", text: "open the shop" },
    { id: "two", text: "and the orders" },
  ]);
  expect(dictationBox(field)).toBe(dictationBox(field));
  dropKeptDictation(field, "one");
  setDictationNotice(field, "Not sent.");
  expect(dictationBox(field)).toEqual({
    kept: [{ id: "two", text: "and the orders" }],
    notice: "Not sent.",
  });
  expect(changed).toHaveBeenCalledTimes(4);
  stop();
});

it("keeps text with its chat, also when one box is reused for another chat", () => {
  const field = document.createElement("textarea");
  keepDictation(field, "early", "before the chat was known");
  nameDictationBox(field, "first");
  keepDictation(field, "one", "for the first chat");
  nameDictationBox(field, "second");
  expect(dictationBox(field).kept).toEqual([]);

  const reopened = document.createElement("textarea");
  nameDictationBox(reopened, "first");
  expect(dictationBox(reopened).kept.map(({ id }) => id)).toEqual(["early", "one"]);
});
