/**
 * What this computer remembers of a `/task` whose result is not known yet. A record holds no
 * message text: its key has a hash of the request. This file imports no other feature, because
 * `connections` calls it when a chat is deleted.
 */
const PREFIX = "bycoda.session-task.creation.v1:";
/** The latest finished attempt of each request. An attempt that waited for it uses its task. */
const FINISHED_PREFIX = "bycoda.session-task.finished.v1:";
/** An id only recovers the send it was made for. After this time the owner decides. */
export const RECEIPT_LIFETIME_MS = 24 * 60 * 60 * 1000;

type SentReceipt = {
  /** When it was first sent. A retry does not change it. */
  at: number;
  environmentId: string;
  id: string;
  /** The machine, Host and project, exactly as `composeWork` compares them. */
  target: string;
};
export type SavedReceipt = { kind: "sent"; receipt: SentReceipt } | { kind: "unknown" };

/** The latest deletion of each chat. A new object for each one. */
const deletions = new Map<string, { environmentId: string; order: number; kept: boolean }>();
/** Chats whose records stay when they are deleted, with how many callers need that. */
const held = new Map<string, number>();
let deletionCount = 0;

/** Call this when a send starts, and pass the result to `chatDeletedSince`. */
export const chatDeletionMark = (): number => deletionCount;

/** Whether this window deleted the chat after the mark. */
export const chatDeletedSince = (sessionId: string, mark: number): boolean =>
  (deletions.get(sessionId)?.order ?? 0) > mark;

/** Call the result when an attempt ends. It removes what that attempt saved after a deletion. */
export function watchChatDeletion(sessionId: string): () => void {
  const before = deletions.get(sessionId);
  return () => {
    const latest = deletions.get(sessionId);
    if (latest && latest !== before && !latest.kept) forgetChat(sessionId, latest.environmentId);
  };
}

/** Keeps a chat's records if it is deleted, until the result is called. */
export function holdRecords(sessionId: string): () => void {
  held.set(sessionId, (held.get(sessionId) ?? 0) + 1);
  return () => {
    const left = (held.get(sessionId) ?? 1) - 1;
    if (left) held.set(sessionId, left);
    else held.delete(sessionId);
  };
}

/**
 * Call this right before a chat that was only a draft is deleted, and the result after that, also
 * if it failed. Its tab then still finds every earlier attempt, also when both have the same id.
 */
export function keepRecordsOnDiscard(chat: string, tab: string): () => void {
  copySessionTaskRecords(chat, tab);
  return chat === tab ? holdRecords(chat) : () => undefined;
}

const chatPrefix = (sessionId: string, prefix = PREFIX) =>
  `${prefix}${encodeURIComponent(sessionId)}:`;
const finishedKey = (key: string) => `${FINISHED_PREFIX}${key.slice(PREFIX.length)}`;

/** The request's part of a key. It is the same in every chat. */
export const requestHash = (key: string): string => key.slice(key.lastIndexOf(":") + 1);

export async function receiptKey(sessionId: string, request: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(request));
  const hash = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0"));
  return `${chatPrefix(sessionId)}${hash.join("")}`;
}

function parse(raw: string, now: number): SavedReceipt {
  try {
    const value = JSON.parse(raw) as Partial<SentReceipt> | null;
    if (
      typeof value?.at === "number" &&
      // A small clock correction may put the save slightly in the future.
      value.at <= now + 60_000 &&
      now - value.at < RECEIPT_LIFETIME_MS &&
      [value.id, value.environmentId, value.target].every(
        (field) => typeof field === "string" && field,
      )
    )
      return { kind: "sent", receipt: value as SentReceipt };
  } catch {
    // Damaged: whether its send made a task is unknown.
  }
  return { kind: "unknown" };
}

function fieldOf(raw: string, field: "environmentId" | "id"): string | undefined {
  try {
    const value = (JSON.parse(raw) as Record<string, unknown> | null)?.[field];
    return typeof value === "string" ? value : undefined;
  } catch {
    return undefined;
  }
}
const environmentOf = (raw: string) => fieldOf(raw, "environmentId");
const idOf = (raw: string) => fieldOf(raw, "id");

function savedKeys(prefix: string): string[] {
  return Array.from({ length: window.localStorage.length }, (_, index) =>
    window.localStorage.key(index),
  ).filter((key): key is string => !!key?.startsWith(prefix));
}

export function readReceipt(key: string, now = Date.now()): SavedReceipt | undefined {
  const raw = window.localStorage.getItem(key);
  return raw === null ? undefined : parse(raw, now);
}

/** Throws when it cannot be saved. Nothing may be sent then: after a restart, only this finds it. */
export function saveReceipt(key: string, receipt: Omit<SentReceipt, "at">, now = Date.now()): void {
  window.localStorage.setItem(key, JSON.stringify({ at: now, ...receipt }));
}

/**
 * What is saved for a request, to see whether another window changed it. The same record can be
 * under a tab and its chat, so each one counts once.
 */
export type RequestState = { records: string; finished: string };

export function readRequestState(keys: readonly string[]): RequestState {
  const read = (names: readonly string[]) =>
    [...new Set(names.flatMap((name) => window.localStorage.getItem(name) ?? []))].sort().join();
  return { records: read(keys), finished: read(keys.map(finishedKey)) };
}

type FinishedTask = { machineId: string; taskId: string; environmentId: string };

/** Throws when it cannot be saved. The record must stay then, so the next attempt finds the task. */
export function saveFinished(
  keys: readonly string[],
  id: string,
  task: FinishedTask,
  now = Date.now(),
): void {
  // The id makes each finished attempt different, also when it found the same task.
  const raw = JSON.stringify({ at: now, attempt: id, ...task });
  for (const key of keys) window.localStorage.setItem(finishedKey(key), raw);
}

/** The task of the latest finished attempt. */
export function readFinished(keys: readonly string[]): FinishedTask | undefined {
  let latest: (FinishedTask & { at: number }) | undefined;
  for (const key of keys) {
    const value = parseFinished(window.localStorage.getItem(finishedKey(key)));
    if (value && (!latest || value.at > latest.at)) latest = value;
  }
  return latest;
}

function parseFinished(raw: string | null): (FinishedTask & { at: number }) | undefined {
  try {
    const value = JSON.parse(raw ?? "null") as Partial<FinishedTask & { at: number }> | null;
    return typeof value?.at === "number" &&
      [value.machineId, value.taskId, value.environmentId].every(
        (field) => typeof field === "string" && field,
      )
      ? (value as FinishedTask & { at: number })
      : undefined;
  } catch {
    return undefined;
  }
}

/** Puts a request's record under its other keys too. A record that is already there stays. */
export function shareReceipt(from: string, keys: readonly string[]): void {
  try {
    const raw = window.localStorage.getItem(from);
    if (raw === null) return;
    for (const key of keys)
      if (window.localStorage.getItem(key) === null) window.localStorage.setItem(key, raw);
  } catch (error) {
    console.warn("A task creation receipt could not be copied:", error);
  }
}

/**
 * A first send that certainly never left: its records go, and those they replaced come back, each
 * under its own key. A key with another attempt's record is left alone.
 */
export function undoAttempt(
  keys: readonly string[],
  id: string,
  replaced: ReadonlyMap<string, string>,
): void {
  for (const key of keys) {
    try {
      if (idOf(window.localStorage.getItem(key) ?? "") !== id) continue;
      const earlier = replaced.get(key);
      if (earlier === undefined) removeReceipt(key);
      else window.localStorage.setItem(key, earlier);
    } catch (error) {
      // The record stays, so the same request uses its id again.
      console.warn("The receipt of an unsent task was kept:", error);
    }
  }
}

/**
 * Removes the records of one finished attempt. Its message may have moved, so every chat's copy
 * with its id goes. `replaced` has the records the owner's "Create new task" took the place of.
 * The record of a later attempt stays.
 */
export function forgetAttempt(
  key: string,
  id: string,
  replaced: ReadonlyMap<string, string>,
): void {
  try {
    const request = `:${requestHash(key)}`;
    for (const saved of savedKeys(PREFIX)) {
      const raw = window.localStorage.getItem(saved);
      if (raw === null || !saved.endsWith(request)) continue;
      if (idOf(raw) === id || replaced.get(saved) === raw) removeReceipt(saved);
    }
  } catch (error) {
    // The same request then finds its task, or asks.
    console.warn("A finished task creation receipt was kept:", error);
  }
}

/**
 * Call this when unsent messages move between a tab and its chat, and before a chat that was only
 * a draft is deleted. The same request then still finds its earlier attempt. It copies, so the old
 * place still works, and a record that is already there stays.
 */
export function copySessionTaskRecords(from: string, to: string): void {
  if (from === to) return;
  try {
    const prefix = chatPrefix(from);
    for (const key of savedKeys(prefix)) {
      const target = `${chatPrefix(to)}${key.slice(prefix.length)}`;
      const raw = window.localStorage.getItem(key);
      if (raw !== null && window.localStorage.getItem(target) === null)
        window.localStorage.setItem(target, raw);
    }
  } catch (error) {
    console.warn("Task creation receipts could not be copied:", error);
  }
}

function removeReceipt(key: string): void {
  try {
    window.localStorage.removeItem(key);
  } catch (error) {
    console.warn("Could not remove a task creation receipt:", error);
  }
}

/**
 * Removes entries no request can match and takes the id out of expired and damaged records. Those
 * stay a question until the owner answers it or deletes the chat, also if the clock goes back.
 */
export function cleanReceipts(now = Date.now()): void {
  try {
    for (const key of savedKeys(PREFIX)) {
      const raw = window.localStorage.getItem(key);
      if (!/^[^:]+:[0-9a-f]{64}$/.test(key.slice(PREFIX.length))) removeReceipt(key);
      else if (raw !== null && parse(raw, now).kind === "unknown") {
        const unknown = JSON.stringify({ unknown: true, environmentId: environmentOf(raw) });
        if (raw !== unknown) window.localStorage.setItem(key, unknown);
      }
    }
    for (const key of savedKeys(FINISHED_PREFIX)) {
      const at = parseFinished(window.localStorage.getItem(key))?.at;
      if (at === undefined || Math.abs(now - at) >= RECEIPT_LIFETIME_MS) removeReceipt(key);
    }
  } catch (error) {
    // Reading a record checks it again, so this only leaves more behind.
    console.warn("Could not clean up task creation receipts:", error);
  }
}

/** Removes a deleted chat's records. One sent to another Host stays: the chat may live there. */
function forgetChat(sessionId: string, environmentId: string): void {
  try {
    const keys = [chatPrefix(sessionId), chatPrefix(sessionId, FINISHED_PREFIX)].flatMap(savedKeys);
    for (const key of keys) {
      const sentTo = environmentOf(window.localStorage.getItem(key) ?? "");
      if (!sentTo || sentTo === environmentId) removeReceipt(key);
    }
  } catch (error) {
    console.warn("A deleted chat's task creation receipts were kept:", error);
  }
}

/** Drops the task records of a conversation a `sessions.delete` request removed. */
export function forgetDeletedSessionTasks(
  environmentId: string | undefined,
  method: string,
  params: unknown,
): void {
  if (
    method !== "sessions.delete" ||
    !environmentId ||
    !params ||
    typeof params !== "object" ||
    !("sessionId" in params) ||
    typeof params.sessionId !== "string"
  )
    return;
  deletionCount += 1;
  const kept = held.has(params.sessionId);
  deletions.set(params.sessionId, { environmentId, order: deletionCount, kept });
  if (!kept) forgetChat(params.sessionId, environmentId);
}
