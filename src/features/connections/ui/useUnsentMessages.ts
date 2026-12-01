import { useEffect, useRef, useSyncExternalStore } from "react";
import { useStableCallback } from "../../../shared/hooks/useStableCallback";
import { isAppRequestId } from "../../../shared/lib/id/appRequestId";
import type { OptimisticTurn } from "../model/remoteSessionTypes";
import {
  cancelUnsentTurn,
  keepUnsentMessage,
  moveUnsentMessages,
  refreshUnsentMessages,
  removeUnsentMessage,
  returnUnsentMessage,
  subscribeUnsentMessages,
  syncUnsentMessages,
  unsentMessages,
} from "../model/unsentMessageStore";
import { isPlainMessage, type UnsentMessage } from "../model/unsentMessages";
import { flushComposerDraft } from "../../sessions/public/composerDraftStore";
import { returnToComposer } from "../../sessions/public/draftCache";

const notSaved = (error: unknown) =>
  console.warn("Unsent messages are kept in this window but not all saved yet", error);

/** The messages of one chat that were not sent. The store keeps them, not the pane. */
export function useUnsentMessages(input: {
  environmentId: string;
  /** The chat's id, or the tab's while the chat does not exist. */
  chat: string;
  online: boolean;
  /** Sends a message as a new one. Returns whether it was taken. */
  send: (message: UnsentMessage) => boolean;
  /** Nothing was sent, or a message could not be deleted. */
  reportError: (reason: unknown) => void;
}) {
  const { environmentId, chat, online } = input;
  const list = useSyncExternalStore(subscribeUnsentMessages, () =>
    unsentMessages(environmentId, chat),
  );
  const send = useStableCallback(input.send);
  const reportError = useStableCallback(input.reportError);
  const retrying = useRef(false);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- loads the unsent messages from the Host once, and saves what could not be saved while it was away
  useEffect(() => {
    void syncUnsentMessages().catch(notSaved);
  }, [chat, online]);

  return {
    list,
    /**
     * Keeps a message that certainly was not sent, also after its pane closed. Not the request of
     * a Room or an agent: its sender gets the failure, and "Try again" could send it twice.
     */
    keep: async (target: string, turn: OptimisticTurn, reason: string) => {
      if (!isAppRequestId(turn.commandId))
        await keepUnsentMessage(environmentId, target, turn, reason).catch(notSaved);
    },
    move: (from: string, to: string) =>
      void moveUnsentMessages(environmentId, from, to).catch(notSaved),
    /** Moves a kept message into an open, empty composer. See `returnUnsentMessage`. */
    toComposer: async (composer: string, _target: string, turn: OptimisticTurn) => {
      if (!isPlainMessage(turn)) return false;
      try {
        return await returnUnsentMessage(
          environmentId,
          turn.commandId,
          () => returnToComposer(composer, turn.text),
          () => flushComposerDraft(composer),
        );
      } catch (error) {
        // The message stays in the list.
        notSaved(error);
        return false;
      }
    },
    /** Reads the list first: another window may have sent, returned or deleted the message. */
    retry: async (commandId: string) => {
      if (retrying.current) return;
      retrying.current = true;
      try {
        await refreshUnsentMessages();
        const message = unsentMessages(environmentId, chat).find(
          (item) => item.turn.commandId === commandId,
        );
        if (message && !message.returning && send(message))
          await removeUnsentMessage(environmentId, commandId).catch(notSaved);
      } catch (error) {
        reportError(error);
      } finally {
        retrying.current = false;
      }
    },
    remove: (commandId: string) => {
      if (list.some((item) => item.returning && item.turn.commandId === commandId)) return;
      cancelUnsentTurn(commandId);
      void removeUnsentMessage(environmentId, commandId).catch(reportError);
    },
  };
}
