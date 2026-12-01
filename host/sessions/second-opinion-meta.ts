import { z } from "zod";
import type {
  SecondOpinionMeta,
  SentSecondOpinion,
} from "../../src/features/sessions/model/session";
import { isRemoteProvider } from "../../src/features/connections/model/protocol";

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

/** What the message shows; the link back is its own row. */
export function shownSecondOpinion({
  source: _source,
  ...shown
}: SentSecondOpinion): SecondOpinionMeta {
  return shown;
}

/** Validates the second opinion metadata a session command may carry. */
export function secondOpinionMeta(value: unknown): SentSecondOpinion | undefined {
  if (value === undefined) return undefined;
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid second opinion metadata");
  const row = value as Record<string, unknown>;
  if (
    !isRemoteProvider(row.from) ||
    !isRemoteProvider(row.to) ||
    (row.kind !== undefined && row.kind !== "handoff") ||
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
    ...(row.request ? { request: row.request as string } : {}),
    ...(row.files !== undefined ? { files: Number(row.files) } : {}),
    ...(row.kind ? { kind: "handoff" as const } : {}),
    ...(source ? { source: source.data } : {}),
  };
}
