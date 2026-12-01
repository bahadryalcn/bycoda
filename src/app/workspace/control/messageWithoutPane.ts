import { remoteSessionActions } from "../../../features/connections/public/remoteSessionActions";
import type { Session } from "../../../features/sessions/model/session";
import { AppRequestUnknownError, isStartedChat, sendAppRequest } from "./appRequest";

export type OwnerMessage = {
  session: Session;
  text: string;
  ciContext?: string;
  /** The app sends it without the owner, such as a resume after a usage limit. */
  automatic?: true;
  /**
   * Names the owner's request or the event behind this message. Only a retry of the same one may
   * use it again: a new request with the same text needs another occasion, or it is never sent.
   */
  occasion: string;
};

export type SentMessage = {
  requestId: string;
  /** The Host already had it from an earlier attempt that could not be confirmed. */
  earlier: boolean;
};

type Attempt = { requestId: string; unknown?: boolean; sending?: Promise<SentMessage> };

/**
 * Messages that are being sent, or may have been sent. The same message to the same chat keeps its
 * request id until it is settled, so sending it again finds the first attempt on the Host.
 */
const attempts = new Map<string, Attempt>();

const keyOf = ({ session, text, occasion }: OwnerMessage) =>
  JSON.stringify([session.id, text, occasion]);

/**
 * Whether a message goes straight to the Host: the started chat has no pane (its tab sleeps or is
 * closed), or an earlier attempt without a pane may still arrive. Any other message goes to the
 * pane, which can also queue, steer or start the chat. Throws when the Host cannot say.
 */
export async function goesWithoutPane(message: OwnerMessage): Promise<boolean> {
  if (attempts.has(keyOf(message))) return true;
  return !remoteSessionActions(message.session.id) && (await isStartedChat(message.session, true));
}

/**
 * Sends the owner's message to a started chat without its pane, and does not wake the tab. A busy
 * chat, or one with a draft or an unconfirmed message, refuses it, and the error says why.
 * `AppRequestUnknownError` means the message may have been sent.
 */
export function sendWithoutPane(
  message: OwnerMessage & {
    allows?: (session: Session) => boolean;
    admit?: () => void;
  },
): Promise<SentMessage> {
  const { session, text, ciContext, automatic, allows = () => true, admit } = message;
  const key = keyOf(message);
  const attempt: Attempt = attempts.get(key) ?? { requestId: crypto.randomUUID() };
  if (attempt.sending) return attempt.sending;
  attempts.set(key, attempt);
  attempt.sending = sendAppRequest({
    session,
    requestId: attempt.requestId,
    text,
    ciContext,
    automatic,
    connected: true,
    allows,
    admit: async () => admit?.(),
  }).then(
    ({ alreadyRecorded }) => {
      attempts.delete(key);
      return { requestId: attempt.requestId, earlier: !!attempt.unknown && alreadyRecorded };
    },
    (error: unknown) => {
      attempt.sending = undefined;
      if (error instanceof AppRequestUnknownError) attempt.unknown = true;
      // A refusal settles only its own attempt. One that may have been sent keeps its id.
      if (!attempt.unknown) attempts.delete(key);
      throw error;
    },
  );
  return attempt.sending;
}
