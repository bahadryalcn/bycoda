import { useEffect, useState, useSyncExternalStore } from "react";
import {
  composerDraftOf,
  setComposerDraftSnapshot,
  subscribeComposerDrafts,
} from "../model/draftCache";
import { composerDraftsLoaded, subscribeComposerDraftLoadState } from "../data/composerDraftStore";
import type { Block } from "../model/session";
import { useStableCallback } from "../../../shared/hooks/useStableCallback";
import { blockDigest } from "../../sync/public/conversationDigest";

/**
 * The saved turn's content. A file counts by its id, name and size: its path and bytes are only
 * known to the computer that added it, so the Host's copy of the same turn has neither.
 */
const sourceDigest = (block: Block): string => blockDigest(block);

/**
 * The block with its files marked as the Host's own, so the message box sends them back as
 * references. A path in them belongs to the Host's computer and must not be read here.
 */
export function hostFiles(block: Block, environmentId: string | undefined): Block {
  if (!environmentId || !block.attachments?.length) return block;
  return {
    ...block,
    attachments: block.attachments.map(({ path: _path, ...file }) => ({
      ...file,
      hostEnvironmentId: environmentId,
    })),
  };
}

function tieComposer(sessionId: string, block: Block): void {
  setComposerDraftSnapshot(sessionId, {
    ...composerDraftOf(sessionId),
    sourceDraftId: block.id,
    sourceDraftDigest: sourceDigest(block),
  });
}

function composerSource(sessionId: string): string {
  const { sourceDraftId, sourceDraftDigest } = composerDraftOf(sessionId);
  return `${sourceDraftId}\n${sourceDraftDigest}`;
}

function composerEmpty(sessionId: string): boolean {
  const current = composerDraftOf(sessionId);
  return !current.text && !current.attachments.length && !current.mcpTags.length;
}

/**
 * Puts a saved turn into an empty composer, once, unless `hold`. The composer is tied to it only
 * while it still holds it: emptying the box ends that (draftCache), and then the turn is put back
 * only by `putBack`. `onProject` hands the text to a mounted composer. A composer with other text
 * keeps it; the turn follows once that is sent or cleared.
 */
export function useSavedDraftProjection(
  sessionId: string,
  block: Block | undefined,
  hold = false,
  onProject?: (block: Block) => void,
  environmentId?: string,
) {
  const key = block ? `${sessionId}:${block.id}` : undefined;
  const loaded = useSyncExternalStore(
    subscribeComposerDraftLoadState,
    composerDraftsLoaded,
    composerDraftsLoaded,
  );
  const empty = useSyncExternalStore(
    subscribeComposerDrafts,
    () => composerEmpty(sessionId),
    () => composerEmpty(sessionId),
  );
  const projectInto = useStableCallback(onProject);
  const digest = block ? sourceDigest(block) : undefined;
  const source = useSyncExternalStore(
    subscribeComposerDrafts,
    () => composerSource(sessionId),
    () => composerSource(sessionId),
  );
  const putBack = useStableCallback((saved: Block) => {
    const current = composerDraftOf(sessionId);
    const whole = hostFiles(saved, environmentId);
    const blank = composerEmpty(sessionId);
    setComposerDraftSnapshot(sessionId, {
      ...current,
      ...(blank ? { text: saved.text, attachments: whole.attachments ?? [] } : {}),
      sourceDraftId: saved.id,
      sourceDraftDigest: sourceDigest(saved),
    });
    projectInto?.(whole);
  });
  const [failure, setFailure] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!loaded || !block || !key) return;
    // oxlint-disable-next-line react-hooks-js/set-state-in-effect -- Clear the previous draft's failure before this attempt.
    setFailure(undefined);
    if (hold || !empty || composerDraftOf(sessionId).sourceDraftId === block.id) return;
    try {
      putBack(block);
    } catch {
      setFailure(key);
    }
  }, [sessionId, key, block, loaded, attempt, empty, hold, putBack]);
  return {
    projected: loaded && !!block && source === `${block.id}\n${digest}`,
    /** After a refused Send, which emptied the box and then returned the text. */
    tie: useStableCallback(() => {
      if (block && !composerEmpty(sessionId)) tieComposer(sessionId, block);
    }),
    putBack,
    failed: !!key && failure === key,
    retry: () => setAttempt((value) => value + 1),
  };
}
