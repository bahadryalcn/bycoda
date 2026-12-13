import { useMemo, useState, useSyncExternalStore } from "react";
import { isRemoteProjectPath } from "../../../shared/lib/paths";
import { hasUnsentComposerDraft, subscribeComposerDraftPresence } from "../model/draftCache";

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
  const draftKey = useSyncExternalStore(
    subscribeComposerDraftPresence,
    () =>
      sessions
        .filter((session) => {
          if (hasUnsentComposerDraft(session.id)) return true;
          if (!session.cwd || !isRemoteProjectPath(session.cwd)) return false;
          const alias = draftAliasOf?.(session.id);
          return !!alias && alias !== session.id && hasUnsentComposerDraft(alias);
        })
        .map((session) => session.id)
        .join("\0"),
    () => "",
  );
  const draftIds = useMemo(() => new Set(draftKey ? draftKey.split("\0") : []), [draftKey]);
  return useMemo(() => ({ doneIds, draftIds }), [doneIds, draftIds]);
}
