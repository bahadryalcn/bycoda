import { useSyncExternalStore } from "react";

const openBySession = new Map<string, boolean>();
const mountedBySession = new Map<string, number>();
const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function trimDrawerSessions() {
  let retired = [...openBySession.keys()].filter((key) => !mountedBySession.has(key)).length;
  for (const key of openBySession.keys()) {
    if (retired <= 256) break;
    if (mountedBySession.has(key)) continue;
    openBySession.delete(key);
    retired--;
  }
}

export function retainSubagentDrawerSession(sessionId: string): () => void {
  mountedBySession.set(sessionId, (mountedBySession.get(sessionId) ?? 0) + 1);
  return () => {
    const remaining = (mountedBySession.get(sessionId) ?? 1) - 1;
    if (remaining) mountedBySession.set(sessionId, remaining);
    else mountedBySession.delete(sessionId);
    trimDrawerSessions();
  };
}

export function isSubagentDrawerOpen(sessionId: string): boolean {
  return openBySession.get(sessionId) ?? false;
}

export function setSubagentDrawerOpen(sessionId: string, open: boolean): void {
  const prev = openBySession.get(sessionId) ?? false;
  if (prev === open) return;
  openBySession.delete(sessionId);
  openBySession.set(sessionId, open);
  notify();
}

export function toggleSubagentDrawer(sessionId: string): void {
  setSubagentDrawerOpen(sessionId, !isSubagentDrawerOpen(sessionId));
}

export function useSubagentDrawerOpen(sessionId: string | undefined): boolean {
  return useSyncExternalStore(
    subscribe,
    () => (sessionId ? isSubagentDrawerOpen(sessionId) : false),
    () => false,
  );
}
