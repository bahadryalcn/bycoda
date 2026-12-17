import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { isRemoteProjectPath } from "../../../shared/lib/paths";
import { hasUnsentComposerDraft, subscribeComposerDraftPresence } from "../model/draftCache";

const EMPTY_DRAFT_IDS: ReadonlySet<string> = new Set();

function computeDraftKey(
  sessions: readonly { id: string; cwd?: string }[],
  draftAliasOf?: (sessionId: string) => string | undefined,
): string {
  if (sessions.length === 0) return "";
  let key = "";
  for (let i = 0; i < sessions.length; i += 1) {
    const session = sessions[i];
    let hasDraft = hasUnsentComposerDraft(session.id);
    if (!hasDraft && draftAliasOf && session.cwd && isRemoteProjectPath(session.cwd)) {
      const alias = draftAliasOf(session.id);
      hasDraft = !!alias && alias !== session.id && hasUnsentComposerDraft(alias);
    }
    if (hasDraft) key = key ? `${key}\0${session.id}` : session.id;
  }
  return key;
}

/**
 * Ref-stable set of session ids in `sessions` that currently hold an unsent composer draft.
 * Coalesces bursts of presence notifications (such as draft hydration) into one scan and one
 * ordinary batched React update, and skips subscribing while `sessions` is empty.
 */
export function useComposerDraftIds(
  sessions: readonly { id: string; cwd?: string }[],
  draftAliasOf?: (sessionId: string) => string | undefined,
): ReadonlySet<string> {
  // Revisiting a cached list must not reuse notifications from its last visit.
  // Keep only its small key in state, never a previous project's sessions.
  const initial = useMemo(
    () => ({ key: computeDraftKey(sessions, draftAliasOf) }),
    [sessions, draftAliasOf],
  );
  const [synced, setSynced] = useState<{ initial: typeof initial; key: string } | null>(null);
  const draftKey = synced?.initial === initial ? synced.key : initial.key;
  const latest = useRef({ sessions, draftAliasOf, initial, key: draftKey });
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Keep the latest inputs and computed key visible to the coalesced presence subscriber.
  useLayoutEffect(() => {
    latest.current = { sessions, draftAliasOf, initial, key: draftKey };
  });
  const active = sessions.length > 0;
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Subscribe to draft presence flips while rows exist and coalesce bursts into a single scan per microtask.
  useLayoutEffect(() => {
    if (!active) return;
    let pending = false;
    let disposed = false;
    const flush = () => {
      pending = false;
      if (disposed) return;
      const current = latest.current;
      const nextKey = computeDraftKey(current.sessions, current.draftAliasOf);
      if (nextKey !== current.key) {
        current.key = nextKey;
        setSynced({ initial: current.initial, key: nextKey });
      }
    };
    const onPresence = () => {
      if (pending) return;
      pending = true;
      queueMicrotask(flush);
    };
    const stop = subscribeComposerDraftPresence(onPresence);
    flush();
    return () => {
      disposed = true;
      stop();
    };
  }, [active]);
  return useMemo(() => (draftKey ? new Set(draftKey.split("\0")) : EMPTY_DRAFT_IDS), [draftKey]);
}

/**
 * Status inputs for list ranking that the list itself does not hold.
 * - `doneIds`: unseen finished sessions, plus the open session when it was unseen as it
 *   opened, so opening a Done row does not move it from under the pointer.
 * - `draftIds`: sessions whose composer holds unsent text or attachments, including the open
 *   one, so opening a draft preserves its rank. Re-renders only when the set changes.
 */
export function useSessionRankSignals(
  sessions: readonly { id: string; cwd?: string }[],
  unseenFinishedIds: ReadonlySet<string>,
  activeId: string | null | undefined,
  draftAliasOf?: (sessionId: string) => string | undefined,
): { doneIds: ReadonlySet<string>; draftIds: ReadonlySet<string> } {
  const [opened, setOpened] = useState({ activeId, unseen: unseenFinishedIds, sticky: false });
  if (opened.activeId !== activeId || opened.unseen !== unseenFinishedIds) {
    const sticky =
      !!activeId && (opened.activeId === activeId ? opened.sticky : opened.unseen.has(activeId));
    setOpened({ activeId, unseen: unseenFinishedIds, sticky });
  }
  const stickyId = opened.sticky && activeId ? activeId : null;
  const doneIds = useMemo(
    () =>
      stickyId && !unseenFinishedIds.has(stickyId)
        ? new Set([...unseenFinishedIds, stickyId])
        : unseenFinishedIds,
    [stickyId, unseenFinishedIds],
  );
  const draftIds = useComposerDraftIds(sessions, draftAliasOf);
  return useMemo(() => ({ doneIds, draftIds }), [doneIds, draftIds]);
}
