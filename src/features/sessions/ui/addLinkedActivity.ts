import type { LinkedWorkItemActivity } from "../../inbox/public/linkedWorkItemActivity";
import { t } from "../../../shared/i18n";
import { toast } from "../../../shared/ui/ToastRegion";
import { getSessions, setSessions } from "../model/sessionsStore";

/**
 * Attaches a linked item's new activity to the conversation and suggests what to write. Other
 * people's comments go in as an inbox card, never as text the owner typed. A different card that
 * is already attached stays, and the owner hears why. Returns whether the activity is attached.
 */
export function addLinkedActivity(
  sessionId: string,
  { instruction, card }: LinkedWorkItemActivity,
  addText: (text: string) => boolean,
): boolean {
  const session = getSessions().find((candidate) => candidate.id === sessionId);
  if (!session) return false;
  const attached = session.inboxCard;
  if (attached) {
    if (attached.url === card.url && attached.prompt === card.prompt) return true;
    toast.show({
      tone: "warning",
      message: t("Another inbox item is already attached. Send or remove it first."),
    });
    return false;
  }
  if (!addText(instruction)) return false;
  setSessions((sessions) =>
    sessions.map((candidate) =>
      candidate.id === sessionId ? { ...candidate, inboxCard: { ...card } } : candidate,
    ),
  );
  return true;
}
