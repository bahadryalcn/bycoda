import { turnOutcome } from "../../../features/connections/model/turnOutcome";
import type { Session, TurnOutcome } from "../../../features/sessions/model/session";
import { subscribeSessionCommits } from "../../../features/sessions/model/sessionsStore";
import { appRequestCommandId } from "../../../shared/lib/id/appRequestId";
import { readAppRequest, readStartedSession } from "./appRequest";

/**
 * Reports once how the turn of a message sent without a pane ended. Every change of the chat while
 * it is idle in the app makes it read the Host's copy, which alone says how the turn ended. A
 * failed read is tried again at the next change.
 */
export function watchRequestedTurn(
  session: Session,
  requestId: string,
  onEnded: (outcome: TurnOutcome) => void,
): void {
  let runId: string | undefined;
  let reading = false;
  let again = false;
  let done = false;
  const check = async () => {
    runId ??= (await readAppRequest(session, requestId, true))?.receipt.runId;
    const host = runId ? await readStartedSession(session, true) : undefined;
    if (!runId || !host) return;
    const blockId = await appRequestCommandId(host.session.id, requestId);
    const outcome = turnOutcome(host, { runId, blockId });
    if (!outcome) return;
    done = true;
    release();
    onEnded(outcome);
  };
  const read = () => {
    if (done) return;
    again = reading;
    if (reading) return;
    reading = true;
    void check()
      .catch((error: unknown) => console.warn("The turn's end could not be read", error))
      .finally(() => {
        reading = false;
        if (again) read();
      });
  };
  const release = subscribeSessionCommits((previous, next) => {
    const now = next.find((entry) => entry.id === session.id);
    // Streamed text also changes the chat, but only while it runs.
    if (now && !now.busy && now !== previous.find((entry) => entry.id === session.id)) read();
  });
  read();
}
