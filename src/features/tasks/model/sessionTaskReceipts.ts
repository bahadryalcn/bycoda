/**
 * What this computer remembers of a `/task` whose result is not known yet. A record holds no
 * message text: its key has a hash of the request. This file imports no other feature, because
 * `connections` calls it when a chat is deleted.
 */
const PREFIX = "bycoda.session-task.creation.v1:";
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
const deletions = new Map<string, { environmentId: string }>();

/** Call the result when an attempt ends. It removes what that attempt saved after a deletion. */
export function watchChatDeletion(sessionId: string): () => void {
  const before = deletions.get(sessionId);
  return () => {
    const latest = deletions.get(sessionId);
    if (latest && latest !== before) forgetChat(sessionId, latest.environmentId);
  };
}

const chatPrefix = (sessionId: string) => `${PREFIX}${encodeURIComponent(sessionId)}:`;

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

function environmentOf(raw: string): string | undefined {
  try {
    const value = JSON.parse(raw) as { environmentId?: unknown } | null;
    return typeof value?.environmentId === "string" ? value.environmentId : undefined;
  } catch {
    return undefined;
  }
}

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

export function removeReceipt(key: string): void {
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
  } catch (error) {
    // Reading a record checks it again, so this only leaves more behind.
    console.warn("Could not clean up task creation receipts:", error);
  }
}

/** Removes a deleted chat's records. One sent to another Host stays: the chat may live there. */
function forgetChat(sessionId: string, environmentId: string): void {
  try {
    for (const key of savedKeys(chatPrefix(sessionId))) {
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
  deletions.set(params.sessionId, { environmentId });
  forgetChat(params.sessionId, environmentId);
}
