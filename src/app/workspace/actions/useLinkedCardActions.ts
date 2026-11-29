import { useCallback, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import { type LinkedWorkItemUpdateCard } from "../../../features/inbox/model/linkedWorkItemActivity";
import type { Session } from "../../../features/sessions/model/session";

export type SetLinkedWorkItemUpdateCard = (
  sessionId: string,
  update: (card: LinkedWorkItemUpdateCard | undefined) => LinkedWorkItemUpdateCard | undefined,
) => void;

export interface LinkedCardActionsDeps {
  sessionsRef: MutableRefObject<Session[]>;
  setSessions: Dispatch<SetStateAction<Session[]>>;
}

/** Linked work-item card updates on sessions; the single writer for `linkedWorkItemUpdateCard`. */
export function useLinkedCardActions(deps: LinkedCardActionsDeps): {
  setLinkedWorkItemUpdateCard: SetLinkedWorkItemUpdateCard;
  onLinkedWorkItemUpdateCardDismiss: (sessionId: string) => void;
} {
  const { sessionsRef, setSessions } = deps;

  const setLinkedWorkItemUpdateCard = useCallback(
    (
      sessionId: string,
      update: (card: LinkedWorkItemUpdateCard | undefined) => LinkedWorkItemUpdateCard | undefined,
    ) => {
      const previous = sessionsRef.current;
      const next = previous.map((session) => {
        if (session.id !== sessionId) return session;
        const card = update(session.linkedWorkItemUpdateCard);
        return card === session.linkedWorkItemUpdateCard
          ? session
          : { ...session, linkedWorkItemUpdateCard: card };
      });
      if (!next.some((session, index) => session !== previous[index])) return;
      sessionsRef.current = next;
      setSessions(next);
    },
    [sessionsRef, setSessions],
  );

  const onLinkedWorkItemUpdateCardDismiss = useCallback(
    (sessionId: string) => {
      setLinkedWorkItemUpdateCard(sessionId, () => undefined);
    },
    [setLinkedWorkItemUpdateCard],
  );

  return { setLinkedWorkItemUpdateCard, onLinkedWorkItemUpdateCardDismiss };
}
