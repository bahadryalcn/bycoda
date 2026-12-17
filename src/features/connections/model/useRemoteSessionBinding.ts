import { useSyncExternalStore } from "react";
import {
  REMOTE_PENDING_WORKTREE_CHANGE,
  REMOTE_TAB_BINDING_CHANGE,
  cachedRemoteSessionSummary,
  remotePendingWorktreesRaw,
  remoteTabBindingsRaw,
} from "./connections";

/** What the remote tab bindings and pending worktrees say right now. */
export type RemoteSessionBindings = {
  /** False when the tab bindings table is missing or unreadable (e.g. cleared storage). */
  readable: boolean;
  /** The host session a tab shows; none for a new session. Same answer as `remoteSessionFor`. */
  sessionFor: (shellId: string) => string | undefined;
  /** The local tab bound to a host session, if any. Same answer as `remoteShellBoundTo`. */
  shellFor: (sessionId: string) => string | undefined;
  /** The worktree a new remote tab will use. Same answer as `remotePendingWorktree`. */
  pendingWorktree: (shellId: string) => string | undefined;
  /** Whether the remote project's cached session list already knows `sessionId`. */
  hasRemoteSession: (cwd: string, sessionId: string) => boolean;
};

function parseRecord(raw: string | null): Record<string, unknown> | null {
  if (raw === null) return null;
  try {
    const value: unknown = JSON.parse(raw);
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function stringAt(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" ? value : undefined;
}

let cached:
  | { tabs: string | null; worktrees: string | null; bindings: RemoteSessionBindings }
  | undefined;

/** Referentially stable while neither stored value changes, so it is a valid snapshot. */
function bindingsSnapshot(): RemoteSessionBindings {
  const tabs = remoteTabBindingsRaw();
  const worktrees = remotePendingWorktreesRaw();
  if (cached && cached.tabs === tabs && cached.worktrees === worktrees) return cached.bindings;
  const parsedTabs = parseRecord(tabs);
  const tabRecord = parsedTabs ?? {};
  const worktreeRecord = parseRecord(worktrees) ?? {};
  const shellBySession = new Map<string, string>();
  for (const [shellId, value] of Object.entries(tabRecord)) {
    if (typeof value === "string" && !shellBySession.has(value)) shellBySession.set(value, shellId);
  }
  const bindings: RemoteSessionBindings = {
    readable: parsedTabs !== null,
    sessionFor: (shellId) => stringAt(tabRecord, shellId),
    shellFor: (sessionId) => shellBySession.get(sessionId),
    pendingWorktree: (shellId) => stringAt(worktreeRecord, shellId),
    hasRemoteSession: (cwd, sessionId) => Boolean(cachedRemoteSessionSummary(cwd, sessionId)),
  };
  cached = { tabs, worktrees, bindings };
  return bindings;
}

const EMPTY: RemoteSessionBindings = {
  readable: false,
  sessionFor: () => undefined,
  shellFor: () => undefined,
  pendingWorktree: () => undefined,
  hasRemoteSession: () => false,
};

function subscribe(onChange: () => void) {
  window.addEventListener(REMOTE_TAB_BINDING_CHANGE, onChange);
  window.addEventListener(REMOTE_PENDING_WORKTREE_CHANGE, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(REMOTE_TAB_BINDING_CHANGE, onChange);
    window.removeEventListener(REMOTE_PENDING_WORKTREE_CHANGE, onChange);
    window.removeEventListener("storage", onChange);
  };
}

/**
 * The remote tab bindings and pending worktrees. Both live in localStorage, which React
 * Compiler cannot see change, so they are read through a subscription to the binding and
 * worktree change events (and cross-window `storage`). The lookups are one object per stored
 * value, so it only changes identity when a binding or worktree changes.
 */
export function useRemoteSessionBindings(): RemoteSessionBindings {
  return useSyncExternalStore(subscribe, bindingsSnapshot, () => EMPTY);
}
