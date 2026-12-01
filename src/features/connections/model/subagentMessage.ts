import { t } from "../../../shared/i18n";
import {
  SUBAGENT_MESSAGE_CAPABILITY,
  type SubagentMessageResult,
} from "../../../shared/model/host-contracts/subagent-message";
import type {
  SubagentMessageOutcome,
  SubagentMessageRequest,
} from "../../sessions/public/subagentRelay";
import type { HostDescriptor, HostSession } from "./protocol";
import { classifyCommandFailure } from "./remoteCommandRetry";
import { remoteErrorText } from "./remoteFailure";

/**
 * Asks the Host that owns the conversation to pass a message on to one of its subagents. Never
 * rejects. A failure counts as refused only when the Host cannot have added the message.
 */
export async function sendSubagentMessage(
  message: SubagentMessageRequest,
  owner: {
    descriptor: HostDescriptor | undefined;
    snapshot: HostSession | undefined;
    request: <T>(method: string, params: unknown) => Promise<T>;
  },
): Promise<SubagentMessageOutcome> {
  const { descriptor, snapshot } = owner;
  if (!descriptor || !snapshot)
    return {
      state: "refused",
      reason: t("Wait for this conversation to load, then try again."),
    };
  if (!descriptor.capabilities.includes(SUBAGENT_MESSAGE_CAPABILITY))
    return {
      state: "refused",
      reason: t("Update bycoda on the machine that owns this conversation."),
    };
  try {
    const result = await owner.request<SubagentMessageResult>("sessions.subagentMessage", {
      sessionId: snapshot.session.id,
      ...message,
    });
    if (result?.messageId !== message.messageId)
      throw new Error("The Host answered for a different message.");
    return { state: result.state };
  } catch (error) {
    return {
      state: classifyCommandFailure(error) === "uncertain" ? "unknown" : "refused",
      reason: remoteErrorText(error),
    };
  }
}
