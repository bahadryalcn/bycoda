import { t } from "../../../shared/i18n";
import {
  markMissingAttachments,
  persistableQueue,
  restoreQueuedMessages,
  withoutMissingAttachments,
} from "./queuePersistence";
import type { McpTag } from "./mcpPicker";
import type { Attachment, QueuedMessage } from "./session";

/**
 * The unsent composer draft, as it is saved and brought back. Text, the MCP
 * tags chosen for it and its attachments are all that the composer keeps for
 * a session; the cards and the model belong to the session record itself.
 *
 * Attachments follow the queue's rules (queuePersistence.ts) because a draft
 * is a message that has not been queued yet: the draft is wrapped as a queued
 * message so the same functions decide what is kept, what is re-checked on
 * restore and what is dropped.
 */

export type ComposerDraft = {
  text: string;
  mcpTags: McpTag[];
  attachments: Attachment[];
  /** A retained draft must never silently become an agent submission. */
  mode?: "save";
  /** Original saved turn being edited; also retains an intentionally empty edit. */
  sourceDraftId?: string;
  sourceDraftDigest?: string;
};

/** What restoring a draft cost: the names of attachments that could not come back. */
export type RestoredDraft = { draft: ComposerDraft; dropped: string[] };

const DRAFT_ID = "draft";
/** Matches session_store.rs. Inline bytes can be spilled before serialization. */
export const COMPOSER_DRAFT_MAX_BYTES = 8_000_000;

export function composerDraftBytes(draft: ComposerDraft): number {
  return new TextEncoder().encode(JSON.stringify(draft)).byteLength;
}

function asMessage(draft: Pick<ComposerDraft, "text" | "attachments">): QueuedMessage {
  return { id: DRAFT_ID, text: draft.text, attachments: draft.attachments };
}

/** The draft as written to the store, or null when there is nothing worth keeping. */
export function persistableDraft(draft: ComposerDraft): ComposerDraft | null {
  if (!draft.text.trim() && draft.attachments.length === 0 && !draft.sourceDraftId) return null;
  const [message] = persistableQueue([asMessage(draft)]) ?? [];
  if (!message) return null;
  const saved: ComposerDraft = {
    text: message.text,
    attachments: message.attachments,
    mcpTags: draft.mcpTags,
    ...(draft.mode === "save" ? { mode: "save" as const } : {}),
    ...(draft.sourceDraftId ? { sourceDraftId: draft.sourceDraftId } : {}),
    ...(draft.sourceDraftId && draft.sourceDraftDigest
      ? { sourceDraftDigest: draft.sourceDraftDigest }
      : {}),
  };
  // Keep a bounded recovery record even for callers without a file writer. The
  // store spills these payloads first, preserving their bytes rather than loss.
  let bytes = composerDraftBytes(saved);
  for (const file of [...saved.attachments].sort(
    (a, b) => (b.data?.length ?? 0) - (a.data?.length ?? 0),
  )) {
    if (bytes <= COMPOSER_DRAFT_MAX_BYTES) break;
    if (!file.data) continue;
    const previousBytes = new TextEncoder().encode(JSON.stringify(file)).byteLength;
    delete file.data;
    file.missing = true;
    bytes -= previousBytes - new TextEncoder().encode(JSON.stringify(file)).byteLength;
  }
  return saved;
}

function restoreMcpTags(raw: unknown): McpTag[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((tag): tag is McpTag => {
    if (!tag || typeof tag !== "object") return false;
    const { token, server } = tag as Partial<McpTag>;
    if (typeof token !== "string" || !token) return false;
    if (!server || typeof server !== "object") return false;
    const { name, provider } = server as Partial<McpTag["server"]>;
    return typeof name === "string" && typeof provider === "string";
  });
}

/** Validate what the store returned. Anything that does not fit is dropped, never thrown. */
export function restoreDraft(raw: unknown): ComposerDraft | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  const sourceDraftId =
    typeof value.sourceDraftId === "string" &&
    value.sourceDraftId.length > 0 &&
    value.sourceDraftId.length <= 512
      ? value.sourceDraftId
      : undefined;
  const sourceDraftDigest =
    sourceDraftId &&
    typeof value.sourceDraftDigest === "string" &&
    value.sourceDraftDigest.length > 0 &&
    value.sourceDraftDigest.length <= 256
      ? value.sourceDraftDigest
      : undefined;
  const [message] = restoreQueuedMessages([
    {
      id: DRAFT_ID,
      text: value.text,
      attachments: value.attachments,
    },
  ]);
  if (!message) {
    if (
      sourceDraftId &&
      typeof value.text === "string" &&
      !value.text.trim() &&
      Array.isArray(value.attachments) &&
      value.attachments.length === 0
    )
      return {
        text: value.text,
        attachments: [],
        mcpTags: restoreMcpTags(value.mcpTags),
        sourceDraftId,
        ...(sourceDraftDigest ? { sourceDraftDigest } : {}),
        ...(value.mode === "save" ? { mode: "save" as const } : {}),
      };
    return null;
  }
  return {
    text: message.text,
    attachments: message.attachments,
    mcpTags: restoreMcpTags(value.mcpTags),
    ...(value.mode === "save" ? { mode: "save" as const } : {}),
    ...(sourceDraftId ? { sourceDraftId } : {}),
    ...(sourceDraftDigest ? { sourceDraftDigest } : {}),
  };
}

/**
 * Re-check attachment files and drop the ones that are gone, with their
 * `[imageN]` tokens so the text does not point at nothing. The names come back
 * so the composer can say what was lost instead of losing it silently.
 */
export async function settleRestoredDraft(
  draft: ComposerDraft,
  existing: (paths: string[]) => Promise<Set<string>>,
): Promise<RestoredDraft | null> {
  const [checked] = await markMissingAttachments([asMessage(draft)], existing);
  const dropped = checked.attachments.filter((file) => file.missing).map((file) => file.name);
  const settled = withoutMissingAttachments(checked);
  const result = { ...draft, text: settled.text, attachments: settled.attachments };
  if (!result.text.trim() && result.attachments.length === 0) {
    return dropped.length > 0 || result.sourceDraftId ? { draft: result, dropped } : null;
  }
  return { draft: result, dropped };
}

/** The line shown when a restored draft lost attachments. */
export function droppedAttachmentsNotice(dropped: string[]): string {
  if (dropped.length === 0) return "";
  const shown = dropped.slice(0, 3).join(", ");
  if (dropped.length === 1)
    return t("An attachment from your saved draft is no longer available and was removed: {p0}.", {
      p0: shown,
    });
  if (dropped.length > 3)
    return t(
      "{p0} attachments from your saved draft are no longer available and were removed: {p1} and {p2} more.",
      { p0: dropped.length, p1: shown, p2: dropped.length - 3 },
    );
  return t(
    "{p0} attachments from your saved draft are no longer available and were removed: {p1}.",
    { p0: dropped.length, p1: shown },
  );
}

/**
 * Whether a restored draft may be put in place. Text typed in this run always
 * wins: a draft is only restored into a slot that is still empty.
 */
export function canRestoreOver(current: {
  text?: string;
  attachments?: Attachment[];
  sourceDraftId?: string;
}): boolean {
  return !current.text && !(current.attachments?.length ?? 0) && !current.sourceDraftId;
}
