import type { TurnOutcome } from "../../sessions";
import {
  markUnsentRow,
  subscribeUnsentRowClears,
  UNSENT_ROW_PREFIX,
} from "../../sessions/public/draftCache";
import { persistableQueue, restoreQueuedMessages } from "../../sessions/public/queuePersistence";
import { errorText } from "../../../shared/lib/errors";
import { createStore } from "../../../shared/lib/store";
import { newRequestId } from "../../../shared/lib/id/requestId";
import { t } from "../../../shared/i18n";
import { agentTextMark } from "./agentText";
import { localHostRequest } from "./localHost";
import { messageCards, restoreMessageCards } from "./messageCards";
import { storeInlineQueueAttachments } from "./queuedAttachmentStorage";
import { remoteRequestPastRetryLimit } from "./remoteOutboxRetry";
import type { OptimisticTurn } from "./remoteSessionTypes";
import type { UnsentMessage } from "./unsentMessages";

/**
 * Messages that were not sent. Each has its own row on this computer's Host, beside the composer
 * drafts, so it survives a closed pane and a restart, and a message that cannot be saved never
 * holds up another. Only a message that certainly did not go out belongs here: one that may have
 * been sent stays in the outbox.
 *
 * Changes run one at a time, also across windows. What the Host has saved wins over this window's
 * copy, so a message another window sent or deleted does not come back.
 */
type Entry = {
  key: string;
  /** The message's first id. It names every copy of the message and never changes. */
  stableId: string;
  environmentId: string;
  /** The chat's id, or its tab's until the chat exists. */
  chat: string;
  item: UnsentMessage;
  saved: boolean;
  /** Its row was on the Host. If it is gone there, another window removed the message. */
  onHost: boolean;
  /** Rows it moved from. They are cleared only once this one is saved. */
  oldKeys: string[];
};

type SavedRow = { sessionId?: unknown; draft?: unknown };

const NONE: readonly UnsentMessage[] = [];
const LOCK = "bycoda.unsent-messages";
/** Inline file content per row. The Host takes 8 MB, and the message needs room too. */
const MAX_INLINE_CHARS = 4_000_000;
/** The Host takes no other keys. */
const ROW_KEY = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,199}$/;

const entries = new Map<string, Entry>();
const lists = new Map<string, readonly UnsentMessage[]>();
/** Callbacks by stable id, so a new send id keeps them. A restart loses them. */
const turnEnds = new Map<string, (outcome: TurnOutcome) => void>();
/** Removed here. Their rows are cleared again with the next sync if that failed. */
const removed = new Set<string>();
/** Moves whose rows are not all saved and cleared yet. */
const moves = new Map<string, { environmentId: string; from: string; to: string }>();
/** Deleted chats and computers, until their rows are cleared. A new message there ends this. */
const goneChats = new Set<string>();
const goneEnvironments = new Set<string>();
/** Messages this window put into a composer, with how to save that composer's draft. */
const returns = new Map<string, () => Promise<void>>();
const finishing = new Set<string>();
const store = createStore();
let loaded = false;
let syncing: Promise<void> | undefined;
let work: Promise<unknown> = Promise.resolve();
const RETRY_MS = 5_000;
const MAX_RETRY_MS = 60_000;
let retryTimer: ReturnType<typeof setTimeout> | undefined;
let retryDelay = RETRY_MS;

export const subscribeUnsentMessages = store.subscribe;

const placeKey = (environmentId: string, chat: string) => JSON.stringify([environmentId, chat]);
const rowKey = (stableId: string, chat: string) => `${UNSENT_ROW_PREFIX}${stableId}:${chat}`;
const chatOf = (key: string) => key.slice(key.lastIndexOf(":") + 1);
const isRowOf = (key: unknown, stableId: string): key is string =>
  typeof key === "string" && key.startsWith(`${UNSENT_ROW_PREFIX}${stableId}:`);

/** The unsent messages of a chat (or of a tab without one), oldest first. */
export function unsentMessages(environmentId: string, chat: string): readonly UnsentMessage[] {
  return lists.get(placeKey(environmentId, chat)) ?? NONE;
}

/** The file ids of the messages this window holds for these chats or tabs. */
export function unsentAttachmentIds(chats: readonly string[]): string[] {
  return [...entries.values()]
    .filter((entry) => chats.includes(entry.chat))
    .flatMap((entry) => entry.item.turn.attachments.map((file) => file.id));
}

function publish(): void {
  lists.clear();
  for (const entry of [...entries.values()].sort(
    (a, b) => a.item.turn.startedAt - b.item.turn.startedAt,
  )) {
    const place = placeKey(entry.environmentId, entry.chat);
    lists.set(place, [...(lists.get(place) ?? []), entry.item]);
  }
  store.notify();
}

function put(entry: Entry): void {
  const { onTurnEnded } = entry.item.turn;
  if (onTurnEnded) turnEnds.set(entry.stableId, onTurnEnded);
  entries.set(entry.key, entry);
  markUnsentRow(entry.key, true);
}

function drop(key: string): void {
  entries.delete(key);
  markUnsentRow(key, false);
}

function find(commandId: string, environmentId?: string): Entry | undefined {
  return [...entries.values()].find(
    (entry) =>
      entry.item.turn.commandId === commandId &&
      (environmentId === undefined || entry.environmentId === environmentId),
  );
}

/** One change at a time, across all windows where the browser has locks. */
function exclusive<T>(task: () => Promise<T>): Promise<T> {
  const run = async (): Promise<T> => {
    if (typeof navigator === "undefined" || !navigator.locks) return task();
    let entered = false;
    try {
      return await navigator.locks.request(LOCK, () => {
        entered = true;
        return task();
      });
    } catch (error) {
      // Without locks the change still runs, but a change that failed is never repeated.
      if (entered) throw error;
      return task();
    }
  };
  const result = work.then(run);
  work = result.catch(retryLater);
  return result;
}

/** Tries again what could not be saved or removed, without waiting for a pane to open. */
function retryLater(): void {
  if (retryTimer) return;
  retryTimer = setTimeout(() => {
    retryTimer = undefined;
    void syncUnsentMessages().catch((error: unknown) =>
      console.warn("Unsent messages are not all saved yet", error),
    );
  }, retryDelay);
  retryDelay = Math.min(retryDelay * 2, MAX_RETRY_MS);
}

const findStable = (stableId: string): Entry | undefined =>
  [...entries.values()].find((entry) => entry.stableId === stableId);

async function savedRows(): Promise<SavedRow[]> {
  const { drafts } = await localHostRequest<{ drafts: SavedRow[] }>("composerDrafts.list", {
    scope: "unsent",
  });
  return drafts;
}

const clearRow = (key: string) => localHostRequest("composerDrafts.clear", { sessionId: key });

async function rowOf(entry: Entry) {
  if (!ROW_KEY.test(entry.key)) throw new Error("This message's id cannot be saved.");
  return persistable(entry);
}

const writeRow = (key: string, draft: unknown) =>
  localHostRequest("composerDrafts.set", { sessionId: key, draft });

function saveFailed(key: string, error: unknown): void {
  const current = entries.get(key);
  if (current && !current.saved)
    put({ ...current, item: { ...current.item, saveError: errorText(error) } });
  publish();
}

/** Saves a change. The Host is read first: another window may have sent or deleted the message. */
async function saveChange(key: string): Promise<void> {
  if (entries.get(key)?.onHost)
    try {
      await readSaved();
    } catch (error) {
      saveFailed(key, error);
      throw error;
    }
  await saveEntry(key);
}

/** Saves one message and then clears the rows it moved from. Its failure is its own. */
async function saveEntry(key: string): Promise<void> {
  const entry = entries.get(key);
  if (!entry) return;
  try {
    if (!entry.saved) {
      const draft = await rowOf(entry);
      if (!entries.has(key)) return;
      await writeRow(key, draft);
    }
    // Changed or deleted meanwhile: that change waits for its own turn after this one.
    const changed = entries.get(key);
    if (changed !== entry) {
      if (changed) put({ ...changed, onHost: true });
      return;
    }
    put({ ...entry, saved: true, onHost: true, item: { ...entry.item, saveError: undefined } });
    for (const old of entry.oldKeys) await clearRow(old);
    const current = entries.get(key);
    if (current)
      put({ ...current, oldKeys: current.oldKeys.filter((old) => !entry.oldKeys.includes(old)) });
  } catch (error) {
    saveFailed(key, error);
    throw error;
  } finally {
    publish();
  }
}

/** Keeps a message here at once, then saves it. Rejects when it could not be saved. */
export function keepUnsentMessage(
  environmentId: string,
  chat: string,
  turn: OptimisticTurn,
  reason: string,
): Promise<void> {
  const known = find(turn.commandId, environmentId);
  const stableId = known?.stableId ?? turn.commandId;
  const key = known?.key ?? rowKey(stableId, chat);
  removed.delete(stableId);
  keepPlace(environmentId, known?.chat ?? chat);
  put({
    key,
    stableId,
    environmentId,
    chat: known?.chat ?? chat,
    // Keeping it again without a reason leaves the one it has.
    item: {
      turn,
      reason: reason || known?.item.reason || "",
      ...(known?.item.returning ? { returning: true as const } : {}),
    },
    saved: false,
    onHost: known?.onHost ?? false,
    oldKeys: known?.oldKeys ?? [],
  });
  publish();
  return exclusive(() => saveChange(key));
}

/** Something is kept here now, so an unfinished cleanup of this place must not delete it. */
function keepPlace(environmentId: string, chat: string): void {
  goneChats.delete(chat);
  goneEnvironments.delete(environmentId);
}

/**
 * Saves a message the Host refused, and only then shows it. Rejects, with nothing new here, when
 * it could not be saved: its sender still owns it and tries this again. Its id is used up.
 */
export function saveRefusedMessage(
  environmentId: string,
  chat: string,
  turn: OptimisticTurn,
  reason: string,
): Promise<void> {
  return exclusive(async () => {
    const known = find(turn.commandId, environmentId);
    const stableId = known?.stableId ?? turn.commandId;
    const entry: Entry = {
      key: known?.key ?? rowKey(stableId, chat),
      stableId,
      environmentId,
      chat: known?.chat ?? chat,
      item: {
        turn: { ...turn, refused: true },
        reason: reason || known?.item.reason || "",
        ...(known?.item.returning ? { returning: true as const } : {}),
      },
      saved: true,
      onHost: true,
      oldKeys: known?.oldKeys ?? [],
    };
    keepPlace(environmentId, entry.chat);
    await writeRow(entry.key, await rowOf(entry));
    removed.delete(stableId);
    put(entry);
    applyMoves();
    publish();
  });
}

/**
 * What the Host has saved for a message. A refused one's request may be settled. An unused one's
 * request was never dispatched. A locked one proves neither.
 */
export async function savedUnsentState(
  environmentId: string,
  commandId: string,
): Promise<"refused" | "unused" | undefined> {
  await refreshUnsentMessages();
  const entry = find(commandId, environmentId);
  if (!entry?.saved || entry.item.returning) return undefined;
  return entry.item.turn.refused ? "refused" : "unused";
}

/** Says why a message was not sent this time. It never brings back one that was taken. */
export function explainUnsentMessage(
  environmentId: string,
  commandId: string,
  reason: string,
): Promise<void> {
  return exclusive(async () => {
    await readSaved();
    const entry = find(commandId, environmentId);
    if (!entry || !reason || entry.item.reason === reason) return;
    put({ ...entry, saved: false, item: { ...entry.item, reason } });
    publish();
    await saveEntry(entry.key);
  });
}

/**
 * What is known about a message's id: never sent, waiting in the outbox, on the Host, or none of
 * these for certain.
 */
export type UnsentFate = "unused" | "pending" | "sent" | "unclear";

/**
 * Removes a message that was sent after all, and locks one whose outcome is unclear: only the
 * owner can tell, and "Use this copy" is their way out. Returns nothing when there is nothing to
 * check. Rejects when the check proves nothing.
 *
 * `check` runs outside the lock, because a remote Host may answer slowly. Whoever sends the
 * message meanwhile has taken its row, which is read again afterwards.
 */
export async function checkUnsentMessage(
  environmentId: string,
  commandId: string,
  check: (turn: OptimisticTurn) => Promise<UnsentFate>,
): Promise<UnsentFate | undefined> {
  await refreshUnsentMessages();
  const checked = find(commandId, environmentId);
  if (!checked || checked.item.returning) return undefined;
  const fate = await check(checked.item.turn);
  if (fate === "sent") await removeUnsentMessage(environmentId, commandId);
  if (fate === "unclear")
    await exclusive(async () => {
      await readSaved();
      const entry = find(commandId, environmentId);
      if (!entry) return;
      setReturning(entry.stableId, true);
      await saveEntry(entry.key);
    });
  return fate;
}

/**
 * Makes a message ready to be sent again, and returns it with the id it must be sent under. That
 * id is saved before this resolves, so a restart or another window sends it under the same id.
 * Returns nothing when there is nothing to send. When this rejects, nothing may be sent.
 */
export async function prepareUnsentRetry(
  environmentId: string,
  commandId: string,
  check: (turn: OptimisticTurn) => Promise<UnsentFate>,
): Promise<UnsentMessage | undefined> {
  const fate = await checkUnsentMessage(environmentId, commandId, check);
  if (fate === "pending")
    throw new Error(t("This message is already being sent. Wait until that is finished."));
  if (fate !== "unused") return undefined;
  return exclusive(async () => {
    const rows = await readSaved();
    const entry = find(commandId, environmentId);
    if (!entry || entry.item.returning) return undefined;
    if (!entry.saved) await saveEntry(entry.key);
    // A copy that a stopped move left behind must not keep the old id.
    for (const { sessionId } of rows)
      if (isRowOf(sessionId, entry.stableId) && sessionId !== entry.key) {
        await clearRow(sessionId);
        drop(sessionId);
      }
    const before = entries.get(entry.key);
    if (!before?.saved || before.item.returning) return undefined;
    const { turn } = before.item;
    // A command only goes back to the message box, where the owner can run it.
    if (turn.command) return undefined;
    if (turn.refused || remoteRequestPastRetryLimit(turn.commandId)) {
      const next = { ...turn, commandId: newRequestId(), refused: false };
      put({ ...before, saved: false, item: { ...before.item, turn: next } });
      try {
        await saveEntry(before.key);
      } catch (error) {
        // The Host's copy decides which id counts. This one was never used.
        const current = entries.get(before.key);
        if (current?.item.turn.commandId === next.commandId && !current.saved) {
          put(before);
          publish();
        }
        throw error;
      }
    }
    const ready = entries.get(before.key);
    return ready?.saved && !ready.item.returning ? ready.item : undefined;
  });
}

/**
 * The outbox has the message now. Call this before its request is dispatched, and do not dispatch
 * when it rejects: while a message has a row, its request was never dispatched.
 */
export function handOverUnsentMessage(environmentId: string, commandId: string): Promise<void> {
  return exclusive(async () => {
    const rows = await readSaved();
    const entry = find(commandId, environmentId);
    if (!entry) return;
    const { stableId } = entry;
    // It leaves the list only after every copy is gone, so a second attempt repeats the cleanup.
    for (const { sessionId } of rows) if (isRowOf(sessionId, stableId)) await clearRow(sessionId);
    returns.delete(stableId);
    for (const key of entries.keys()) if (isRowOf(key, stableId)) drop(key);
    turnEnds.delete(stableId);
    publish();
  });
}

/**
 * Removes a message and every copy a stopped move may have left. It is gone here at once. Rejects
 * when its rows could not be cleared, which the next sync tries again.
 */
export function removeUnsentMessage(environmentId: string, commandId: string): Promise<void> {
  const entry = find(commandId, environmentId);
  if (!entry) return Promise.resolve();
  const { stableId } = entry;
  removed.add(stableId);
  returns.delete(stableId);
  for (const key of entries.keys()) if (isRowOf(key, stableId)) drop(key);
  // Whoever sends it has the callback now. A refusal brings it back with the message.
  turnEnds.delete(stableId);
  publish();
  return exclusive(() => clearCopies(stableId));
}

async function clearCopies(stableId: string, rows?: SavedRow[]): Promise<void> {
  // Kept again since then.
  if (!removed.has(stableId)) return;
  for (const { sessionId } of rows ?? (await savedRows()))
    if (isRowOf(sessionId, stableId)) {
      await clearRow(sessionId);
      markUnsentRow(sessionId, false);
    }
  removed.delete(stableId);
}

/**
 * A new chat got its id, or a discarded one left its tab: its unsent messages stay with the tab.
 * Resolves once they are saved there and their old rows are cleared. Other messages don't matter.
 */
export async function moveUnsentMessages(
  environmentId: string,
  from: string,
  to: string,
): Promise<void> {
  if (from === to) return;
  // A move back replaces the one it undoes.
  moves.delete(JSON.stringify([environmentId, to, from]));
  moves.set(JSON.stringify([environmentId, from, to]), { environmentId, from, to });
  keepPlace(environmentId, to);
  applyMoves();
  publish();
  // The source may not be loaded in this window.
  await exclusive(async () => {
    const failed = await sync();
    const left = unfinishedMove({ environmentId, from, to });
    if (left)
      throw failed.get(left.stableId) ?? new Error("An unsent message is not in its chat yet.");
    if (failed.size) retryLater();
  });
}

/** A message that moved, but is not saved in its new place or still has its old row. */
function unfinishedMove(move: {
  environmentId: string;
  from: string;
  to: string;
}): Entry | undefined {
  return [...entries.values()].find(
    (entry) =>
      entry.environmentId === move.environmentId &&
      entry.chat === move.to &&
      entry.oldKeys.some((old) => chatOf(old) === move.from),
  );
}

/** Moves the known messages in memory, so they are never hidden. Their old rows stay for now. */
function applyMoves(): void {
  for (const { environmentId, from, to } of moves.values())
    for (const entry of Array.from(entries.values())) {
      if (entry.environmentId !== environmentId || entry.chat !== from) continue;
      const key = rowKey(entry.stableId, to);
      const known = entries.get(key);
      const oldKeys = [...(known ?? entry).oldKeys, entry.key].filter((old) => old !== key);
      // A copy that already arrived is newer than the one it was made from.
      put({ ...(known ?? { ...entry, saved: false }), key, chat: to, oldKeys });
      drop(entry.key);
    }
}

/**
 * Puts a message back into a composer. The mark is saved first, so Try again and Delete stay off
 * in every window and after a restart. The message leaves the list only once `saveDraft` has saved
 * that composer's draft; until then this is tried again. Returns whether the composer took it.
 */
export async function returnUnsentMessage(
  environmentId: string,
  commandId: string,
  putBack: () => boolean,
  saveDraft: () => Promise<void>,
): Promise<boolean> {
  const stableId = await exclusive(async () => {
    // Another window may have sent, deleted or returned it.
    await readSaved();
    const entry = find(commandId, environmentId);
    if (!entry || entry.item.returning) return undefined;
    setReturning(entry.stableId, true);
    try {
      await saveEntry(entry.key);
    } catch (error) {
      // Nothing was put back. The mark may be saved anyway, so the row is written again.
      setReturning(entry.stableId, false);
      throw error;
    }
    return entry.stableId;
  });
  // It may have been deleted with its chat, or unlocked, while the mark was saved.
  if (stableId === undefined || !findStable(stableId)?.item.returning) return false;
  if (!putBack()) {
    setReturning(stableId, false);
    await exclusive(() => saveStable(stableId));
    return false;
  }
  returns.set(stableId, saveDraft);
  // Not awaited: a slow draft save must not hold up the chat.
  void finishReturn(stableId);
  return true;
}

function setReturning(stableId: string, on: boolean): void {
  const entry = findStable(stableId);
  if (!entry) return;
  put({ ...entry, saved: false, item: { ...entry.item, returning: on ? true : undefined } });
  publish();
}

async function saveStable(stableId: string): Promise<void> {
  const entry = findStable(stableId);
  if (entry) await saveChange(entry.key);
}

/**
 * The owner checked the composer and the chat, and wants this copy. Its automatic removal ends,
 * and Try again and Delete work again. Its old id may have been used, so it never sends again.
 */
export function unlockUnsentMessage(commandId: string): Promise<void> {
  const entry = find(commandId);
  if (!entry) return Promise.resolve();
  const { stableId } = entry;
  returns.delete(stableId);
  const turn = { ...entry.item.turn, refused: true };
  put({ ...entry, saved: false, item: { ...entry.item, turn, returning: undefined } });
  publish();
  return exclusive(() => saveStable(stableId));
}

/** Removes a returned message once its draft is saved. Never rejects: it is tried again. */
async function finishReturn(stableId: string): Promise<void> {
  const saveDraft = returns.get(stableId);
  if (!saveDraft || finishing.has(stableId)) return;
  finishing.add(stableId);
  try {
    await saveDraft();
    // Another window may have unlocked it.
    await refreshUnsentMessages();
    if (returns.get(stableId) !== saveDraft) return;
    returns.delete(stableId);
    const entry = findStable(stableId);
    if (entry?.item.returning)
      await removeUnsentMessage(entry.environmentId, entry.item.turn.commandId);
  } catch (error) {
    console.warn("A message put back into the composer is kept until its draft is saved", error);
    retryLater();
  } finally {
    finishing.delete(stableId);
  }
}

/**
 * Reads the saved messages and saves what is waiting. Panes share one read, and nothing is read
 * again while this window has nothing to save.
 */
export async function syncUnsentMessages(): Promise<void> {
  const waiting =
    !loaded ||
    removed.size > 0 ||
    moves.size > 0 ||
    returns.size > 0 ||
    goneChats.size > 0 ||
    goneEnvironments.size > 0 ||
    [...entries.values()].some((entry) => !entry.saved || entry.oldKeys.length);
  if (!waiting) return;
  // Each on its own and not awaited: a slow draft save must not hold up this list.
  for (const stableId of returns.keys()) void finishReturn(stableId);
  syncing ??= exclusive(async () => {
    for (const error of (await sync()).values()) throw error;
  }).finally(() => {
    syncing = undefined;
  });
  await syncing;
  retryDelay = RETRY_MS;
}

/**
 * Reads the saved messages, for example before one is sent again. It saves nothing, so a message
 * that cannot be saved never holds up another.
 */
export function refreshUnsentMessages(): Promise<void> {
  return exclusive(async () => void (await readSaved()));
}

async function readSaved(): Promise<SavedRow[]> {
  const rows = await savedRows();
  const drafts = new Map<string, unknown>();
  for (const { sessionId: key, draft } of rows)
    if (typeof key === "string" && key.startsWith(UNSENT_ROW_PREFIX)) drafts.set(key, draft);
  for (const [key, draft] of drafts) {
    const known = entries.get(key);
    const moved = known
      ? undefined
      : [...entries.values()].find((entry) => entry.oldKeys.includes(key));
    // The row in its new place is newer, or another window already took it from there.
    if (moved && (moved.saved || drafts.has(moved.key))) continue;
    const entry = restoreEntry(key, draft);
    if (!entry || removed.has(entry.stableId)) continue;
    const turn = { ...entry.item.turn, onTurnEnded: turnEnds.get(entry.stableId) };
    const waiting = moved ?? (known && !known.saved ? known : undefined);
    if (waiting) {
      // This window's change is kept, unless another window saved a new id to send it with.
      const sameId = waiting.item.turn.commandId === turn.commandId;
      put({
        ...waiting,
        onHost: true,
        saved: !sameId && !moved,
        item: sameId ? waiting.item : { ...entry.item, turn },
      });
      continue;
    }
    const same =
      known?.item.turn.commandId === entry.item.turn.commandId &&
      !!known.item.returning === !!entry.item.returning &&
      !!known.item.turn.refused === !!entry.item.turn.refused;
    // This window's copy also has its image previews.
    if (!known || !same)
      put({
        ...entry,
        item: { ...entry.item, turn },
        oldKeys: known?.oldKeys ?? [],
      });
  }
  // Another window sent or deleted these, also when this window has a change it could not save.
  for (const entry of entries.values())
    if (
      entry.onHost &&
      !drafts.has(entry.key) &&
      (entry.saved || !entry.oldKeys.some((old) => drafts.has(old)))
    )
      drop(entry.key);
  loaded = true;
  applyMoves();
  publish();
  return rows;
}

/** Saves and clears what is waiting, each on its own. Returns the failures by stable id. */
async function sync(): Promise<Map<string, unknown>> {
  const pendingMoves = [...moves];
  const rows = await readSaved();
  const failed = new Map<string, unknown>();
  for (const stableId of Array.from(removed))
    await clearCopies(stableId, rows).catch((error: unknown) => failed.set(stableId, error));
  for (const entry of Array.from(entries.values()))
    if (!entry.saved || entry.oldKeys.length)
      await saveEntry(entry.key).catch((error: unknown) => failed.set(entry.stableId, error));
  for (const [id, move] of pendingMoves)
    if (moves.get(id) === move && !unfinishedMove(move)) moves.delete(id);
  if (goneChats.size || goneEnvironments.size)
    await clearGone(rows).catch((error: unknown) => failed.set("", error));
  return failed;
}

/** Clears the rows of deleted chats and computers, also those this window never loaded. */
async function clearGone(rows: SavedRow[]): Promise<void> {
  // Messages that still move away clear their old rows themselves, once they are saved.
  const moving = new Set([...moves.values()].map((move) => move.from));
  const chats = [...goneChats].filter((chat) => !moving.has(chat));
  const environments = [...goneEnvironments];
  for (const { sessionId: key, draft } of rows) {
    if (typeof key !== "string" || !key.startsWith(UNSENT_ROW_PREFIX)) continue;
    const chat = chatOf(key);
    const environmentId = object(draft) ? text(draft.environmentId) : undefined;
    // Asked again for each row: something new may have been kept there meanwhile.
    const gone =
      (chats.includes(chat) && goneChats.has(chat)) ||
      (environmentId !== undefined &&
        environments.includes(environmentId) &&
        goneEnvironments.has(environmentId));
    if (!gone) continue;
    forget(key);
    await clearRow(key);
    markUnsentRow(key, false);
  }
  publish();
  for (const chat of chats) goneChats.delete(chat);
  for (const environmentId of environments) goneEnvironments.delete(environmentId);
}

/** Drops a message whose chat or computer is gone. One that only moved is not cancelled. */
function forget(key: string): void {
  const entry = entries.get(key);
  if (!entry) return;
  drop(key);
  if (!findStable(entry.stableId)) cancelTurn(entry.stableId);
}

/** The callback of a message that starts a watched turn. */
export function unsentTurnEnd(commandId: string): ((outcome: TurnOutcome) => void) | undefined {
  const stableId = find(commandId)?.stableId;
  return stableId === undefined ? undefined : turnEnds.get(stableId);
}

/** The owner deleted the message, so the turn it was to start never runs. Call it first. */
export function cancelUnsentTurn(commandId: string): void {
  const stableId = find(commandId)?.stableId;
  if (stableId !== undefined) cancelTurn(stableId);
}

function cancelTurn(stableId: string): void {
  const onTurnEnded = turnEnds.get(stableId);
  turnEnds.delete(stableId);
  onTurnEnded?.("cancelled");
}

/** Deletes the unsent messages of a computer. Only after the owner confirmed its removal. */
export function clearUnsentEnvironment(environmentId: string): Promise<void> {
  for (const entry of Array.from(entries.values()))
    if (entry.environmentId === environmentId) forget(entry.key);
  publish();
  goneEnvironments.add(environmentId);
  return exclusive(async () => clearGone(await savedRows()));
}

/**
 * Deletes every row of a deleted chat, also one that only another window has seen. It runs after
 * a move that has already started, and never deletes a message that still has to move away.
 */
export function clearUnsentChat(chat: string): Promise<void> {
  goneChats.add(chat);
  return exclusive(async () => {
    await clearGone(await savedRows());
    if (goneChats.has(chat)) throw new Error("Unsent messages still have to leave this chat.");
  });
}

/**
 * Small files stay in the row: the attachment folder is temporary, and cleaning it would lose the
 * only copy. A larger file is written there once. A file on the Host needs neither.
 */
async function persistableFiles(files: OptimisticTurn["attachments"]) {
  let room = MAX_INLINE_CHARS;
  const result: OptimisticTurn["attachments"] = [];
  for (const file of files) {
    if (file.hostEnvironmentId || file.path || !file.data) result.push(file);
    else if (file.data.length <= room) {
      room -= file.data.length;
      result.push(file);
    } else {
      const [row] = await storeInlineQueueAttachments([{ id: "", text: "", attachments: [file] }]);
      result.push(...row.attachments);
    }
  }
  return result;
}

async function persistable({ environmentId, item: { turn, reason, returning } }: Entry) {
  const files = await persistableFiles(turn.attachments);
  const [message] = persistableQueue([
    {
      id: turn.commandId,
      text: turn.text,
      intent: turn.intent,
      authorityGeneration: turn.authorityGeneration,
      attachments: files.map((file) => (file.hostEnvironmentId ? { ...file, data: "" } : file)),
    },
  ])!;
  const attachments = message.attachments.map((file) =>
    file.hostEnvironmentId ? { ...file, missing: undefined } : file,
  );
  return {
    environmentId,
    // The attachment inventory reads this field of every draft row.
    attachments,
    message: {
      ...message,
      // Only listed once: the files can be large.
      attachments: undefined,
      ...messageCards(turn),
      reason,
      startedAt: turn.startedAt,
      turnModel: turn.turnModel,
      ...(returning ? { returning: true } : {}),
      ...(turn.refused ? { refused: true } : {}),
      ...(turn.command ? { command: true } : {}),
      ...(turn.draft ? { draft: true } : {}),
      ...(turn.draftBlockId ? { draftBlockId: turn.draftBlockId } : {}),
      ...(turn.planBlockId ? { planBlockId: turn.planBlockId } : {}),
      ...(turn.ciContext ? { ciContext: turn.ciContext } : {}),
      ...agentTextMark(turn),
    },
  };
}

const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown) => (typeof value === "string" && value ? value : undefined);

/** A damaged row stays on the Host and affects no other message. Other kinds of rows are skipped. */
function restoreEntry(key: string, raw: unknown): Entry | undefined {
  const at = key.lastIndexOf(":");
  const stableId = key.slice(UNSENT_ROW_PREFIX.length, at);
  if (!object(raw) || !object(raw.message)) return undefined;
  try {
    if (typeof raw.environmentId !== "string" || !stableId) throw new Error("Its key is damaged.");
    return {
      key,
      stableId,
      environmentId: raw.environmentId,
      chat: key.slice(at + 1),
      item: restoreMessage(raw.message, raw.attachments),
      saved: true,
      onHost: true,
      oldKeys: [],
    };
  } catch (error) {
    console.warn("A saved unsent message could not be read and was kept", error);
    return undefined;
  }
}

/** A new intent does not compile without its entry, so it cannot come back as a normal turn. */
const TURN_INTENTS = {
  default: true,
  plan: true,
  build: true,
  orchestrate: true,
} as const satisfies Record<OptimisticTurn["intent"], true>;
const isTurnIntent = (value: unknown): value is OptimisticTurn["intent"] =>
  Object.keys(TURN_INTENTS).some((intent) => intent === value);

function restoreMessage(saved: Record<string, unknown>, files: unknown): UnsentMessage {
  // A queue row needs text or a card, but this message can be only a second opinion.
  const [message] = restoreQueuedMessages([
    {
      id: saved.id,
      text: "-",
      authorityGeneration: saved.authorityGeneration,
      attachments: files,
    },
  ]);
  const { turnModel, intent } = saved;
  if (
    !message ||
    !isTurnIntent(intent) ||
    typeof saved.text !== "string" ||
    !Array.isArray(files) ||
    message.attachments.length !== files.length ||
    !object(turnModel) ||
    [turnModel.harness, turnModel.id, turnModel.name].some((part) => typeof part !== "string") ||
    typeof saved.startedAt !== "number"
  )
    throw new Error("The message is damaged.");
  const { id, attachments } = message;
  return {
    reason: text(saved.reason) ?? "",
    // Any saved value counts: a damaged mark must not let the message go out twice.
    ...(saved.returning === undefined ? {} : { returning: true as const }),
    turn: {
      commandId: id,
      text: saved.text,
      attachments,
      intent,
      startedAt: saved.startedAt,
      turnModel: turnModel as OptimisticTurn["turnModel"],
      authorityGeneration: message.authorityGeneration,
      ...restoreMessageCards(saved),
      ciContext: text(saved.ciContext),
      // Any saved value counts: a damaged mark must not give the text the owner's rights.
      ...(saved.agentText === undefined ? {} : { agentText: true as const }),
      // Any saved value counts: a damaged mark must not let Try again send a command as a message.
      ...(saved.command === undefined ? {} : { command: true as const }),
      draftBlockId: text(saved.draftBlockId),
      planBlockId: text(saved.planBlockId),
      draft: saved.draft === true,
      refused: saved.refused === true,
    },
  };
}

subscribeUnsentRowClears((key) => {
  if (!entries.has(key)) return;
  // A message that just moved to another row is not deleted with this one.
  forget(key);
  publish();
  // A save of this row may be running, and it must not bring the row back.
  void exclusive(async () => {
    if (!entries.has(key)) await clearRow(key);
  }).catch((error: unknown) =>
    console.warn("The unsent message of a deleted chat could not be removed", error),
  );
});

export function resetUnsentMessagesForTests(): void {
  for (const key of entries.keys()) markUnsentRow(key, false);
  entries.clear();
  lists.clear();
  turnEnds.clear();
  removed.clear();
  moves.clear();
  goneChats.clear();
  goneEnvironments.clear();
  returns.clear();
  finishing.clear();
  clearTimeout(retryTimer);
  retryTimer = undefined;
  retryDelay = RETRY_MS;
  loaded = false;
  syncing = undefined;
  work = Promise.resolve();
}
