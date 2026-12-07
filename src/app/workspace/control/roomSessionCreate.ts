import type { VoiceWorkspaceResult } from "../../../features/voice/model/voiceWorkspaceActions";
import { errorText } from "../../../shared/lib/errors";
import type { createVoiceWorkspaceActions } from "../bridges/useVoiceWorkspaceActions";
import { AppRequestUnknownError } from "./appRequest";
import { submitRoomSession } from "./roomSessionSubmit";
import { handleRoomWorkspaceAction } from "./roomWorkspaceControl";

const ACTION = "workspace.sessions.create";

/** Whether a Room asks for a new chat and also for its first message to be sent. */
export const isSubmittedRoomCreate = (action: string, input: Record<string, unknown>): boolean =>
  action === ACTION && input.submit === true;

/**
 * Opens an empty chat for a Room, and then sends its first message like any other Room message.
 * The Host and the native app save each Room request before they pass it on, and pass it on only
 * once, also after a restart. So `operationId`, the native id of that one delivery, names both the
 * new chat's receipt and its message. The Room's own id can also be in use in another Room.
 *
 * Once the chat is open, every outcome is returned. An error would hold the native permit of this
 * request and hide the chat's id.
 */
export async function createRoomSession(
  input: Record<string, unknown>,
  target: { projectCwd: string; valid: () => boolean } | undefined,
  authorize: (preflight?: boolean) => Promise<boolean>,
  workspace: ReturnType<typeof createVoiceWorkspaceActions>,
  operationId: string,
  open: (sessionId: string) => Promise<boolean>,
): Promise<VoiceWorkspaceResult> {
  const { requestId, prompt, submit, ...choices } = input;
  if (
    submit !== true ||
    typeof requestId !== "string" ||
    !requestId ||
    requestId.length > 300 ||
    typeof prompt !== "string" ||
    !prompt.trim() ||
    prompt.length > 16000
  )
    throw new Error("Invalid Room session request.");
  const created = await handleRoomWorkspaceAction(
    ACTION,
    { ...choices, requestId: operationId },
    target,
    authorize,
    workspace,
    operationId,
  );
  const { sessionId } = created;
  if (!target || created.status !== "accepted" || !sessionId) return created;
  const base = {
    action: ACTION,
    projectPath: target.projectCwd,
    sessionId,
    submissionId: operationId,
  };
  try {
    await submitRoomSession(
      { requestId: operationId, sessionId, text: prompt },
      target,
      authorize,
      open,
    );
  } catch (error) {
    if (error instanceof AppRequestUnknownError)
      return {
        ...base,
        status: "uncertain",
        error: error.message,
        next: "Tell the owner that the session was created and that the work may have been sent. Check it with workspace.sessions.submit.status, this sessionId and this submissionId. Do not send the work again and do not create another session for it.",
      };
    return {
      ...base,
      status: "accepted",
      submitted: false,
      // The reason can name something in a group that was locked in the meantime.
      error: target.valid()
        ? `The session was created, but it did not accept the work: ${errorText(error)}`
        : "The session was created, but it did not accept the work.",
      next: "Nothing was sent. Tell the owner. Send the work to this sessionId with workspace.sessions.submit and a new requestId; do not create another session.",
    };
  }
  await workspace.followCreated({ sessionId, projectPath: target.projectCwd, prompt });
  return { ...base, status: "accepted", submitted: true };
}
