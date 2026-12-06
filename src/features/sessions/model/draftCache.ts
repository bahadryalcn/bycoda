/**
 * Composer drafts, keyed by session id.
 *
 * SessionPane keeps the text you are typing in a React ref so retyping while
 * the pane stays mounted does not re-render on every keystroke. A plain ref
 * only lives as long as that one component instance though: closing a
 * session's pane (or moving it to another split) unmounts SessionPane, and
 * the ref - and whatever you had typed - is gone with no warning the moment
 * it remounts.
 *
 * This module-level map survives that, because it lives outside the React
 * tree for as long as the app process is running: the draft comes back when
 * the pane for that session opens again.
 *
 * Across an app restart it is the working copy of the saved drafts: the
 * store (data/composerDraftStore.ts) loads them in here before the first
 * render and listens for changes to write them back.
 */
import type { McpTag } from "./mcpPicker";
import { canRestoreOver, droppedAttachmentsNotice } from "./draftPersistence";
import type { Attachment } from "./session";
import { rendererPersistenceDrain, type PersistenceWork } from "../data/persistenceDrain";

/** The Plan / Operator / Orchestrator pick; kept so a remount cannot silently drop it. */
export type ComposerWorkMode = "plan" | "operator" | "orchestrator";

const drafts = new Map<string, string>();
const mcpTags = new Map<string, McpTag[]>();
const attachments = new Map<string, Attachment[]>();
const modes = new Map<string, "save">();
const workModes = new Map<string, ComposerWorkMode>();
const sourceDraftIds = new Map<string, string>();
const sourceDraftDigests = new Map<string, string>();
/** Names of attachments a restored draft lost; the sentence is built when shown, in the current language. */
const droppedAttachments = new Map<string, string[]>();
const listeners = new Set<(sessionId: string, work?: PersistenceWork) => void>();
let revision = 0;
const changedAt = new Map<string, number>();

/** Capture before an async restore so late work cannot overwrite a newer clear. */
export function composerDraftRevision(): number {
  return revision;
}

/** Called with the session id whenever its draft changes. Returns the unsubscribe. */
export function subscribeComposerDrafts(
  listener: (sessionId: string, work?: PersistenceWork) => void,
): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** View-only listeners: also told about drafts restored from disk, which `listeners` must not rewrite. */
const presenceListeners = new Set<() => void>();

/** For lists that mark sessions holding an unsent draft. Returns the unsubscribe. */
export function subscribeComposerDraftPresence(listener: () => void): () => void {
  presenceListeners.add(listener);
  return () => presenceListeners.delete(listener);
}

/** Sessions whose draft currently counts as unsent. Presence listeners hear only about flips of this set. */
const presentIds = new Set<string>();

function notifyPresence() {
  for (const listener of presenceListeners) listener();
}

/** Notify presence listeners only when this session's answer flips, not on every keystroke. */
function syncPresence(sessionId: string) {
  const present = hasUnsentComposerDraft(sessionId);
  if (present === presentIds.has(sessionId)) return;
  if (present) presentIds.add(sessionId);
  else presentIds.delete(sessionId);
  notifyPresence();
}

function changed(sessionId: string, work?: PersistenceWork) {
  // An emptied box no longer holds its saved draft: what is typed next is another message. The id
  // stays, so the draft is not put back by itself.
  if (!drafts.has(sessionId) && !attachments.has(sessionId)) sourceDraftDigests.delete(sessionId);
  rendererPersistenceDrain.noteMutation([sessionId], work);
  changedAt.set(sessionId, ++revision);
  for (const listener of listeners) listener(sessionId, work);
  syncPresence(sessionId);
}

export function getComposerDraft(sessionId: string): string | undefined {
  return drafts.get(sessionId);
}

export function getComposerDraftMode(sessionId: string): "save" | undefined {
  return modes.get(sessionId);
}

export function getComposerWorkMode(sessionId: string): ComposerWorkMode | undefined {
  return workModes.get(sessionId);
}

/** In-memory only: a remount restores it, an app restart starts from a normal turn. */
export function setComposerWorkMode(sessionId: string, mode: ComposerWorkMode | undefined): void {
  if (mode) workModes.set(sessionId, mode);
  else workModes.delete(sessionId);
}

export function setComposerDraftMode(sessionId: string, mode: "save" | undefined): void {
  if (modes.get(sessionId) === mode) return;
  if (mode) modes.set(sessionId, mode);
  else modes.delete(sessionId);
  changed(sessionId);
}

export function setComposerDraft(sessionId: string, text: string): void {
  if (text) {
    if (drafts.get(sessionId) === text) return;
    drafts.set(sessionId, text);
  } else {
    const had = drafts.delete(sessionId);
    if (!mcpTags.delete(sessionId) && !had) return;
  }
  changed(sessionId);
}

export function getComposerMcpTags(sessionId: string): McpTag[] {
  return mcpTags.get(sessionId) ?? [];
}

export function setComposerMcpTags(sessionId: string, tags: McpTag[]): void {
  if (tags.length > 0) {
    mcpTags.set(sessionId, tags);
  } else if (!mcpTags.delete(sessionId)) {
    return;
  }
  changed(sessionId);
}

/** Attachments are kept as plain data (no object URLs): the composer revokes those on unmount. */
export function getComposerAttachments(sessionId: string): Attachment[] {
  return attachments.get(sessionId) ?? [];
}
export function allComposerAttachmentIds(): string[] {
  return [...new Set([...attachments.values()].flatMap((files) => files.map((file) => file.id)))];
}

export function setComposerAttachments(sessionId: string, files: Attachment[]): void {
  if (files.length > 0) {
    attachments.set(sessionId, files);
  } else if (!attachments.delete(sessionId)) {
    return;
  }
  changed(sessionId);
}

/** A one-time line for the composer, e.g. that a restored draft lost an attachment. */
export function takeComposerNotice(sessionId: string): string | undefined {
  const dropped = droppedAttachments.get(sessionId);
  droppedAttachments.delete(sessionId);
  return dropped ? droppedAttachmentsNotice(dropped) || undefined : undefined;
}

/**
 * Put a draft loaded from disk in place. Anything already here is from this
 * run and newer, so it is left alone. Returns whether the draft was used.
 */
export function restoreComposerDraft(
  sessionId: string,
  saved: {
    text: string;
    mcpTags: McpTag[];
    attachments: Attachment[];
    mode?: "save";
    sourceDraftId?: string;
    sourceDraftDigest?: string;
    droppedAttachments?: string[];
  },
  startedAt = revision,
  work?: PersistenceWork,
): boolean {
  if ((changedAt.get(sessionId) ?? 0) > startedAt) return false;
  if (
    !canRestoreOver({
      text: drafts.get(sessionId),
      attachments: attachments.get(sessionId),
      sourceDraftId: sourceDraftIds.get(sessionId),
    })
  ) {
    return false;
  }
  rendererPersistenceDrain.noteMutation([sessionId], work);
  if (saved.text) drafts.set(sessionId, saved.text);
  if (saved.mcpTags.length > 0) mcpTags.set(sessionId, saved.mcpTags);
  if (saved.attachments.length > 0) attachments.set(sessionId, saved.attachments);
  if (saved.mode) modes.set(sessionId, saved.mode);
  if (saved.sourceDraftId) sourceDraftIds.set(sessionId, saved.sourceDraftId);
  if (saved.sourceDraftId && saved.sourceDraftDigest)
    sourceDraftDigests.set(sessionId, saved.sourceDraftDigest);
  if (saved.droppedAttachments?.length) droppedAttachments.set(sessionId, saved.droppedAttachments);
  syncPresence(sessionId);
  return true;
}

/** The whole draft for a session as it stands now. */
export function composerDraftOf(sessionId: string): {
  text: string;
  mcpTags: McpTag[];
  attachments: Attachment[];
  mode?: "save";
  sourceDraftId?: string;
  sourceDraftDigest?: string;
} {
  return {
    text: drafts.get(sessionId) ?? "",
    mcpTags: mcpTags.get(sessionId) ?? [],
    attachments: attachments.get(sessionId) ?? [],
    ...(modes.has(sessionId) ? { mode: modes.get(sessionId) } : {}),
    ...(sourceDraftIds.has(sessionId) ? { sourceDraftId: sourceDraftIds.get(sessionId) } : {}),
    ...(sourceDraftDigests.has(sessionId)
      ? { sourceDraftDigest: sourceDraftDigests.get(sessionId) }
      : {}),
  };
}

/** Publish one mounted capture without a transient clear or four unrelated admissions. */
export function setComposerDraftSnapshot(
  sessionId: string,
  snapshot: ReturnType<typeof composerDraftOf>,
  work?: PersistenceWork,
): void {
  const before = composerDraftOf(sessionId);
  // Mounted captures predating the lineage field must preserve an active edit.
  // Explicit undefined or clearComposerDraft ends that association.
  const sourceDraftId = Object.prototype.hasOwnProperty.call(snapshot, "sourceDraftId")
    ? snapshot.sourceDraftId
    : before.sourceDraftId;
  const sourceDraftDigest = !sourceDraftId
    ? undefined
    : Object.prototype.hasOwnProperty.call(snapshot, "sourceDraftDigest")
      ? snapshot.sourceDraftDigest
      : sourceDraftId === before.sourceDraftId
        ? before.sourceDraftDigest
        : undefined;
  if (
    before.text === snapshot.text &&
    before.mode === snapshot.mode &&
    before.sourceDraftId === sourceDraftId &&
    before.sourceDraftDigest === sourceDraftDigest &&
    before.mcpTags === snapshot.mcpTags &&
    before.attachments === snapshot.attachments
  )
    return;
  if (snapshot.text) drafts.set(sessionId, snapshot.text);
  else drafts.delete(sessionId);
  if (snapshot.mcpTags.length) mcpTags.set(sessionId, snapshot.mcpTags);
  else mcpTags.delete(sessionId);
  if (snapshot.attachments.length) attachments.set(sessionId, snapshot.attachments);
  else attachments.delete(sessionId);
  if (snapshot.mode) modes.set(sessionId, snapshot.mode);
  else modes.delete(sessionId);
  if (sourceDraftId) sourceDraftIds.set(sessionId, sourceDraftId);
  else sourceDraftIds.delete(sessionId);
  if (sourceDraftDigest) sourceDraftDigests.set(sessionId, sourceDraftDigest);
  else sourceDraftDigests.delete(sessionId);
  changed(sessionId, work);
}

/** Typed text or an attachment that has not been sent. Whitespace alone is not a message. */
export function hasUnsentComposerDraft(sessionId: string): boolean {
  return (
    !!drafts.get(sessionId)?.trim() ||
    !!attachments.get(sessionId)?.length ||
    hasUnsentRows(sessionId)
  );
}

/**
 * Messages that could not be sent are saved beside the drafts, in rows with this prefix and the
 * chat's id (or its tab's, before the chat exists) as the last part. Their owner is
 * connections/model/unsentMessageStore.ts. Messages for subagents that may have arrived use the
 * prefix too (subagentRelayStore.ts). Here both only count as an unsent draft.
 */
export const UNSENT_ROW_PREFIX = "unsent:";
const unsentRows = new Map<string, Set<string>>();
const unsentClearListeners = new Set<(row: string) => void>();
const unsentChatClearListeners = new Set<(id: string) => void>();
let chatsOfTab: (tabId: string) => readonly string[] = () => [];

/** Tells which chats a tab shows: rows use the chat's id, while tab checks use the tab's. */
export function resolveUnsentChats(resolve: (tabId: string) => readonly string[]): void {
  chatsOfTab = resolve;
}

/** Whether a tab or chat has unsent messages. The only place that maps a tab to its chat. */
export function hasUnsentRows(id: string): boolean {
  return (
    unsentRows.size > 0 &&
    (unsentRows.has(id) || chatsOfTab(id).some((chatId) => unsentRows.has(chatId)))
  );
}

/** The ids that have unsent messages: a chat's, or its tab's until the chat exists. */
export function unsentRowIds(): string[] {
  return [...unsentRows.keys()];
}

export function markUnsentRow(row: string, present: boolean): void {
  const id = row.slice(row.lastIndexOf(":") + 1);
  const rows = new Set(unsentRows.get(id));
  if (present) rows.add(row);
  else rows.delete(row);
  if (rows.size) unsentRows.set(id, rows);
  else unsentRows.delete(id);
  syncPresence(id);
}

/** Called with each row of a chat that is gone. Returns the unsubscribe. */
export function subscribeUnsentRowClears(listener: (row: string) => void): () => void {
  unsentClearListeners.add(listener);
  return () => unsentClearListeners.delete(listener);
}

/** The chat is gone, and its unsent messages go with it. */
export function clearUnsentRows(id: string): void {
  for (const row of unsentRows.get(id) ?? []) {
    markUnsentRow(row, false);
    for (const listener of unsentClearListeners) listener(row);
  }
  for (const listener of unsentChatClearListeners) listener(id);
}

/** Called with each chat that is gone: another window may have saved rows this one never saw. */
export function subscribeUnsentChatClears(listener: (id: string) => void): () => void {
  unsentChatClearListeners.add(listener);
  return () => unsentChatClearListeners.delete(listener);
}

export function clearComposerDraft(sessionId: string, work?: PersistenceWork): void {
  clearUnsentRows(sessionId);
  discardComposerDraft(sessionId, work);
}

/** Empties the composer only. Unsent messages are not part of it. */
export function discardComposerDraft(sessionId: string, work?: PersistenceWork): void {
  drafts.delete(sessionId);
  mcpTags.delete(sessionId);
  attachments.delete(sessionId);
  modes.delete(sessionId);
  workModes.delete(sessionId);
  sourceDraftIds.delete(sessionId);
  sourceDraftDigests.delete(sessionId);
  droppedAttachments.delete(sessionId);
  changed(sessionId, work);
}
