import { expect, it } from "vitest";
import { updateTranscript, type TranscriptUtterance } from "./liveTranscript";

const heard = (
  id: string,
  text: string,
  final = false,
  extra: Partial<TranscriptUtterance> = {},
): TranscriptUtterance => ({ id, source: "microphone", text, final, ...extra });

const apply = (...updates: TranscriptUtterance[]) =>
  updates.reduce(updateTranscript, [] as readonly TranscriptUtterance[]);

it("replaces the partial text of the same utterance without a duplicate", () => {
  expect(
    apply(heard("a", "open"), heard("a", "open the"), heard("a", "Open the shop", true)),
  ).toEqual([heard("a", "Open the shop", true)]);
});

it("keeps the same words spoken twice as two utterances, in their first order", () => {
  expect(
    apply(heard("a", "yes"), heard("b", "yes"), heard("b", "Yes", true), heard("a", "Yes", true)),
  ).toEqual([heard("a", "Yes", true), heard("b", "Yes", true)]);
});

it("ignores a late partial text and removes a sound that was not speech", () => {
  const final = apply(heard("a", "Done", true));
  expect(updateTranscript(final, heard("a", "do"))).toBe(final);
  expect(apply(heard("a", "uh"), heard("a", "", true))).toEqual([]);
  expect(updateTranscript(final, heard("b", " ", true))).toBe(final);
});

it("keeps the source and any number of speakers apart", () => {
  const utterances = apply(
    heard("a", "Hello", true, { speaker: "you" }),
    heard("b", "Hi", true, { source: "system", speaker: "1" }),
    heard("c", "Good morning", true, { source: "system", speaker: "2" }),
    heard("d", "Hey", true, { source: "system", speaker: "3" }),
  );
  expect(utterances.map((item) => [item.source, item.speaker])).toEqual([
    ["microphone", "you"],
    ["system", "1"],
    ["system", "2"],
    ["system", "3"],
  ]);
});
