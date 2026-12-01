import { type MutableRefObject, useCallback } from "react";
import type { Block, ModelTarget, Session } from "../../../features/sessions/model/session";
import { t } from "../../../shared/i18n";
import { handoffSession } from "./handoffSession";
import { usePreparedContext } from "./usePreparedContext";
import type { OpenSessionBeside } from "./useSecondOpinion";

export interface HandoffDeps {
  sessionsRef: MutableRefObject<Session[]>;
  openSessionBeside: OpenSessionBeside;
}

/**
 * Hands a conversation to another provider. Its Host prepares the summary, then a new conversation
 * opens beside it with the summary attached. Nothing is sent until the owner sends it.
 */
export function useHandoff({ sessionsRef, openSessionBeside }: HandoffDeps) {
  const prepareContext = usePreparedContext(sessionsRef);
  const onHandoff = useCallback(
    (sourceId: string, target: ModelTarget, turn: Block[]): Promise<void> =>
      prepareContext({
        mode: "handoff",
        sourceId,
        target,
        turn,
        text: {
          preparing: () => t("Preparing the handoff…"),
          failed: () => t("The handoff could not be prepared."),
        },
        open: (source, context) =>
          openSessionBeside(sourceId, handoffSession(source, target, context), source.cwd, true),
      }),
    [openSessionBeside, prepareContext],
  );
  return { onHandoff };
}
