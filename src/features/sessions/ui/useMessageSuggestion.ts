import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useMessageSuggestions } from "../../settings/public/messageSuggestions";
import type { Block, HarnessId } from "../model/session";
import { generateMessageSuggestion } from "../model/messageSuggestion";
import { suggestionExchange } from "../model/messageSuggestionText";
import type { DraftTextStore } from "./composerDraftText";

/** Match case without changing the user's spelling or the original caret offsets. */
export function matchesSuggestion(text: string, prefix: string) {
  const lower = (value: string) => value.replace(/İ/g, "i").toLowerCase();
  return prefix.length < text.length && lower(text.slice(0, prefix.length)) === lower(prefix);
}

export function useMessageSuggestion(
  sessionId: string | undefined,
  blocks: readonly Block[] | undefined,
  harness: HarnessId,
  busy: boolean,
  eligible: boolean,
  draft: DraftTextStore,
) {
  const enabled = useMessageSuggestions();
  const exchange = enabled && eligible && !busy && blocks ? suggestionExchange(blocks) : undefined;
  const key =
    sessionId && exchange ? JSON.stringify([sessionId, harness, exchange.answer.id]) : undefined;
  const [result, setResult] = useState<{ key: string; text: string }>();
  const dismissed = useRef<string | undefined>(undefined);
  const generate = useEffectEvent((signal: AbortSignal) =>
    generateMessageSuggestion(blocks ?? [], harness, signal),
  );
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Sync the visible exchange with the draft and cancel obsolete Host requests.
  useEffect(() => {
    setResult(undefined);
    if (!key || dismissed.current === key) return;
    let pending: AbortController | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let prediction: typeof result;
    function cancel() {
      clearTimeout(timer);
      pending?.abort();
      pending = undefined;
    }
    function sync() {
      if (!key || dismissed.current === key) return;
      const prefix = draft.get();
      if (prefix || document.hidden) cancel();
      if (prediction) {
        setResult(matchesSuggestion(prediction.text, prefix) ? prediction : undefined);
        return;
      }
      if (prefix || document.hidden || pending) return;
      const controller = new AbortController();
      pending = controller;
      timer = setTimeout(() => {
        void generate(controller.signal)
          .then((text) => {
            if (controller.signal.aborted || draft.get() || !text) return;
            prediction = { key, text };
            setResult(prediction);
          })
          .catch(() => undefined)
          .finally(() => {
            if (pending === controller) pending = undefined;
          });
      }, 250);
    }
    const unsubscribe = draft.subscribe(sync);
    document.addEventListener("visibilitychange", sync);
    sync();
    return () => {
      cancel();
      unsubscribe();
      document.removeEventListener("visibilitychange", sync);
    };
  }, [key, draft]);
  return {
    suggestion: result?.key === key ? result?.text : undefined,
    dismiss: () => {
      dismissed.current = key;
      setResult(undefined);
    },
  };
}
