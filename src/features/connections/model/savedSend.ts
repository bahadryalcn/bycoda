import { t } from "../../../shared/i18n/core";
import { errorText } from "../../../shared/lib/errors";
import type { OptimisticTurn } from "./remoteSessionTypes";
import { beginSendAttempt } from "./sendAttempts";
import {
  explainUnsentMessage,
  handOverUnsentMessage,
  keepUnsentMessage,
  removeUnsentMessage,
  returnUnsentMessage,
  savedUnsentState,
} from "./unsentMessageStore";
import { isPlainMessage } from "./unsentMessages";

/**
 * A message that is saved as unsent while it waits for its first save in the outbox. Both copies
 * have the same id. After a restart the saved one is an ordinary unsent message: nothing sends it
 * until the owner does.
 */
export type SavedSend = {
  /** Undefined once the message is saved. Otherwise why it is not, and nothing may start. */
  saved: Promise<string | undefined>;
  /**
   * The waits are over, and preparing or uploading starts. False if the message was cancelled.
   * From here on `cancel` does nothing: the attempt itself sees a Stop and then calls `keep`, so
   * Try again never runs beside its upload.
   */
  start: () => boolean;
  /**
   * Call directly before the outbox saves the message, and stop unless this is true: another
   * window may have deleted it. Rejects when that cannot be read.
   */
  admit: () => Promise<boolean>;
  /** The outbox has the message. Call before its request is dispatched; never if this rejects. */
  handOver: () => Promise<void>;
  /** Nothing went out, and the message stays listed as unsent. */
  keep: (reason: string) => Promise<void>;
  /** Nothing went out. Puts the message into its composer if that can hold all of it. */
  giveBack: (reason: string) => Promise<boolean>;
  /** Stop or Take back, also during a wait that does not end. Undefined after `start`. */
  cancel: (reason: string, toComposer: boolean) => Promise<boolean> | undefined;
};

/** The reason saved first, so it is also what a crash leaves. Also used when none is given. */
const unfinished = () => t("The send did not finish, so this message was not sent.");

const notSaved = (error: unknown) =>
  console.warn("An unsent message is kept but its latest change is not saved yet", error);

/**
 * Takes a message over and saves it. Call it before anything waits. Undefined when this window is
 * already sending this message.
 */
export function beginSavedSend(input: {
  environmentId: string;
  /** The chat's id, or its tab's until the chat exists. */
  chat: string;
  turn: OptimisticTurn;
  /** Try again: `prepareUnsentRetry` returned this id, so it is saved already. */
  retry?: boolean;
  /**
   * The chat's composer. It only gets plain text: a saved draft has no card, mode or callback, and
   * files reach it only later. `turn.onSendRejected` is never called: some senders keep the text
   * only in memory or offer their own Retry, and then there would be two ways to send it.
   */
  composer: { put: (text: string) => boolean; saveDraft: () => Promise<void> };
}): SavedSend | undefined {
  const { environmentId, chat, turn, composer } = input;
  const { commandId } = turn;
  const attempt = beginSendAttempt(environmentId, commandId);
  if (!attempt) return undefined;
  let phase: "waiting" | "started" | "over" = "waiting";
  const over = () => {
    phase = "over";
    attempt.end();
  };

  const save = async (): Promise<string | undefined> => {
    const owned = await attempt.owned;
    if (input.retry) {
      if (!owned) return t("This message is already being sent. Wait until that is finished.");
      return (await savedUnsentState(environmentId, commandId)) === "unused"
        ? undefined
        : t("This message was already sent, deleted or put back into the message box.");
    }
    if (owned) {
      await keepUnsentMessage(environmentId, chat, turn, unfinished());
      return undefined;
    }
    throw new Error(t("This message is already being sent. Wait until that is finished."));
  };
  const saved = save()
    .catch(async (error: unknown) => {
      const reason = t("The message could not be saved, so it was not sent. {p0}", {
        p0: errorText(error),
      });
      if (input.retry) return reason;
      // The row may still have been written, so a returned message is also removed there.
      if (isPlainMessage(turn) && composer.put(turn.text))
        void removeUnsentMessage(environmentId, commandId).catch(notSaved);
      // It is listed with the save error, and the store keeps trying to save it.
      else void keepUnsentMessage(environmentId, chat, turn, reason).catch(notSaved);
      return reason;
    })
    .then((reason) => {
      if (reason !== undefined) over();
      return reason;
    });

  // A Stop, a closed pane and Take back can overlap. Only the first one decides.
  let finishing: Promise<boolean> | undefined;
  const finish = (reason: string, toComposer: boolean): Promise<boolean> => {
    finishing ??= (async () => {
      if ((await saved) !== undefined || phase === "over") return false;
      let returned = false;
      if (toComposer && isPlainMessage(turn))
        returned = await returnUnsentMessage(
          environmentId,
          commandId,
          () => composer.put(turn.text),
          composer.saveDraft,
        ).catch((error: unknown) => {
          notSaved(error);
          return false;
        });
      // Until the reason is saved, the message counts as being sent, so there is no Try again.
      if (!returned)
        await explainUnsentMessage(environmentId, commandId, reason || unfinished()).catch(
          notSaved,
        );
      over();
      return returned;
    })();
    return finishing;
  };

  return {
    saved,
    start: () => {
      if (phase === "over" || finishing) return false;
      phase = "started";
      return true;
    },
    admit: async () => {
      if ((await saved) !== undefined || phase !== "started" || finishing) return false;
      const state = await savedUnsentState(environmentId, commandId);
      return state === "unused" && !finishing;
    },
    handOver: async () => {
      try {
        await handOverUnsentMessage(environmentId, commandId);
      } finally {
        // The outbox has it, so Try again finds it there, also while its row is still listed.
        over();
      }
    },
    keep: async (reason) => void (await finish(reason, false)),
    giveBack: (reason) => finish(reason, true),
    cancel: (reason, toComposer) =>
      phase !== "waiting" || finishing ? undefined : finish(reason, toComposer),
  };
}
