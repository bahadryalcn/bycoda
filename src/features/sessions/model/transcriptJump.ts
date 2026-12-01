import { createStore } from "../../../shared/lib/store";

export type TranscriptJump = {
  blockId: string;
  query?: string;
  token: number;
  /**
   * Loads no older messages for it: a block that is not loaded leaves the chat where it opens.
   * It lasts only while its chat is on screen, so it never moves the chat at a later visit.
   */
  loadedOnly?: true;
};

/** How long a jump to a loaded message waits for its chat to appear, or to reach its block. */
export const LOADED_JUMP_WAIT_MS = 5_000;

const pending = new Map<string, TranscriptJump>();
/** How many visible panes show the chat of a jump to a loaded message, by its token. */
const viewers = new Map<number, number>();
const store = createStore();
let nextToken = 0;

export function requestTranscriptJump(sessionId: string, blockId: string, query?: string): void {
  pending.set(sessionId, { blockId, query, token: ++nextToken });
  store.notify();
}

/**
 * Goes to the block only when it is in the part of the chat that is loaded first. Call it only
 * when this window has just put the chat on screen.
 */
export function requestLoadedTranscriptJump(sessionId: string, blockId: string): void {
  const token = ++nextToken;
  pending.set(sessionId, { blockId, token, loadedOnly: true });
  setTimeout(() => dropUnseenJump(token), LOADED_JUMP_WAIT_MS);
  store.notify();
}

function dropUnseenJump(token: number): void {
  if (!viewers.has(token)) dropTranscriptJump(token);
}

/**
 * A visible pane shows the chat of a jump to a loaded message. When the last one is hidden or
 * closed, the jump ends. The short wait keeps it when a pane is only mounted again.
 */
export function viewLoadedTranscriptJump(token: number): () => void {
  viewers.set(token, (viewers.get(token) ?? 0) + 1);
  return () => {
    const left = (viewers.get(token) ?? 1) - 1;
    if (left) viewers.set(token, left);
    else {
      viewers.delete(token);
      setTimeout(() => dropUnseenJump(token), 0);
    }
  };
}

/** Gives up a jump. Its token is unique, so a newer one stays. */
export function dropTranscriptJump(token: number): void {
  for (const [sessionId, jump] of pending)
    if (jump.token === token) clearTranscriptJump(sessionId, token);
}

export function peekTranscriptJump(sessionId: string): TranscriptJump | null {
  return pending.get(sessionId) ?? null;
}

export function clearTranscriptJump(sessionId: string, token: number): void {
  if (pending.get(sessionId)?.token !== token) return;
  pending.delete(sessionId);
  store.notify();
}

export function subscribeTranscriptJump(listener: () => void): () => void {
  return store.subscribe(listener);
}
