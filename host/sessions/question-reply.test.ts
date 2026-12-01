import { describe, expect, it } from "vitest";
import { MAX_QUESTION_REPLY_CHARS, questionReplyChars } from "../../src/shared/model/userQuestion";
import { parseQuestionReply, QUESTION_REPLY_TOO_LONG } from "./question-reply";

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

  // The owner typed a long answer (a pasted log); it must not hit the old 10,000 character cap.
  it.each([10_001, 50_000, MAX_QUESTION_REPLY_CHARS - 10])(
    "accepts a custom answer and a note of %i characters in one reply",
    (length) => {
      const reply = {
        kind: "answered",
        answers: { q: ["__custom__"] },
        custom: { q: "x".repeat(length - 5) },
        notes: { r: "y" },
      };
      expect(parseQuestionReply(reply)).toEqual(reply);
    },
  );

  it("refuses a reply over the shared limit with a message that says so", () => {
    const reply = {
      kind: "answered",
      answers: { q: ["__custom__"] },
      custom: { q: "x".repeat(MAX_QUESTION_REPLY_CHARS) },
    };
    expect(() => parseQuestionReply(reply)).toThrow(QUESTION_REPLY_TOO_LONG);
    expect(QUESTION_REPLY_TOO_LONG).not.toContain("Invalid custom answers");
  });

  it("counts a reply of exactly the limit as allowed", () => {
    const reply = {
      kind: "answered",
      answers: {},
      custom: { q: "x".repeat(MAX_QUESTION_REPLY_CHARS - 1) },
    } as const;
    expect(questionReplyChars(reply)).toBe(MAX_QUESTION_REPLY_CHARS);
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
