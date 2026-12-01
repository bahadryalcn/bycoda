import { useEffect, type RefObject } from "react";
import { useStableCallback } from "../../../shared/hooks/useStableCallback";
import { activeDictations } from "../../voice/public/dictationActivity";
import { offerComposerIntake } from "../model/composerIntake";
import { dictatedTextHeld } from "./composerTextareaEdit";

/**
 * Lets the pane put the text of a refused message back into its empty composer. A composer that
 * holds or still expects anything else refuses, and the message stays in the unsent list.
 */
export function useComposerIntake(input: {
  /** The pane's tab id. Missing for a nested composer, which sends to another chat. */
  sessionId: string | undefined;
  field: RefObject<HTMLTextAreaElement | null>;
  /** Something other than typed text would go out with the text or still change it. */
  occupied: () => boolean;
  /** Must not move the focus: nobody asked for this text just now. */
  restore: (text: string) => void;
}) {
  const { sessionId, field } = input;
  const take = useStableCallback((text: string) => {
    if (
      !field.current ||
      field.current.value ||
      input.occupied() ||
      // Words that are still being recognized would land in the returned text.
      activeDictations().some((run) => run.sessionId === sessionId) ||
      // So would the last words of a finished dictation, which wait a moment after IME input.
      dictatedTextHeld(field.current)
    )
      return false;
    input.restore(text);
    return true;
  });
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- lets the pane return a refused message while this composer is open
  useEffect(
    () => (sessionId ? offerComposerIntake(sessionId, take) : undefined),
    [sessionId, take],
  );
}
