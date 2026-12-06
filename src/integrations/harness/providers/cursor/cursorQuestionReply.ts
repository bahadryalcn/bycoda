import { questionsFromUnknown } from "../../../../features/sessions/model/userQuestion";
import {
  CUSTOM_OPTION_ID,
  type UserQuestion,
  type UserQuestionReply,
} from "../../../../shared/model/userQuestion";

/**
 * Cursor questions are fixed-choice: its reply has no field for typed text. An option labeled
 * "Other" is a plain option here, so the card never asks for text that could not be delivered.
 */
export function cursorQuestions(params: unknown): UserQuestion[] {
  return questionsFromUnknown(params).map((question) => ({
    ...question,
    allowCustom: false,
    options: question.options.map((option) => ({ ...option, literal: true })),
  }));
}

export function cursorAskQuestionResponse(
  reply: UserQuestionReply,
  questions: UserQuestion[],
): Record<string, unknown> {
  if (reply.kind !== "answered") return { outcome: { outcome: "skipped", reason: "User skipped" } };
  if (reply.notes && Object.keys(reply.notes).length)
    throw new Error("Question notes are not supported by Cursor fixed-choice questions.");
  return {
    outcome: {
      outcome: "answered",
      answers: questions.map((question) => ({
        questionId: question.id,
        selectedOptionIds: (reply.answers[question.id] ?? []).filter(
          (id) => id !== CUSTOM_OPTION_ID,
        ),
      })),
    },
  };
}
