import { createStore } from "../../../shared/lib/store";

export type TranscriptJump = {
  blockId: string;
  query?: string;
  token: number;
  /** Loads no older messages for it: a block that is not loaded leaves the chat where it opens. */
  loadedOnly?: true;
};

const pending = new Map<string, TranscriptJump>();
const store = createStore();
let nextToken = 0;

export function requestTranscriptJump(sessionId: string, blockId: string, query?: string): void {
  pending.set(sessionId, { blockId, query, token: ++nextToken });
  store.notify();
}

/** Goes to the block only when it is in the part of the chat that is loaded first. */
export function requestLoadedTranscriptJump(sessionId: string, blockId: string): void {
  pending.set(sessionId, { blockId, token: ++nextToken, loadedOnly: true });
  store.notify();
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
