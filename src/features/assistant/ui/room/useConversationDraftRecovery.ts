import { useState } from "react";
import { presentRemoteError } from "../../../connections/public/remoteFailure";
import type { AssistantDraftBackup } from "../../../../shared/model/host-contracts/assistant-draft-backups";
import {
  keepDraftBackup,
  listDraftBackups,
  readDraftBackup,
  sendDraftBackups,
} from "../../model/assistantDraftBackups";
import type { ConversationPanelProps, ConversationPanelState } from "./useConversationPanelState";

type Recovery = {
  threadId: string;
  environmentId: string;
  backups: AssistantDraftBackup[];
  next?: number;
  selected: string;
  selectedText?: string;
  loading: boolean;
  problem?: string;
};

const actionError = (cause: unknown) => presentRemoteError(cause, { explicit: true });

export type ConversationDraftRecoveryState = ReturnType<typeof useConversationDraftRecovery>;

/** Lists the drafts this computer's Host kept and puts the one the owner picks into the composer. */
export function useConversationDraftRecovery(
  input: ConversationPanelProps & ConversationPanelState,
) {
  const { threadId, environmentId, threadVisible, draftsRef, editDraft, flushDrafts } = input;
  const [recovery, setRecovery] = useState<Recovery | null>(null);
  const draftRecovery =
    recovery &&
    recovery.threadId === threadId &&
    recovery.environmentId === environmentId &&
    threadVisible(threadId)
      ? recovery
      : null;

  /** A late answer changes only the dialog that asked for it. */
  function settle(target: Recovery, change: Partial<Recovery>) {
    setRecovery((current) =>
      current?.threadId === target.threadId &&
      current.environmentId === target.environmentId &&
      current.selected === target.selected
        ? { ...current, loading: false, ...change }
        : current,
    );
  }
  async function load(target: Recovery) {
    setRecovery({ ...target, loading: true, problem: undefined });
    try {
      const page = await listDraftBackups(target, target.next);
      settle(target, {
        backups: [
          ...target.backups,
          ...page.backups.filter((row) => !target.backups.some((old) => old.hash === row.hash)),
        ],
        next: page.next,
      });
    } catch (cause) {
      settle(target, { problem: actionError(cause) });
    }
  }
  function openDraftRecovery() {
    if (!threadId || !environmentId || !threadVisible(threadId)) return;
    void load({ threadId, environmentId, backups: [], selected: "", loading: true });
  }
  function loadMoreDraftBackups() {
    if (draftRecovery && !draftRecovery.loading) void load(draftRecovery);
  }
  async function selectDraftBackup(hash: string) {
    if (!draftRecovery || draftRecovery.loading) return;
    const target = {
      ...draftRecovery,
      selected: hash,
      selectedText: undefined,
      loading: true,
      problem: undefined,
    };
    setRecovery(target);
    try {
      settle(target, { selectedText: (await readDraftBackup(target, hash)).text });
    } catch (cause) {
      settle(target, { problem: actionError(cause) });
    }
  }
  function restoreDraftBackup() {
    const target = draftRecovery;
    if (!target || target.selectedText === undefined || target.loading) return;
    try {
      // The text it replaces is kept first, so a restore can itself be undone.
      const current = draftsRef.current[target.threadId] ?? "";
      if (current !== target.selectedText) keepDraftBackup(target, current);
    } catch (cause) {
      settle(target, { problem: actionError(cause) });
      return;
    }
    editDraft(target.selectedText);
    flushDrafts();
    setRecovery(null);
    // It stays in this window's storage until the Host answers, and is sent again then.
    sendDraftBackups().catch(() => undefined);
  }

  return {
    draftRecovery,
    closeDraftRecovery: () => setRecovery(null),
    openDraftRecovery,
    loadMoreDraftBackups,
    selectDraftBackup,
    restoreDraftBackup,
  };
}
