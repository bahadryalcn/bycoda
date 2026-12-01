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
 * The block with its files marked as the Host's own. The Host sends neither their path nor their
 * bytes, so the message box must send them back as references instead of reading them.
 */
export function hostFiles(block: Block, environmentId: string | undefined): Block {
  if (!environmentId || !block.attachments?.length) return block;
  return {
    ...block,
    attachments: block.attachments.map((file) =>
      file.path || file.data ? file : { ...file, hostEnvironmentId: environmentId },
    ),
  };
}

function composerEmpty(sessionId: string): boolean {
  const current = composerDraftOf(sessionId);
  return !current.text && !current.attachments.length && !current.mcpTags.length;
}

/**
 * Put a saved turn into an empty composer while keeping its durable source. With `hold` it only
 * recognizes a turn that is there already. `onProject` hands the text to a mounted composer. A
 * composer with other text keeps it; the turn follows once that is sent or cleared.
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
  const [ready, setReady] = useState<{
    key: string;
    digest: string;
    projected: boolean;
    initialDraft: string;
  }>();
  const [failure, setFailure] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!loaded || !block || !key || !digest) return;
    let cancelled = false;
    // oxlint-disable-next-line react-hooks-js/set-state-in-effect -- Clear the previous draft's failure before loading the next one.
    setFailure(undefined);
    void Promise.resolve()
      .then(() => {
        if (cancelled) return;
        const current = composerDraftOf(sessionId);
        let projected = current.sourceDraftId === block.id && current.sourceDraftDigest === digest;
        // A deliberately cleared turn keeps its mark, so it does not come back.
        if (!projected && !hold && composerEmpty(sessionId)) {
          setComposerDraftSnapshot(sessionId, {
            ...current,
            text: block.text,
            attachments: hostFiles(block, environmentId).attachments ?? [],
            sourceDraftId: block.id,
            sourceDraftDigest: digest,
          });
          projected = true;
          projectInto?.(hostFiles(block, environmentId));
        }
        setReady({ key, digest, projected, initialDraft: composerDraftOf(sessionId).text });
      })
      .catch(() => {
        if (!cancelled) setFailure(key);
      });
    return () => {
      cancelled = true;
    };
  }, [sessionId, key, block, digest, loaded, attempt, empty, hold, projectInto, environmentId]);
  return {
    ready: loaded && !!key && ready?.key === key && ready.digest === digest,
    projected: loaded && !!key && ready?.key === key && ready.digest === digest && ready.projected,
    initialDraft:
      loaded && !!key && ready?.key === key && ready.digest === digest
        ? ready.initialDraft
        : undefined,
    failed: !!key && failure === key,
    retry: () => setAttempt((value) => value + 1),
  };
}
