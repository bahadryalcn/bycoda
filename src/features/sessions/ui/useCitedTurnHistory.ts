import { useEffect, useRef } from "react";
import type { Block } from "../model/session";
import {
  dropTranscriptJump,
  LOADED_JUMP_WAIT_MS,
  viewLoadedTranscriptJump,
  type TranscriptJump,
} from "../model/transcriptJump";

/**
 * An explicit citation can demand older bounded pages; ordinary renders never do. A jump that is
 * only for loaded messages never does either. It ends when the first page does not have its block,
 * when the transcript cannot go there, and when this pane is hidden or closed.
 */
export function useCitedTurnHistory({
  visible,
  jump,
  blocks,
  hasMore,
  loading,
  error,
  load,
}: {
  visible: boolean;
  jump: TranscriptJump | null;
  blocks: readonly Block[];
  hasMore: boolean;
  loading: boolean;
  error?: string;
  load?: () => Promise<number | void> | void;
}) {
  const attempted = useRef("");
  const loadedToken = visible && jump?.loadedOnly ? jump.token : undefined;
  const loaded = loadedToken !== undefined && blocks.some((block) => block.id === jump?.blockId);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Tells the jump store that this pane shows the chat; hiding or closing the pane ends the jump.
  useEffect(
    () => (loadedToken === undefined ? undefined : viewLoadedTranscriptJump(loadedToken)),
    [loadedToken],
  );
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Times out a jump whose loaded block cannot be reached, so a later update never moves the chat.
  useEffect(() => {
    if (loadedToken === undefined || !loaded) return;
    const timer = setTimeout(() => dropTranscriptJump(loadedToken), LOADED_JUMP_WAIT_MS);
    return () => clearTimeout(timer);
  }, [loadedToken, loaded]);
  useEffect(() => {
    if (jump?.loadedOnly) {
      if (visible && blocks.length && !blocks.some((block) => block.id === jump.blockId))
        dropTranscriptJump(jump.token);
      return;
    }
    if (
      !visible ||
      !jump ||
      !hasMore ||
      loading ||
      error ||
      !load ||
      blocks.some((block) => block.id === jump.blockId)
    )
      return;
    const key = `${jump.token}:${blocks.length}`;
    if (attempted.current === key) return;
    attempted.current = key;
    let cancelled = false;
    let started = false;
    // RemoteSession owns request identity, revision, cancellation and error UI.
    // Reattempt only after actual page progress or a new citation, never a render loop.
    void Promise.resolve()
      .then(() => {
        if (cancelled) return;
        started = true;
        return load();
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      if (!started && attempted.current === key) attempted.current = "";
    };
  }, [visible, jump, blocks, hasMore, loading, error, load]);
}
