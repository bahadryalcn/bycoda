import { expect, it } from "vitest";
import { parseVoiceChoice, spokenVoiceChoice, validVoiceChoiceReply } from "./voiceChoices";
const choice = () =>
  parseVoiceChoice({
    question: "Which project?",
    options: [
      { id: "one", label: "upstream" },
      { id: "two", label: "clinic" },
    ],
  });
it("accepts only a unique displayed label and leaves other speech to the talker", () => {
  expect(spokenVoiceChoice(choice(), "Upstream")).toEqual({
    kind: "answered",
    answers: { choice: ["one"] },
  });
  expect(spokenVoiceChoice(choice(), "maybe both later")).toBeUndefined();
});
it("rejects duplicate options and replies that do not belong to the active card", () => {
  expect(() =>
    parseVoiceChoice({
      question: "Question",
      options: [
        { id: "a", label: "A" },
        { id: "a", label: "Again" },
      ],
    }),
  ).toThrow();
  expect(
    validVoiceChoiceReply(choice(), { kind: "answered", answers: { choice: ["other-project"] } }),
  ).toBe(false);
  expect(
    validVoiceChoiceReply(choice(), { kind: "answered", answers: { choice: ["one", "two"] } }),
  ).toBe(false);
  expect(validVoiceChoiceReply(choice(), { kind: "skipped" })).toBe(true);
});

it("never guesses, skips or approves a card from an unrelated phrase", () => {
  for (const text of [
    "bycoda'da",
    "skip",
    "geç",
    "no clinic",
    "the second one",
    "clinic projesine",
    "two",
  ])
    expect(spokenVoiceChoice(choice(), text)).toBeUndefined();
  const ambiguous = choice();
  ambiguous.prompt.questions[0].options[1].label = "Upstream";
  expect(spokenVoiceChoice(ambiguous, "upstream")).toBeUndefined();
  expect(spokenVoiceChoice({ ...choice(), kind: "confirm" }, "clinic")).toBeUndefined();
});
