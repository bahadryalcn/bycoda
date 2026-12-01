import { z } from "zod";
import type {
  SecondOpinionMeta,
  SentSecondOpinion,
} from "../../src/features/sessions/model/session";
import { isRemoteProvider } from "../../src/features/connections/model/protocol";
import { findRemoteModel } from "../../src/features/connections/model/remoteModels";
import type { AgentModel } from "../../src/shared/model/agentModel";

const line = (max: number) =>
  z
    .string()
    .max(max)
    .refine((value) => !!value.trim() && !value.includes("\0"));
const Source = z.strictObject({
  sessionId: line(128),
  blockId: line(200),
  title: line(10_000),
});

/** The model it asks is checked when it arrives, and never shown. */
type AskedSecondOpinion = SentSecondOpinion & { model?: string };

/** What the message shows; the link back is its own row. */
export function shownSecondOpinion({
  source: _source,
  model: _model,
  ...shown
}: AskedSecondOpinion): SecondOpinionMeta {
  return shown;
}

/**
 * Whether the chat runs the provider a message asks, and its model if it names one. The app starts
 * the chat with the Host catalog's id, so ids are matched the way the app matches them.
 */
export function secondOpinionFits(
  { to, model }: AskedSecondOpinion,
  session: { harness: string; model: string },
): boolean {
  if (to !== session.harness) return false;
  return model === undefined || !!findRemoteModel([{ id: session.model } as AgentModel], model);
}

/** Validates the second opinion metadata a session command may carry. */
export function secondOpinionMeta(value: unknown): AskedSecondOpinion | undefined {
  if (value === undefined) return undefined;
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid second opinion metadata");
  const row = value as Record<string, unknown>;
  if (
    !isRemoteProvider(row.from) ||
    !isRemoteProvider(row.to) ||
    (row.kind !== undefined && row.kind !== "handoff") ||
    (row.model !== undefined &&
      (typeof row.model !== "string" || !row.model.trim() || row.model.length > 200)) ||
    (row.request !== undefined && (typeof row.request !== "string" || row.request.length > 240)) ||
    (row.files !== undefined &&
      (!Number.isSafeInteger(row.files) || Number(row.files) < 0 || Number(row.files) > 40))
  )
    throw new Error("Invalid second opinion metadata");
  const source = row.source === undefined ? undefined : Source.safeParse(row.source);
  if (source && !source.success) throw new Error("Invalid second opinion metadata");
  return {
    from: row.from,
    to: row.to,
    ...(row.model !== undefined ? { model: row.model as string } : {}),
    ...(row.request ? { request: row.request as string } : {}),
    ...(row.files !== undefined ? { files: Number(row.files) } : {}),
    ...(row.kind ? { kind: "handoff" as const } : {}),
    ...(source ? { source: source.data } : {}),
  };
}
