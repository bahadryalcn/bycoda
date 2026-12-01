import { type MutableRefObject, useCallback, useRef } from "react";
import type { SessionContext } from "../../../features/connections/model/contextPreview";
import { remoteSessionActions } from "../../../features/connections/public/remoteSessionActions";
import type { Block, ModelTarget, Session } from "../../../features/sessions/model/session";
import { t } from "../../../shared/i18n";
import { errorText } from "../../../shared/lib/errors";
import { toast } from "../../../shared/ui/ToastRegion";

export interface PreparedContextInput {
  mode: "handoff" | "secondOpinion";
  sourceId: string;
  target: ModelTarget;
  turn: Block[];
  /** Read when each notice is shown. */
  text: { preparing: () => string; failed: () => string };
  /** Runs once with the context, unless the owner cancelled or the source closed. */
  open: (source: Session, context: SessionContext) => void;
}

/**
 * Asks the source's Host for the context of one reply. Shows progress with Cancel, and the reason
 * with Retry when it fails. Preparing only reads, so a cancelled request needs no cleanup.
 */
export function usePreparedContext(sessionsRef: MutableRefObject<Session[]>) {
  // The newest request of each source and mode. A cancelled or replaced one opens nothing.
  const attempts = useRef(new Map<string, object>());
  return useCallback(
    ({ mode, sourceId, target, turn, text, open }: PreparedContextInput): Promise<void> => {
      const find = () =>
        sessionsRef.current.find((session) => session.id === sourceId && !session.worktreeRemoved);
      const id = `${mode}:${sourceId}`;
      const run = async () => {
        if (!find()) return;
        const attempt = {};
        const isCurrent = () => attempts.current.get(id) === attempt;
        attempts.current.set(id, attempt);
        toast.show({
          id,
          tone: "info",
          message: text.preparing(),
          durationMs: null,
          dismissible: false,
          action: {
            label: t("Cancel"),
            onClick: () => {
              if (!isCurrent()) return;
              attempts.current.delete(id);
              toast.dismiss(id);
            },
          },
        });
        try {
          const prepare = remoteSessionActions(sourceId)?.sessionContext;
          if (!prepare) throw new Error(t("Wait for this conversation to load, then try again."));
          const context = await prepare({ mode, target, turn });
          if (!isCurrent()) return;
          attempts.current.delete(id);
          toast.dismiss(id);
          const source = find();
          if (source) open(source, context);
        } catch (error) {
          if (!isCurrent()) return;
          attempts.current.delete(id);
          toast.show({
            id,
            tone: "danger",
            message: text.failed(),
            detail: errorText(error),
            action: { label: t("Retry"), onClick: () => void run().catch(console.warn) },
          });
        }
      };
      return run();
    },
    [sessionsRef],
  );
}
