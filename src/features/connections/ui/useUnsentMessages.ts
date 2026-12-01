import { useEffect, useRef, useSyncExternalStore } from "react";
import { useStableCallback } from "../../../shared/hooks/useStableCallback";
import { isAppRequestId } from "../../../shared/lib/id/appRequestId";
import type { OptimisticTurn } from "../model/remoteSessionTypes";
import {
  cancelUnsentTurn,
  changeUnsentMessages,
  moveUnsentMessages,
  subscribeUnsentMessages,
  syncUnsentMessages,
  unsentMessages,
  unsentRow,
} from "../model/unsentMessageStore";
import {
  dropUnsent,
  isPlainMessage,
  keepUnsent,
  type UnsentMessage,
} from "../model/unsentMessages";
import { flushComposerDrafts } from "../../sessions/public/composerDraftStore";
import { returnToComposer } from "../../sessions/public/draftCache";

const notSaved = (error: unknown) =>
  console.warn("Unsent messages are kept in this window but not saved yet", error);

/** The messages of one chat that were not sent. The store keeps them, not the pane. */
export function useUnsentMessages(input: {
  environmentId: string;
  /** The chat's id, or the tab's while the chat does not exist. */
  chat: string;
  online: boolean;
  /** Sends a message as a new one. Returns whether it was taken. */
  send: (message: UnsentMessage) => boolean;
  /** The list could not be checked, so nothing was sent. */
  reportError: (reason: unknown) => void;
}) {
  const { environmentId, chat, online } = input;
  const row = unsentRow(environmentId, chat);
  const list = useSyncExternalStore(subscribeUnsentMessages, () => unsentMessages(row));
  const send = useStableCallback(input.send);
  const reportError = useStableCallback(input.reportError);
  const retrying = useRef(false);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- loads the chat's list from the Host, and saves what could not be saved while it was away
  useEffect(() => {
    void syncUnsentMessages(row).catch(notSaved);
  }, [row, online]);

  const change = (target: string, next: Parameters<typeof changeUnsentMessages>[1]) =>
    changeUnsentMessages(unsentRow(environmentId, target), next).catch(notSaved);

  return {
    list,
    /**
     * Keeps a message that certainly was not sent, also after its pane closed. Not the request of
     * a Room or an agent: its sender gets the failure, and "Try again" could send it twice.
     */
    keep: async (target: string, turn: OptimisticTurn, reason: string) => {
      if (!isAppRequestId(turn.commandId))
        await change(target, (messages) => keepUnsent(messages, turn, reason));
    },
    move: (from: string, to: string) =>
      void moveUnsentMessages(unsentRow(environmentId, from), unsentRow(environmentId, to)).catch(
        notSaved,
      ),
    /**
     * Moves a kept message into an open, empty composer. The draft is saved before the message
     * leaves the list, so a crash in between never loses it.
     */
    toComposer: async (composer: string, target: string, turn: OptimisticTurn) => {
      if (!isPlainMessage(turn) || !returnToComposer(composer, turn.text)) return false;
      await flushComposerDrafts().catch(notSaved);
      await change(target, (messages) => dropUnsent(messages, turn.commandId));
      return true;
    },
    /** Reads the list first: another window may have sent or deleted the message. */
    retry: async (commandId: string) => {
      if (retrying.current) return;
      retrying.current = true;
      try {
        await syncUnsentMessages(row);
        const message = unsentMessages(row).find((item) => item.turn.commandId === commandId);
        if (message && send(message))
          await change(chat, (messages) => dropUnsent(messages, commandId));
      } catch (error) {
        reportError(error);
      } finally {
        retrying.current = false;
      }
    },
    remove: (commandId: string) => {
      void change(chat, (messages) => dropUnsent(messages, commandId));
      cancelUnsentTurn(commandId);
    },
  };
}
