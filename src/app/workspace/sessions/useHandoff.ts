import { type MutableRefObject, useCallback, useRef } from "react";
import { remoteSessionActions } from "../../../features/connections/public/remoteSessionActions";
import type { Block, ModelTarget, Session } from "../../../features/sessions/model/session";
import { t } from "../../../shared/i18n";
import { errorText } from "../../../shared/lib/errors";
import { toast } from "../../../shared/ui/ToastRegion";
import { handoffSession } from "./handoffSession";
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
  // The newest handoff of each source. A cancelled or replaced one opens nothing.
  const attempts = useRef(new Map<string, object>());
  const onHandoff = useCallback(
    (sourceId: string, target: ModelTarget, turn: Block[]): Promise<void> => {
      const find = () =>
        sessionsRef.current.find((session) => session.id === sourceId && !session.worktreeRemoved);
      const id = `handoff:${sourceId}`;
      const run = async () => {
        if (!find()) return;
        const attempt = {};
        const isCurrent = () => attempts.current.get(sourceId) === attempt;
        attempts.current.set(sourceId, attempt);
        toast.show({
          id,
          tone: "info",
          message: t("Preparing the handoff…"),
          durationMs: null,
          dismissible: false,
          action: {
            label: t("Cancel"),
            onClick: () => {
              if (!isCurrent()) return;
              attempts.current.delete(sourceId);
              toast.dismiss(id);
            },
          },
        });
        try {
          const prepare = remoteSessionActions(sourceId)?.sessionContext;
          if (!prepare) throw new Error(t("Wait for this conversation to load, then try again."));
          const context = await prepare({ mode: "handoff", target, turn });
          if (!isCurrent()) return;
          attempts.current.delete(sourceId);
          toast.dismiss(id);
          const source = find();
          if (!source) return;
          openSessionBeside(sourceId, handoffSession(source, target, context), source.cwd, true);
        } catch (error) {
          if (!isCurrent()) return;
          attempts.current.delete(sourceId);
          toast.show({
            id,
            tone: "danger",
            message: t("The handoff could not be prepared."),
            detail: errorText(error),
            action: { label: t("Retry"), onClick: () => void run().catch(console.warn) },
          });
        }
      };
      return run();
    },
    [openSessionBeside, sessionsRef],
  );
  return { onHandoff };
}
