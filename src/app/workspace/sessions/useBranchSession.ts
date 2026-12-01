import { type MutableRefObject, useCallback, useRef } from "react";
import type { BranchAttempt } from "../../../features/connections/model/branchRequest";
import { replyOf } from "../../../features/connections/model/contextPreview";
import { remoteSessionActions } from "../../../features/connections/public/remoteSessionActions";
import type { Block, Session } from "../../../features/sessions/model/session";
import { t } from "../../../shared/i18n";
import { errorText } from "../../../shared/lib/errors";
import { toast } from "../../../shared/ui/ToastRegion";
import { branchedSessionView, windowSessionFor } from "./branchSession";
import type { OpenSessionBeside } from "./useSecondOpinion";

export interface BranchSessionDeps {
  sessionsRef: MutableRefObject<Session[]>;
  openSessionBeside: OpenSessionBeside;
  /** Shows a session that is already open or stored, without changing it. */
  openSession: (sessionId: string) => void;
}

/**
 * Branch from here: the Host that owns the chat makes a new one from its full history up to one
 * reply, and it opens beside the source. The source never changes. One branch of a chat is made at
 * a time, so a second click cannot make another.
 */
export function useBranchSession({
  sessionsRef,
  openSessionBeside,
  openSession,
}: BranchSessionDeps) {
  const running = useRef(new Set<string>());
  // Requests that may have run, by reply. A new click on that reply continues them.
  const attempts = useRef(new Map<string, BranchAttempt>());
  const onBranchFromReply = useCallback(
    (sourceId: string, turn: Block[]): Promise<void> => {
      const id = `branch:${sourceId}`;
      const find = () => sessionsRef.current.find((session) => session.id === sourceId);
      // Kept from the click: the new chat also opens when its source is closed meanwhile.
      const clicked = find();
      const reply = JSON.stringify([sourceId, replyOf(turn)?.id]);
      const run = async () => {
        const source = find() ?? clicked;
        if (!source || running.current.has(sourceId)) return;
        running.current.add(sourceId);
        toast.show({
          id,
          tone: "info",
          message: t("Creating a new chat…"),
          durationMs: null,
          dismissible: false,
        });
        try {
          // A refused request gets a new id. One that may have run keeps its id.
          let attempt = attempts.current.get(reply);
          if (!attempt?.uncertain()) {
            const branch = remoteSessionActions(sourceId)?.branch;
            if (!branch) throw new Error(t("Wait for this conversation to load, then try again."));
            attempt = branch(turn);
            attempts.current.set(reply, attempt);
          }
          const chat = await attempt.run();
          attempts.current.delete(reply);
          toast.dismiss(id);
          const known = windowSessionFor(sessionsRef.current, chat.sessionId);
          if (sessionsRef.current.some((session) => session.id === known)) openSession(known);
          else openSessionBeside(sourceId, branchedSessionView(source, chat), source.cwd, true);
        } catch (error) {
          toast.show({
            id,
            tone: "danger",
            message: t("The new chat could not be created."),
            detail: errorText(error),
            action: { label: t("Retry"), onClick: () => void run().catch(console.warn) },
          });
        } finally {
          running.current.delete(sourceId);
        }
      };
      return run();
    },
    [openSession, openSessionBeside, sessionsRef],
  );
  const onOpenBranchSource = useCallback(
    (sourceId: string) => openSession(windowSessionFor(sessionsRef.current, sourceId)),
    [openSession, sessionsRef],
  );
  return { onBranchFromReply, onOpenBranchSource };
}
