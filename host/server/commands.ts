import { type HostSession } from "../../src/features/connections/model/protocol";
import { sameQueuedModelTarget } from "../../src/features/sessions/model/messageQueue";
import { isClearSessionCommand } from "../../src/features/sessions/model/newSessionCommand";
import { LeaseHeldError } from "../execution/lease-held";
import { parseRemoteAttachments } from "../attachments/attachments";
import { CREW_MANAGED_SESSION_MESSAGE, crewManagedSession } from "../crews/crew-managed-session";
import { createCommandService } from "../domains/commands/service";
import { HostDomainAuthorizationError } from "../domains/context";
import { parseCommand, type EarlyCreation } from "../engine";
import { writtenByAgent } from "../../src/features/sessions/model/agentText";
import { onlyReportsWait } from "../sessions/rewind-queue";
import { branchSession } from "../sessions/branch-session";
import { ownedByOtherWork, ownsSessionId } from "../sessions/session-owner";
import { assertSubagentTarget } from "../sessions/subagent-message";
import { refuseRelayResend } from "../sessions/relay-resend";
import { RELAY_MESSAGE_LEAD } from "../../src/features/sessions/model/subagentRelayText";
import { readInboxCard } from "../../src/features/inbox/public/inboxCard";
import { readNoteContext } from "../../src/features/notes/noteContext";
import { readHandoffCard } from "../../src/features/sessions/model/handoffCard";
import type { SessionMessageAuthor } from "../../src/features/sessions/model/session";
import { t } from "../../src/shared/i18n/core";
import { HOST_STEER_CLIENT } from "../sessions/session-queue";
import type { ServerBindings } from "./bindings";
export function createCommandsRuntime(
  dependencies: Pick<
    ServerBindings,
    | "engine"
    | "managed"
    | "readSessionView"
    | "featureMeta"
    | "touchSessionWorkspace"
    | "questionBinding"
    | "attachmentOwnership"
    | "sessionQueues"
    | "queueDrainer"
    | "crews"
  >,
) {
  const commandServiceValidation = async (
    command: import("../../src/shared/model/host-contracts/session-commands").SessionCommand,
    context: import("../domains/context").HostDomainContext,
  ) => {
    if (
      command.type !== "answer" ||
      command.reply.kind !== "answered" ||
      !command.reply.attachments
    )
      return;
    if (!(await context.authorized())) throw new HostDomainAuthorizationError();
    if (!context.principalId || !command.runId)
      throw new Error("Question attachment identity is unavailable");
    const ids = Object.values(command.reply.attachments)
      .flat()
      .map((file) => file.id);
    if (!ids.length) return;
    const occurrence = await dependencies.questionBinding(
      command.sessionId,
      command.runId,
      command.requestId,
    );
    await dependencies.attachmentOwnership.assertQuestion(
      context.principalId,
      ids,
      command.sessionId,
      command.runId,
      command.requestId,
      occurrence,
    );
    if (!(await context.authorized())) throw new HostDomainAuthorizationError();
  };
  const commandService = createCommandService<HostSession, SessionMessageAuthor, EarlyCreation>({
    cards: { note: readNoteContext, handoff: readHandoffCard, inbox: readInboxCard },
    repository: {
      receiptStatus: (id, options) => dependencies.engine.store.receiptStatus(id, options),
      transaction: (operation, sessionId) =>
        sessionId
          ? dependencies.engine.commandTransaction(sessionId, operation)
          : dependencies.engine.store.transaction(operation, "critical"),
      readView: dependencies.readSessionView,
      modelTarget: async (id) => (await dependencies.featureMeta(id)).session,
      touchWorkspace: dependencies.touchSessionWorkspace,
    },
    execution: {
      // The Host's own record of paired devices. A principal is never judged by its text.
      isOwnerDevice: async (principalId) =>
        !!(await dependencies.engine.store.deviceAuthorityByHash(principalId)),
      isAgentDraft: async (sessionId, blockId, text) =>
        (await dependencies.engine.store.session(sessionId)).session.blocks.some(
          // Spaces around the text are no change: sending a draft can trim them.
          (block) =>
            block.id === blockId && writtenByAgent(block) && block.text.trim() === text.trim(),
        ),
      ownedByOtherWork: async (id, created) =>
        created
          ? ownedByOtherWork(dependencies.engine.store, await dependencies.engine.store.session(id))
          : ownsSessionId(dependencies.engine.store, id),
      persistenceReady: () => dependencies.engine.store.db.persistenceHealth().state === "ready",
      validateCommand: (command) => {
        // `branchSession` runs a branch, not the engine. Its strict schema is its whole check.
        if ((command as { type?: unknown } | null)?.type !== "branch") parseCommand(command);
      },
      validateQuestionAttachments: commandServiceValidation,
      attachmentRefs: parseRemoteAttachments,
      previewContextual: (command, value) => dependencies.engine.previewContextual(command, value),
      prepareCreate: (command) => dependencies.engine.prepareCreate(command),
      command: (command, context, source) => {
        const original = context && { ...context, principalId: context.principalId };
        // Commands of this service count as an owner's client for Stop and late steers. That never
        // says who wrote the text: without proof that the owner did (`agentText`), it is not theirs.
        const run = async () => {
          // Like the drain: a row sent by hand may have waited while its subagent changed.
          if (source?.author && "sessionId" in command && command.sessionId)
            assertSubagentTarget(
              source.author,
              (await dependencies.engine.store.session(command.sessionId)).session,
            );
          // A repeat of an accepted command gets its receipt below, never a "not sent".
          if (
            !source?.author &&
            command.type === "send" &&
            command.text.includes(RELAY_MESSAGE_LEAD) &&
            !(await dependencies.engine.store.receiptStatus(command.commandId))
          )
            refuseRelayResend(
              command.text,
              (await dependencies.engine.store.session(command.sessionId)).session,
            );
          return dependencies.engine.command(
            command,
            async () => {
              if (!original) throw new Error("Question attachment identity is unavailable");
              await commandServiceValidation(command, original);
            },
            {
              ownerClient: true,
              ...(source?.agentText === false ? {} : { agentText: true as const }),
              ...(source?.early ? { early: source.early } : {}),
            },
          );
        };
        // Like the drain: an agent's row stays its author's in the transcript. A steer takes the
        // author from its row when the Host writes it.
        return source?.author && command.type !== "steer"
          ? dependencies.engine.withMessageAuthor(source.author, run)
          : run();
      },
      clearConversation: (command) => dependencies.engine.clearConversation(command),
      rewind: (command) => dependencies.engine.rewind(command),
      branch: (command, authorize) =>
        branchSession(command, {
          store: dependencies.engine.store,
          engine: dependencies.engine,
          workspaces: dependencies.managed.turnHistory,
          authorize,
        }),
      // The Host is the only runner: nothing outside it can hold a conversation.
      assertHostMayRun: async () => {},
      isClearCommand: isClearSessionCommand,
      orchestratedClearRefusal: () =>
        t("Orchestrator does not take another command. Remove it and send again."),
    },
    queue: {
      steerClient: HOST_STEER_CLIENT,
      reapStale: (id) => dependencies.sessionQueues.reapStale(id),
      get: (id) => dependencies.sessionQueues.get(id),
      renew: (id, client) => dependencies.sessionQueues.renew(id, client),
      assertSend: (...args) => dependencies.sessionQueues.assertSend(...args),
      consumed: (id, message, claimToken) =>
        dependencies.sessionQueues.consumed(id, message, claimToken),
      resumeReports: (id) => dependencies.sessionQueues.resumeReports(id, "message"),
      rowSource: (id, message) => dependencies.sessionQueues.rowSource(id, message),
      holdReports: (id) => dependencies.sessionQueues.holdReports(id),
      onlyReportsWait: (id) => onlyReportsWait(dependencies.sessionQueues, id),
      sameModelTarget: sameQueuedModelTarget,
      kick: (id) => dependencies.queueDrainer.kick(id),
      leaseHeld: (holder, detail) => new LeaseHeldError(holder, detail),
    },
    crews: {
      ownerDirective: (command) => dependencies.crews.ownerDirective(command),
      managedSessionRefusal: async (id, commandType) => {
        const managed = await crewManagedSession(dependencies.engine.store, id);
        // Owner chat uses normal command admission and native approval. Members,
        // destructive controls and configuration remain owned by the Crew service.
        if (
          managed?.role === "coordinator" &&
          (commandType === "send" || commandType === "steer" || commandType === "draft")
        )
          return undefined;
        return managed ? CREW_MANAGED_SESSION_MESSAGE : undefined;
      },
    },
  });
  return { commandService };
}
