import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useMessageSuggestions } from "../../settings/public/messageSuggestions";
import type { Block, HarnessId } from "../model/session";
import { generateMessageSuggestion } from "../model/messageSuggestion";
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
  const [suggestion, setSuggestion] = useState<string>();
  const running = useRef<string | undefined>(undefined);
  const generate = useEffectEvent((signal: AbortSignal) =>
    generateMessageSuggestion(blocks ?? [], harness, signal),
  );
  const answerId = enabled && !busy && blocks ? blocks[blocks.length - 1]?.id : undefined;
  const allowed = enabled && eligible && !busy && !!sessionId && !!answerId;
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Track the completed turn and cancel its isolated Host request on input or session changes.
  useEffect(() => {
    setSuggestion(undefined);
    if (busy) {
      running.current = enabled ? sessionId : undefined;
      return;
    }
    if (running.current !== sessionId || !sessionId) return;
    running.current = undefined;
    if (!allowed || draft.get() || document.hidden) return;
    const controller = new AbortController();
    let prediction: string | undefined;
    const timer = setTimeout(() => {
      if (controller.signal.aborted) return;
      void generate(controller.signal)
        .then((text) => {
          if (controller.signal.aborted || draft.get()) return;
          prediction = text;
          setSuggestion(text);
        })
        .catch(() => undefined);
    }, 250);
    const unsubscribe = draft.subscribe(() => {
      const text = draft.get();
      if (prediction && text && matchesSuggestion(prediction, text)) return;
      unsubscribe();
      clearTimeout(timer);
      controller.abort();
      setSuggestion(undefined);
    });
    return () => {
      clearTimeout(timer);
      controller.abort();
      unsubscribe();
    };
  }, [sessionId, answerId, allowed, busy, enabled, harness, draft]);
  return { suggestion: allowed ? suggestion : undefined, dismiss: () => setSuggestion(undefined) };
}
