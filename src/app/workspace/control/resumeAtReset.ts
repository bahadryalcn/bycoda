import { RESUME_PROMPT } from "../../../features/sessions/model/inFlight";
import type { Session } from "../../../features/sessions/model/session";
import { sessionsRef, setSessions } from "../../../features/sessions/model/sessionsStore";
import { usageLimitResumeDue } from "../../../features/sessions/model/usageLimit";
import { t } from "../../../shared/i18n";
import { waitForPane } from "../sessions/submit/paneReady";
import { readStartedSession } from "./appRequest";
import { goesWithoutPane, sendWithoutPane, type OwnerMessage } from "./messageWithoutPane";

/** Sends the resume through the open pane and clears the limit only if the pane accepts it. */
export type ResumeInPane = (sessionId: string, onRefused?: (reason: string) => void) => boolean;

/**
 * Continues a chat after its usage limit reset, and only while the Host's copy still waits for this
 * reset. An open chat's pane sends the message; a sleeping chat has no pane, so it goes straight to
 * the Host. The limit is kept until the message is accepted, so a failed resume can be tried again.
 * Throws with the reason.
 */
export async function resumeAtReset(session: Session, resumeInPane: ResumeInPane): Promise<void> {
  const limit = session.usageLimit;
  if (!limit) return;
  const message: OwnerMessage = {
    session,
    text: RESUME_PROMPT,
    occasion: `usage-limit:${limit.resetsAt}`,
  };
  const direct = await goesWithoutPane(message);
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
  if (!direct) await waitForPane(session.id);
  const host = await readStartedSession(session, true);
  if (!host) throw new Error("The computer that runs this chat does not have it.");
  const waiting = waits(host.session);
  if (waiting && !direct) {
    const latest = sessionsRef.current.find((entry) => entry.id === session.id);
    // The owner continued or changed it while this waited.
    if (!latest || latest.busy || latest.usageLimit !== limit) return;
    let reason = "";
    const accepted = resumeInPane(session.id, (why) => {
      reason = why;
    });
    if (!accepted) throw new Error(reason || t("The chat did not take the message."));
    return;
  }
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
