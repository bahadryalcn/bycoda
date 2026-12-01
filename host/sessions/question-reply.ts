import {
  MAX_QUESTION_REPLY_CHARS,
  questionReplyChars,
  type UserQuestion,
  type UserQuestionReply,
} from "../../src/shared/model/userQuestion";
import { formatNumber } from "../../src/shared/i18n/core";
import type { HostStore } from "../store";
import { parseRemoteAttachments, resolveQuestionAttachments } from "../attachments/attachments";

export async function resolveAuthorizedQuestionAttachments(
  store: HostStore,
  questions: UserQuestion[],
  refs: NonNullable<Extract<UserQuestionReply, { kind: "answered" }>["attachments"]>,
  authorize?: () => Promise<void>,
) {
  const populated = Object.values(refs).some((files) => files.length);
  if (populated && !authorize) throw new Error("Question attachment identity is unavailable");
  if (populated) await authorize!();
  const resolved = Object.fromEntries(
    await Promise.all(
      Object.entries(refs).map(async ([id, files]) => {
        const question = questions.find((item) => item.id === id);
        // An empty list means "no attachments" and is accepted for any question.
        if (files.length && (!question?.allowCustom || question.preserveCustomWhitespace))
          throw new Error("This question cannot accept attachments");
        return [
          id,
          await resolveQuestionAttachments(store, parseRemoteAttachments(files)),
        ] as const;
      }),
    ),
  );
  if (populated) await authorize!();
  return resolved;
}

/** Claude uses the full question text as its id, so an id or key may be this long. */
const MAX_QUESTION_TEXT = 10_000;

/** What the card tells the owner before sending; the Host refuses the same reply with it. */
export const QUESTION_REPLY_TOO_LONG = `The answer is too long. Keep it under ${formatNumber(MAX_QUESTION_REPLY_CHARS)} characters.`;

/** Validate untrusted question answer payload before dispatch to a provider. */
export function parseQuestionReply(value: unknown): UserQuestionReply {
  const reply = value as
    | { kind?: string; answers?: unknown; custom?: unknown; notes?: unknown; attachments?: unknown }
    | undefined;
  if (reply?.kind === "skipped") return { kind: "skipped" };
  if (
    reply?.kind !== "answered" ||
    !reply.answers ||
    typeof reply.answers !== "object" ||
    Array.isArray(reply.answers)
  )
    throw new Error("Unsupported command");
  const entries = Object.entries(reply.answers);
  if (
    entries.length > 50 ||
    entries.some(
      ([key, value]) =>
        key.length > MAX_QUESTION_TEXT ||
        !Array.isArray(value) ||
        value.length > 50 ||
        value.some((item) => typeof item !== "string" || item.length > MAX_QUESTION_TEXT),
    )
  )
    throw new Error("Invalid question answers");
  // The length of a typed answer is bounded by the reply's total (`MAX_QUESTION_REPLY_CHARS`).
  const parseTextRecord = (record: unknown, error: string, boundedKeys = false) => {
    if (record == null) return undefined;
    if (
      typeof record !== "object" ||
      Array.isArray(record) ||
      (boundedKeys && Object.entries(record).length > 50) ||
      Object.entries(record).some(
        ([key, item]) =>
          (boundedKeys && key.length > MAX_QUESTION_TEXT) || typeof item !== "string",
      )
    )
      throw new Error(error);
    return record as Record<string, string>;
  };
  const custom = parseTextRecord(reply.custom, "Invalid custom answers");
  const notes = parseTextRecord(reply.notes, "Invalid question notes", true);
  let attachments: Record<string, ReturnType<typeof parseRemoteAttachments>> | undefined;
  if (reply.attachments !== undefined) {
    if (
      !reply.attachments ||
      typeof reply.attachments !== "object" ||
      Array.isArray(reply.attachments)
    )
      throw new Error("Invalid question attachments");
    const files = Object.entries(reply.attachments);
    if (files.length > 50 || files.some(([key]) => key.length > MAX_QUESTION_TEXT))
      throw new Error("Invalid question attachments");
    let total = 0;
    for (const [, value] of files) {
      if (!Array.isArray(value)) throw new Error("Invalid question attachments");
      total += value.length;
      if (total > 20) throw new Error("Too many attachments");
    }
    attachments = Object.fromEntries(
      files.map(([key, value]) => [key, parseRemoteAttachments(value)]),
    );
  }
  const parsed: UserQuestionReply = {
    kind: "answered",
    answers: Object.fromEntries(entries) as Record<string, string[]>,
    ...(custom ? { custom } : {}),
    ...(notes ? { notes } : {}),
    ...(attachments ? { attachments } : {}),
  };
  if (questionReplyChars(parsed) > MAX_QUESTION_REPLY_CHARS)
    throw new Error(QUESTION_REPLY_TOO_LONG);
  return parsed;
}
