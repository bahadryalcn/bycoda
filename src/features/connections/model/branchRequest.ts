import { t } from "../../../shared/i18n";
import { newRequestId } from "../../../shared/lib/id/requestId";
import {
  SESSION_BRANCH_CAPABILITY,
  type BranchCommand,
} from "../../../shared/model/host-contracts/session-branch";
import type { Block } from "../../sessions";
import { replyOf } from "./contextPreview";
import { classifyCommandFailure } from "./remoteCommandRetry";
import type { CommandReceipt, HostDescriptor, HostSession } from "./protocol";
import { remoteIntentAuthority } from "./remoteOutbox";

/** A conversation the Host made, and the Host and project it belongs to. */
export type BranchedChat = {
  machineId: string;
  environmentId: string;
  projectId: string;
  sessionId: string;
  authorityGeneration?: number;
};

/** One request to branch. Every `run` has the same request id, so it never makes a second chat. */
export type BranchAttempt = {
  run(): Promise<BranchedChat>;
  /** The Host may have made the chat, so a retry must use this attempt. */
  uncertain(): boolean;
};

/**
 * Prepares a branch by the Host that owns the conversation, from its full history up to the reply
 * of `turn`. The attempt keeps that Host and works after the pane closes.
 */
export function createBranchAttempt(
  turn: readonly Block[],
  owner: {
    descriptor: HostDescriptor | undefined;
    snapshot: HostSession | undefined;
    machine: { id: string; environmentId: string };
    request: <T>(method: string, params: unknown) => Promise<T>;
  },
): BranchAttempt {
  const { descriptor, snapshot, machine, request } = owner;
  if (!descriptor || !snapshot)
    throw new Error(t("Wait for this conversation to load, then try again."));
  if (!descriptor.capabilities.includes(SESSION_BRANCH_CAPABILITY))
    throw new Error(t("Update bycoda on the machine that owns this conversation."));
  const reply = replyOf(turn);
  if (!reply) throw new Error(t("Select a completed reply from this conversation."));
  const command: BranchCommand = {
    type: "branch",
    commandId: newRequestId(),
    sessionId: snapshot.session.id,
    blockId: reply.id,
    expectedRevision: snapshot.revision,
    ...remoteIntentAuthority(snapshot),
  };
  const { projectId } = snapshot;
  let uncertain = false;
  return {
    uncertain: () => uncertain,
    run: async () => {
      // Outside the try: a check that fails says nothing about the request before it.
      const recorded = uncertain
        ? await request<CommandReceipt | null>("commands.status", {
            commandId: command.commandId,
          })
        : null;
      try {
        const receipt = recorded ?? (await request<CommandReceipt>("commands.dispatch", command));
        if (receipt?.commandId !== command.commandId || receipt.sessionId === command.sessionId)
          throw new Error("The Host returned a different conversation.");
        uncertain = false;
        return {
          machineId: machine.id,
          environmentId: machine.environmentId,
          projectId,
          sessionId: receipt.sessionId,
          ...(receipt.authorityGeneration === undefined
            ? {}
            : { authorityGeneration: receipt.authorityGeneration }),
        };
      } catch (error) {
        const failure = classifyCommandFailure(error);
        // A retry that never left says nothing about the request before it.
        if (failure !== "not-sent") uncertain = failure === "uncertain";
        throw error;
      }
    },
  };
}
