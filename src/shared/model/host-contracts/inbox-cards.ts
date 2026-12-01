import { z } from "zod";
import { SafeCounterSchema } from "./schemas";

/** The GitHub item a conversation works on. The Host checks that it matches its URL. */
export const LinkedWorkItemSchema = z.strictObject({
  kind: z.enum(["issue", "pr"]),
  repo: z.string(),
  number: SafeCounterSchema,
  url: z.string(),
});

const provider = z.enum(["github", "linear", "jira", "gitlab", "azuredevops"]);

/** An inbox item a message takes along. The Host bounds its text (`readInboxCard`). */
export const InboxComposerCardSchema = z.strictObject({
  provider,
  kind: z.enum(["issue", "pr", "linear", "jira"]),
  identifier: z.string(),
  title: z.string(),
  url: z.string(),
  source: z.string(),
  labels: z.array(z.strictObject({ name: z.string(), color: z.string() })).max(2),
  prompt: z.string(),
});

/** Formats a sent item and its message for quotation. */
export function composeInboxMessage(
  card: Pick<z.infer<typeof InboxComposerCardSchema>, "prompt"> | undefined,
  text: string,
): string {
  const prompt = card?.prompt.trim() ?? "";
  const note = text.trim();
  if (!prompt) return note;
  if (!note) return prompt;
  return `${prompt}\n\n${note}`;
}

/** The inbox item a discussion is about; it belongs to the whole conversation. */
export const InboxAskContextSchema = z.strictObject({
  key: z.string(),
  title: z.string(),
  url: z.string(),
  provider,
  description: z.string().optional(),
});
