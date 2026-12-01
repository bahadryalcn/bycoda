import { HandoffCardSchema } from "../../../shared/model/host-contracts/session-commands";
import type { HandoffComposerCard } from "./handoff";

const within = (value: string | undefined, max: number) =>
  value === undefined || (value.length <= max && !value.includes("\0"));

/** Shared desktop/Host shape of a handoff card, with the limits the Host enforces. */
export function readHandoffCard(value: unknown): HandoffComposerCard {
  const parsed = HandoffCardSchema.safeParse(value);
  if (
    !parsed.success ||
    !parsed.data.brief.trim() ||
    !within(parsed.data.brief, 16_000) ||
    !within(parsed.data.request, 240) ||
    !within(parsed.data.source?.title, 10_000) ||
    (parsed.data.files ?? 0) > 40
  )
    throw new Error("Invalid or oversized handoff summary");
  return parsed.data;
}

/** The card of a saved tab. A damaged one is dropped, never sent. */
export function savedHandoffCard(value: unknown): HandoffComposerCard | undefined {
  try {
    return value === undefined ? undefined : readHandoffCard(value);
  } catch {
    return undefined;
  }
}
