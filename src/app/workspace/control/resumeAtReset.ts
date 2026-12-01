import { RESUME_PROMPT } from "../../../features/sessions/model/inFlight";
import type { Session } from "../../../features/sessions/model/session";
import { setSessions } from "../../../features/sessions/model/sessionsStore";
import { usageLimitResumeDue } from "../../../features/sessions/model/usageLimit";
import { readStartedSession } from "./appRequest";
import { goesWithoutPane, sendWithoutPane, type OwnerMessage } from "./messageWithoutPane";

/**
 * Continues a chat after its usage limit reset. A sleeping chat has no pane, so its message goes
 * straight to the Host, and only while the Host's copy still waits for this reset. The limit is
 * kept until then, so a failed resume can be tried again. Throws with the reason.
 */
export async function resumeAtReset(
  session: Session,
  resumeInPane: (sessionId: string) => void,
): Promise<void> {
  const limit = session.usageLimit;
  if (!limit) return;
  const message: OwnerMessage = {
    session,
    text: RESUME_PROMPT,
    occasion: `usage-limit:${limit.resetsAt}`,
  };
  if (!(await goesWithoutPane(message))) {
    resumeInPane(session.id);
    return;
  }
  const waits = (host: Session) =>
    !!host.usageLimit &&
    usageLimitResumeDue(
      {
        ...host,
        busy: false,
        // The app looks up a reset time that the provider did not report.
        usageLimit: { ...host.usageLimit, resetsAt: host.usageLimit.resetsAt ?? limit.resetsAt },
      },
      Date.now(),
    );
  const host = await readStartedSession(session, true);
  if (!host) throw new Error("The computer that runs this chat does not have it.");
  const waiting = waits(host.session);
  if (waiting) await sendWithoutPane({ ...message, allows: waits });
  // The Host ends the limit with the new turn, or the owner already continued or changed it.
  const next = waiting ? undefined : host.session.usageLimit;
  setSessions((sessions) =>
    sessions.map((entry) =>
      entry.id === session.id && entry.usageLimit === limit
        ? { ...entry, usageLimit: next }
        : entry,
    ),
  );
}
