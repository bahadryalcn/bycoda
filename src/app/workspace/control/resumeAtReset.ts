import { remoteSessionActions } from "../../../features/connections/model/remoteSessionActions";
import { beginResume } from "../../../features/connections/model/resumeAttempts";
import { RESUME_PROMPT } from "../../../features/sessions/model/inFlight";
import type { Session } from "../../../features/sessions/model/session";
import { sessionsRef, setSessions } from "../../../features/sessions/model/sessionsStore";
import { usageLimitResumeDue } from "../../../features/sessions/model/usageLimit";
import { readStartedSession } from "./appRequest";
import { sendWithoutPane } from "./messageWithoutPane";
import { knownResetTime, limitKey } from "./resetTimes";

/** Nothing failed: the owner's own action, or another resume, goes first. */
export class ResumeWaitsError extends Error {
  constructor() {
    super("Another message in this chat goes first.");
    this.name = "ResumeWaitsError";
  }
}

/**
 * Continues a chat after its usage limit reset, and only while the Host's copy still waits for
 * this reset. Open and sleeping chats both send straight to the Host: an open pane takes a message
 * before its budget check and the Host's answer, so it cannot say whether the Host accepted it.
 * The limit stays until the Host did, so a failed resume can be tried again. Throws with the
 * reason.
 */
export async function resumeAtReset(session: Session): Promise<void> {
  const limit = session.usageLimit;
  if (!limit) return;
  const end = beginResume(session.id);
  if (!end) throw new ResumeWaitsError();
  try {
    const host = await readStartedSession(session, true);
    if (!host) throw new Error("The computer that runs this chat does not have it.");
    const current = host.session.usageLimit;
    // The app's copy may have the time of an earlier limit, so only this exact limit's counts.
    const hostLimit = current && { ...current, resetsAt: knownResetTime(host) };
    const key = limitKey(host.session);
    const due = usageLimitResumeDue(
      { ...host.session, busy: false, usageLimit: hostLimit },
      Date.now(),
    );
    if (due)
      await sendWithoutPane({
        session,
        text: RESUME_PROMPT,
        automatic: true,
        occasion: `usage-limit:${key}`,
        allows: (latest) =>
          limitKey(latest) === key &&
          !!latest.usageLimit?.resumeAtReset &&
          !latest.usageLimit.recoveryFrom,
        admit: () => {
          const latest = sessionsRef.current.find((entry) => entry.id === session.id);
          if (
            !latest?.usageLimit?.resumeAtReset ||
            latest.usageLimit.recoveryFrom ||
            latest.busy ||
            remoteSessionActions(session.id)?.ownerActing?.()
          )
            throw new ResumeWaitsError();
        },
      });
    // The Host ends the limit with the new turn, or the owner already continued or changed it.
    const next = due ? undefined : hostLimit;
    setSessions((sessions) =>
      sessions.map((entry) =>
        entry.id === session.id && entry.usageLimit === limit
          ? { ...entry, usageLimit: next }
          : entry,
      ),
    );
  } finally {
    end();
  }
}
