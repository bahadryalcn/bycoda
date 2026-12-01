import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useStableCallback } from "../../../shared/hooks/useStableCallback";
import { t } from "../../../shared/i18n";
import { isAppRequestId } from "../../../shared/lib/id/appRequestId";
import { useSendAttempts } from "../hooks/useSendAttempts";
import type { OptimisticTurn } from "../model/remoteSessionTypes";
import { beginSendAttempt } from "../model/sendAttempts";
import {
  cancelUnsentTurn,
  checkUnsentMessage,
  explainUnsentMessage,
  keepUnsentMessage,
  moveUnsentMessages,
  prepareUnsentRetry,
  removeUnsentMessage,
  returnUnsentMessage,
  saveRefusedMessage,
  subscribeUnsentMessages,
  syncUnsentMessages,
  unsentMessages,
  type UnsentFate,
} from "../model/unsentMessageStore";
import { isPlainMessage, type UnsentMessage } from "../model/unsentMessages";
import { flushComposerDraft } from "../../sessions/public/composerDraftStore";
import { returnToComposer } from "../../sessions/public/draftCache";

const notSaved = (error: unknown) =>
  console.warn("Unsent messages are kept in this window but not all saved yet", error);

const beingSent = () =>
  new Error(t("This message is already being sent. Wait until that is finished."));

/** Runs a step only while no window is sending the message. */
async function whileFree(
  environmentId: string,
  commandId: string,
  step: () => Promise<void>,
): Promise<void> {
  const attempt = beginSendAttempt(environmentId, commandId);
  try {
    if (!attempt || !(await attempt.owned)) throw beingSent();
    await step();
  } finally {
    attempt?.end();
  }
}

/** The messages of one chat that were not sent. The store keeps them, not the pane. */
export function useUnsentMessages(input: {
  environmentId: string;
  /** The chat's id, or the tab's while the chat does not exist. */
  chat: string;
  /** The tab. Its messages are shown too: a move to the chat may not be finished. */
  tab: string;
  online: boolean;
  /** Whether the message's id was already used. Rejects when that is not known. */
  check: (turn: OptimisticTurn) => Promise<UnsentFate>;
  /** Sends a message under its saved id. Its row stays until the outbox has it. */
  send: (message: UnsentMessage) => boolean;
  /** Nothing was sent, or a message could not be deleted. */
  reportError: (reason: unknown) => void;
}) {
  const { environmentId, chat, tab, online } = input;
  const own = useSyncExternalStore(subscribeUnsentMessages, () =>
    unsentMessages(environmentId, chat),
  );
  const inTab = useSyncExternalStore(subscribeUnsentMessages, () =>
    unsentMessages(environmentId, tab),
  );
  const list =
    tab === chat || !inTab.length
      ? own
      : [
          ...inTab.filter(
            (left) => !own.some((item) => item.turn.commandId === left.turn.commandId),
          ),
          ...own,
        ];
  const sending = useSendAttempts(
    environmentId,
    list.map((item) => item.turn.commandId),
  );
  const check = useStableCallback(input.check);
  // A failed check counts as done: Try again repeats it, and sends nothing until it succeeds.
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set());
  // One that is being sent is checked once that ended and it is still here.
  const unchecked = list
    .filter(
      ({ turn, returning }) =>
        !returning && !checked.has(turn.commandId) && !sending.includes(turn.commandId),
    )
    .map((item) => item.turn.commandId);
  const uncheckedKey = JSON.stringify(unchecked);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- asks the outbox and the Host whether the listed messages were already sent
  useEffect(() => {
    if (!online) return;
    let current = true;
    for (const id of JSON.parse(uncheckedKey) as string[])
      void checkUnsentMessage(environmentId, id, check)
        .catch(notSaved)
        .then(() => {
          if (current) setChecked((before) => new Set([...before, id]));
        });
    return () => {
      current = false;
    };
  }, [environmentId, uncheckedKey, online, check]);
  const send = useStableCallback(input.send);
  const reportError = useStableCallback(input.reportError);
  const retrying = useRef(false);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- loads the unsent messages from the Host once, and saves what could not be saved while it was away
  useEffect(() => {
    void syncUnsentMessages().catch(notSaved);
  }, [chat, online]);

  return {
    list,
    /** Messages that a window is sending now. */
    sending,
    checking: new Set(unchecked),
    /**
     * Keeps a message that certainly was not sent, also after its pane closed. Not the request of
     * a Room or an agent: its sender gets the failure, and "Try again" could send it twice.
     */
    keep: async (target: string, turn: OptimisticTurn, reason: string) => {
      if (!isAppRequestId(turn.commandId))
        await keepUnsentMessage(environmentId, target, turn, reason).catch(notSaved);
    },
    /** Rejects until the messages are saved in their new place. */
    move: (from: string, to: string) => moveUnsentMessages(environmentId, from, to),
    /** Saves a refused message before its request is settled. Rejects when that fails. */
    saveRefused: (target: string, turn: OptimisticTurn, reason: string) =>
      saveRefusedMessage(environmentId, target, turn, reason),
    /** Says why an attempt failed. A row that was taken does not come back. */
    explain: (turn: OptimisticTurn, reason: string) =>
      void explainUnsentMessage(environmentId, turn.commandId, reason).catch(notSaved),
    /** Hands a saved message to the composer or the queue. `saved` confirms that it arrived. */
    handBack: async (
      turn: OptimisticTurn,
      give: () => boolean,
      saved: () => Promise<void>,
    ): Promise<boolean> => {
      const take = () => {
        try {
          return give();
        } catch (error) {
          notSaved(error);
          return false;
        }
      };
      try {
        return await returnUnsentMessage(environmentId, turn.commandId, take, saved);
      } catch (error) {
        notSaved(error);
        return false;
      }
    },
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
    /** Saves the id first. The row leaves the list only when the outbox has the message. */
    retry: async (commandId: string) => {
      if (retrying.current) return;
      retrying.current = true;
      try {
        const ready: UnsentMessage[] = [];
        await whileFree(environmentId, commandId, async () => {
          const message = await prepareUnsentRetry(environmentId, commandId, check);
          if (message) ready.push(message);
        });
        // The pane takes the lock itself. Its last check sees what another window did meanwhile.
        for (const message of ready) send(message);
      } catch (error) {
        reportError(error);
      } finally {
        retrying.current = false;
      }
    },
    /** Puts a `!command` into an open, empty composer, where only the owner can run it. */
    putBack: async (composer: string, commandId: string) => {
      try {
        await whileFree(environmentId, commandId, async () => {
          const fate = await checkUnsentMessage(environmentId, commandId, check);
          if (fate === "pending") throw beingSent();
          if (fate !== "unused") return;
          const item = [chat, tab]
            .flatMap((place) => unsentMessages(environmentId, place))
            .find(({ turn }) => turn.commandId === commandId);
          if (!item) return;
          const taken = await returnUnsentMessage(
            environmentId,
            commandId,
            () => returnToComposer(composer, item.turn.text),
            () => flushComposerDraft(composer),
          );
          if (!taken) throw new Error(t("Clear the message box first."));
        });
      } catch (error) {
        reportError(error);
      }
    },
    remove: async (commandId: string) => {
      if (list.some((item) => item.returning && item.turn.commandId === commandId)) return;
      try {
        await whileFree(environmentId, commandId, async () => {
          cancelUnsentTurn(commandId);
          await removeUnsentMessage(environmentId, commandId);
        });
      } catch (error) {
        reportError(error);
      }
    },
  };
}
