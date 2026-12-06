import { expect, it } from "vitest";
import {
  isCustomSelection,
  questionsFromUnknown,
} from "../../../../features/sessions/model/userQuestion";
import { cursorAskQuestionResponse, cursorQuestions } from "./cursorQuestionReply";

it("treats an option labeled Other as a plain option, since typed text cannot be delivered", () => {
  const params = {
    questions: [
      {
        id: "db",
        prompt: "Which database?",
        options: [
          { id: "pg", label: "Postgres" },
          { id: "other", label: "Other" },
        ],
      },
    ],
  };
  const [question] = cursorQuestions(questionsFromUnknown(params));
  expect(question.allowCustom).toBe(false);
  expect(isCustomSelection(question, "other")).toBe(false);
});

const questions = [
  {
    id: "q",
    prompt: "Choose",
    multiSelect: false,
    allowCustom: false,
    options: [{ id: "a", label: "Alpha" }],
  },
];

it("keeps exact Cursor option identifiers", () => {
  expect(cursorAskQuestionResponse({ kind: "answered", answers: { q: ["a"] } }, questions)).toEqual(
    { outcome: { outcome: "answered", answers: [{ questionId: "q", selectedOptionIds: ["a"] }] } },
  );
});

it("rejects unsupported notes instead of silently dropping user text", () => {
  expect(() =>
    cursorAskQuestionResponse(
      { kind: "answered", answers: { q: ["a"] }, notes: { q: "Keep it compact" } },
      questions,
    ),
  ).toThrow("Question notes are not supported");
  expect(cursorAskQuestionResponse({ kind: "skipped" }, questions)).toEqual({
    outcome: { outcome: "skipped", reason: "User skipped" },
  });
});
