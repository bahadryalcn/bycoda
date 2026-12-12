import { sameProjectPath } from "../../../features/projects/model/recents";
import { sessionRunsHere } from "../../../features/connections/model/sessionExecutionBinding";
import { remoteSessionProject } from "../../../features/connections/model/sessionMachineTarget";
import type { Session } from "../../../features/sessions/model/session";
import { orchestrator } from "../../../features/orchestration/model/orchestration";
import { getSession } from "../../../features/sessions/data/sessionStore";
import { sessionsRef } from "../../../features/sessions/model/sessionsStore";
import {
  AppRequestRefusedError,
  AppRequestUnknownError,
  readAppRequest,
  sendAppRequest,
} from "./appRequest";
import { hasOtherOwner, isChatLocked } from "./appAccess";

type RoomTarget = { projectCwd: string; valid: () => boolean };

const REQUEST_ID = /^[A-Za-z0-9_-]{1,300}$/;

/**
 * A Room's authority covers the projects of this computer only, so a chat that another computer
 * runs stays out of reach.
 */
function roomMayUse(session: Session, projectCwd: string): boolean {
  return (
    !session.orchestrationLeadId &&
    !session.inboxAsk &&
    !isChatLocked(session) &&
    !orchestrator.run(session.id) &&
    sameProjectPath(session.cwd, projectCwd) &&
    sessionRunsHere(session) &&
    !remoteSessionProject(session)
  );
}

async function roomAdmission(
  target: RoomTarget | undefined,
  authorize: (preflight?: boolean) => Promise<boolean>,
  preflight = false,
): Promise<RoomTarget> {
  if (!target || !target.valid() || !(await authorize(preflight)))
    throw new Error("Assistant Room target or authority is unavailable.");
  if (!target.valid())
    throw preflight
      ? new Error("Assistant Room target or authority is unavailable.")
      : new AppRequestRefusedError("Assistant Room target or authority is unavailable.");
  return target;
}

const findSession = async (id: string) =>
  sessionsRef.current.find((session) => session.id === id) ?? (await getSession(id));

/**
 * Sends a Room message to a chat of this computer; the Host's record is the answer. `open` opens
 * the tab of a chat that has not started.
 */
export async function submitRoomSession(
  input: Record<string, unknown>,
  room: RoomTarget | undefined,
  authorize: (preflight?: boolean) => Promise<boolean>,
  open?: (sessionId: string) => Promise<boolean>,
  follow?: (sessionId: string, projectPath: string) => Promise<void>,
) {
  const { requestId, sessionId, text } = input;
  if (
    Object.keys(input).some((key) => !["requestId", "sessionId", "text"].includes(key)) ||
    typeof requestId !== "string" ||
    !REQUEST_ID.test(requestId) ||
    typeof sessionId !== "string" ||
    !sessionId ||
    typeof text !== "string" ||
    !text.trim() ||
    text.length > 16000
  )
    throw new Error("Invalid Room session submission.");
  const target = await roomAdmission(room, authorize, true);
  const session = await findSession(sessionId);
  await roomAdmission(target, authorize, true);
  if (!session || session.id !== sessionId || !roomMayUse(session, target.projectCwd))
    throw new Error("Session is unavailable as a local desktop target.");
  const { alreadyRecorded } = await sendAppRequest({
    session,
    requestId,
    text,
    // The Room's assistant writes this text, not the owner.
    agentText: true,
    open,
    // Only for a new message: one that the Host already took keeps its answer.
    allows: (host) => roomMayUse(host, target.projectCwd) && !hasOtherOwner(host),
    admit: async (phase) => {
      // Its own folder can be locked although the Room's project is not.
      const current = sessionsRef.current.find((entry) => entry.id === session.id) ?? session;
      if (!roomMayUse(current, target.projectCwd))
        throw new Error("Session is unavailable as a local desktop target.");
      const preflight = phase !== "dispatch";
      await roomAdmission(target, authorize, preflight);
      const after = sessionsRef.current.find((entry) => entry.id === session.id) ?? session;
      if (!roomMayUse(after, target.projectCwd))
        throw preflight
          ? new Error("Session is unavailable as a local desktop target.")
          : new AppRequestRefusedError("Session is unavailable as a local desktop target.");
    },
  });
  // The message is recorded, but a Room that lost its authority may not learn that.
  await roomAdmission(target, authorize).catch((cause: unknown) => {
    throw new AppRequestUnknownError({ cause });
  });
  // The receipt is final. A slow or failed follow must not hold it or trigger another send.
  if (follow && !alreadyRecorded)
    void follow(sessionId, target.projectCwd).catch((error) =>
      console.warn("Host session follow failed", error),
    );
  return {
    action: "workspace.sessions.submit",
    status: "accepted",
    requestId,
    sessionId,
    alreadySubmitted: alreadyRecorded,
  };
}

/** Reads whether the Host recorded a Room message. Never sends. */
export async function readRoomSubmission(
  input: Record<string, unknown>,
  room: RoomTarget | undefined,
  authorize: () => Promise<boolean>,
) {
  const { sessionId, submissionId } = input;
  if (
    Object.keys(input).some((key) => !["sessionId", "submissionId"].includes(key)) ||
    typeof sessionId !== "string" ||
    !sessionId ||
    typeof submissionId !== "string" ||
    !REQUEST_ID.test(submissionId)
  )
    throw new Error("Invalid Room submission lookup or unavailable authority.");
  const target = await roomAdmission(room, authorize);
  const session = await findSession(sessionId);
  await roomAdmission(target, authorize);
  if (!session || session.id !== sessionId || !roomMayUse(session, target.projectCwd))
    throw new Error("Session is unavailable in this project.");
  // A Host that cannot be read proves nothing either way.
  const record = await readAppRequest(session, submissionId).catch(() => undefined);
  await roomAdmission(target, authorize);
  return {
    sessionId,
    submissionId,
    state: record && !record.block?.draft ? "recorded" : "unknown",
    ...(record?.block && !record.block.draft ? { blockId: record.block.id } : {}),
  };
}
