import { useEffect } from "react";
import { subscribePersistedComposerDrafts } from "../../sessions/public/composerDraftStore";
import {
  retireClosedAttachmentOwners,
  type AttachmentOwnership,
  type AttachmentOwnershipRequest,
} from "./attachmentOwnership";
import { desktopAttachmentInventory } from "./desktopAttachmentInventory";
import { subscribePersistedRemoteQueues } from "./useRemoteQueue";

/**
 * Keeps the host's attachment ownership claims in line with what this window
 * still holds: reconciles once the saved queue is readable, then again whenever
 * the persisted composer draft or the conversation's queue changes its set of
 * attachment ids. Reconciles run one after another, and a failed one only warns
 * (every claim is preserved on failure).
 */
export function useAttachmentOwnerReconcile(input: {
  ownership: AttachmentOwnership | undefined;
  online: boolean;
  queueLoaded: boolean;
  machineId: string;
  environmentId: string;
  shellId: string;
  projectKey: string;
  sharedQueueEnabled: boolean;
  activeSessionId: string | undefined;
  request: AttachmentOwnershipRequest;
}): void {
  const {
    ownership,
    online,
    queueLoaded,
    machineId,
    environmentId,
    shellId,
    projectKey,
    sharedQueueEnabled,
    activeSessionId,
    request,
  } = input;
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Subscribes to persisted draft and queue stores to keep Host attachment ownership reconciled while mounted.
  useEffect(() => {
    if (!ownership || !online || !queueLoaded) return;
    let stopped = false;
    let dirty = false;
    let scheduled = false;
    let running = false;
    let draftIds = "";
    let queueIds = "";
    const flush = async () => {
      scheduled = false;
      if (stopped || running) return;
      running = true;
      try {
        while (dirty && !stopped) {
          dirty = false;
          try {
            const sources = await desktopAttachmentInventory(
              ownership,
              machineId,
              environmentId,
              shellId,
              projectKey,
              sharedQueueEnabled ? undefined : activeSessionId,
              activeSessionId,
            );
            if (stopped) return;
            await ownership.reconcileDurable(sources);
            if (stopped) return;
            await retireClosedAttachmentOwners(
              machineId,
              environmentId,
              ownership,
              sources,
              request,
            );
          } catch (error) {
            draftIds = "";
            queueIds = "";
            console.warn(error);
          }
        }
      } finally {
        running = false;
        if (dirty && !stopped && !scheduled) {
          scheduled = true;
          queueMicrotask(() => {
            void flush().catch(console.warn);
          });
        }
      }
    };
    const reconcile = () => {
      if (stopped) return;
      dirty = true;
      if (running || scheduled) return;
      scheduled = true;
      queueMicrotask(() => {
        void flush().catch(console.warn);
      });
    };
    const releaseDraft = subscribePersistedComposerDrafts((id, files) => {
      if (id !== shellId) return;
      const next = JSON.stringify([...new Set(files.map((file) => file.id))].sort());
      if (draftIds !== next) {
        draftIds = next;
        reconcile();
      }
    });
    const releaseQueue = subscribePersistedRemoteQueues((key, value) => {
      if (key !== activeSessionId) return;
      const next = JSON.stringify(
        [
          ...new Set(value.messages.flatMap((row) => row.attachments.map((file) => file.id))),
        ].sort(),
      );
      if (queueIds !== next) {
        queueIds = next;
        reconcile();
      }
    });
    reconcile();
    return () => {
      stopped = true;
      releaseDraft();
      releaseQueue();
    };
  }, [
    ownership,
    online,
    queueLoaded,
    machineId,
    environmentId,
    shellId,
    projectKey,
    sharedQueueEnabled,
    activeSessionId,
  ]);
}
