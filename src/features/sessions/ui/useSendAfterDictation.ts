import { useEffect, useRef, useState, type RefObject } from "react";
import { useStableCallback } from "../../../shared/hooks/useStableCallback";
import { useT } from "../../../shared/i18n";
import { withTimeout } from "../../../shared/lib/withTimeout";
import { dictatedTextHeld, subscribeDictationPreview } from "./composerTextareaEdit";
import { dictationBox, setDictationNotice } from "./dictatedText";

/** Longest wait for the last words before a message. */
export const SEND_WAIT_MS = 8_000;

/** How dictation ended. `problem` says what went wrong after Send was pressed. */
type Finished = { complete: boolean; problem?: string };
/** Stops this box's dictation; undefined when it is off. */
type DictationControl = { finish: () => Promise<Finished> | undefined };
type Wait = { identity: unknown };

type Input = {
  field: RefObject<HTMLTextAreaElement | null>;
  dictation: RefObject<DictationControl | null>;
  /** The chat that owns the draft. Another one never receives this send. */
  identity: () => unknown;
  /** Changes when the owner stops the pending send. */
  intent: () => unknown;
  /** Changes when the running turn ends. */
  turn: () => unknown;
  /** Sends the draft as it is now, without waiting for dictation again. */
  send: (queue: boolean) => void;
};

/**
 * Send during dictation: stops the microphone, waits a limited time for the final text and
 * then sends the draft once. If the text is not complete or anything else changed the draft,
 * nothing is sent and the message box says why.
 */
export function useSendAfterDictation(input: Input) {
  const t = useT();
  const waiting = useRef<Wait | undefined>(undefined);
  const [finishing, setFinishing] = useState<"send" | "queue" | null>(null);
  const send = useStableCallback(input.send);
  // Read after the wait, when the chat can have other values than when Send was pressed.
  const readIntent = useStableCallback(input.intent);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- A closed message box must not send after its wait.
  useEffect(
    () => () => {
      waiting.current = undefined;
    },
    [],
  );

  /** Returns true when the message waits for dictation, also for a repeated Send. */
  const waitForDictation = (queue: boolean): boolean => {
    const el = input.field.current;
    if (!el) return false;
    const identity = input.identity();
    if (waiting.current?.identity === identity) return true;
    setDictationNotice(el, "");
    const finished = input.dictation.current?.finish();
    if (!finished && !dictatedTextHeld(el)) return false;
    const wait: Wait = { identity };
    waiting.current = wait;
    setFinishing(queue ? "queue" : "send");
    const intent = readIntent();
    const turn = input.turn();
    void settle(el, finished, t).then((reason) => {
      if (waiting.current !== wait) return;
      waiting.current = undefined;
      setFinishing(null);
      if (input.identity() !== identity || field(input) !== el) return;
      const change = input.turn() === turn ? draftChanged(t) : turnEnded(t);
      const problem = reason || (readIntent() === intent ? "" : change);
      if (problem) setDictationNotice(el, problem);
      else send(queue);
    });
    return true;
  };
  return { waitForDictation, finishing };
}

const field = (input: Input) => input.field.current;
type Translate = ReturnType<typeof useT>;
const draftChanged = (t: Translate) =>
  t("The draft changed, so the message was not sent. Send it again.");
const turnEnded = (t: Translate) =>
  t("The turn ended, so the message was not sent. Send it again.");

/** Waits for the final text. Resolves to the reason not to send, or to empty text. */
async function settle(
  el: HTMLTextAreaElement,
  finished: Promise<Finished> | undefined,
  t: Translate,
): Promise<string> {
  const before = dictationBox(el).kept;
  let edited = false;
  // Typing, pasting and undo announce themselves with this event; dictated text does not.
  const onEdit = () => {
    edited = true;
  };
  el.addEventListener("beforeinput", onEdit);
  try {
    const { complete, problem } = await withTimeout(
      (async () => {
        const result = (await finished) ?? { complete: true };
        await heldTextWritten(el);
        return result;
      })(),
      SEND_WAIT_MS,
      "Finishing dictation",
    );
    if (problem)
      return t("{p0} The message was not sent. Your draft is kept.", { p0: problem.trim() });
    if (!complete)
      return t("Dictation was cancelled, so the message was not sent. Your draft is kept.");
    if (dictationBox(el).kept.some((item) => !before.includes(item)))
      return t(
        "Some dictated text is not in the draft, so the message was not sent. Insert or dismiss it, then send again.",
      );
    return edited ? draftChanged(t) : "";
  } catch {
    return t("Dictation took too long to finish, so the message was not sent. Your draft is kept.");
  } finally {
    el.removeEventListener("beforeinput", onEdit);
  }
}

/** Resolves once no dictated text waits for IME input. */
function heldTextWritten(el: HTMLTextAreaElement): Promise<void> {
  if (!dictatedTextHeld(el)) return Promise.resolve();
  return new Promise((resolve) => {
    const unsubscribe = subscribeDictationPreview(() => {
      if (dictatedTextHeld(el)) return;
      unsubscribe();
      resolve();
    });
  });
}
