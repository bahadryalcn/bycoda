import { describe, expect, it } from "vitest";
import { parseQuestionReply } from "./question-reply";

describe("parseQuestionReply", () => {
  it("retains notes on answered replies", () => {
    expect(
      parseQuestionReply({
        kind: "answered",
        answers: { q: ["yes"] },
        notes: { q: "Keep current API" },
      }),
    ).toEqual({
      kind: "answered",
      answers: { q: ["yes"] },
      notes: { q: "Keep current API" },
    });
  });

  it("rejects malformed notes", () => {
    expect(() =>
      parseQuestionReply({
        kind: "answered",
        answers: {},
        notes: { q: 5 },
      }),
    ).toThrow("Invalid question notes");
  });

  // Claude names a question by its full text, so an id is as long as the question.
  it.each([201, 209, 10_000])("accepts a question id of %i characters", (length) => {
    const id = "q".repeat(length);
    const reply = {
      kind: "answered",
      answers: { [id]: ["yes"] },
      custom: { [id]: "my own answer" },
      notes: { [id]: "a note" },
      attachments: { [id]: [] },
    };
    expect(parseQuestionReply(reply)).toEqual(reply);
  });

  it.each([
    ["answers", { answers: { ["q".repeat(10_001)]: ["yes"] } }, "Invalid question answers"],
    ["notes", { notes: { ["q".repeat(10_001)]: "a note" } }, "Invalid question notes"],
    ["attachments", { attachments: { ["q".repeat(10_001)]: [] } }, "Invalid question attachments"],
  ])("rejects a longer question id in %s", (_field, value, message) => {
    expect(() => parseQuestionReply({ kind: "answered", answers: {}, ...value })).toThrow(message);
  });
});
