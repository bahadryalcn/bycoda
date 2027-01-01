import {
  CommandDispatchParamsSchema,
  CommandsStatusParamsSchema,
  type CommandReceipt,
  type SessionCommand,
} from "../../../src/shared/model/host-contracts/session-commands";
import {
  assertDomainAuthority,
  HostDomainRefusalError,
  refuseHost,
  type HostDomainContext,
} from "../context";
import { isApprovalOccurrenceId } from "../../../src/shared/model/approvalOccurrence";

/**
 * One comparable form of a card: the same card with its fields in another order is equal. The
 * command's card is valid by now; a stored card that is not simply never equals it.
 */
function cardKey(card: unknown, read: (value: unknown) => unknown): string | undefined {
  if (card === undefined) return undefined;
  try {
    return JSON.stringify(read(card));
  } catch {
    return `invalid:${JSON.stringify(card)}`;
  }
}

/** Commands that act on a conversation; approvals and answers stay with the prompt's owner. */
const CREW_OWNED_COMMANDS: ReadonlySet<string> = new Set([
  "send",
  "draft",
  "steer",
  "cancel",
  "stopItem",
  "compact",
  "shell",
  "contextual",
  "rewind",
  "branch",
]);

type Contextual = Extract<SessionCommand, { type: "contextual" }>;
/** Whether the sender says that the owner did not write the text, also of a first message. */
function marksAgentText(command: SessionCommand): boolean {
  if (command.type === "create") return command.firstTurn?.agentText === true;
  return (command.type === "send" || command.type === "draft") && command.agentText === true;
}
/** Whether a Room or a `bycoda app` call asked for this, also as a first message. */
function marksAppRequest(command: SessionCommand): boolean {
  if (command.type === "create") return command.firstTurn?.appRequest === true;
  return (command.type === "send" || command.type === "draft") && command.appRequest === true;
}
/** Who wrote the text of a command, as the Host knows it. Never read from the command. */
export interface CommandTextSource<Author = unknown, Early = unknown> {
  /** The owner did not write it: no command or reference in it acts as theirs. */
  agentText: boolean;
  /** The author of the queued row it sends. */
  author?: Author;
  /** What `prepareCreate` made for this command. */
  early?: Early;
}
export interface CommandAdmissionOptions {
  /** HTTP historically ignores unrelated top-level fields; WS stays strict. */
  legacy?: boolean;
}
type ModelTarget = {
  harness: Extract<SessionCommand, { type: "create" }>["harness"];
  model: string;
  modelSettings: Record<string, string>;
};
export interface CommandQueueSnapshot {
  claim?: { clientId: string; id?: string; token?: string };
  messages: {
    authorityGeneration?: number;
    id: string;
    text: string;
    intent?: string;
    noteCard?: unknown;
    handoffCard?: unknown;
    inboxCard?: unknown;
    attachments: { id: string; size: number }[];
    modelTarget?: ModelTarget;
  }[];
}
export interface CommandServicePorts<View, Author = unknown, Early = unknown> {
  /** Reads one kind of card, and throws when the value is not such a card. */
  cards: {
    note(value: unknown): unknown;
    handoff(value: unknown): unknown;
    inbox(value: unknown): unknown;
  };
  repository: {
    receiptStatus(
      commandId: string,
      options?: { admit?: boolean },
    ): Promise<CommandReceipt | null | undefined>;
    /** Waits for a busy `sessionId` before it takes the writer. */
    transaction<T>(operation: () => Promise<T>, sessionId?: string): Promise<T>;
    readView(sessionId: string): Promise<View>;
    modelTarget(sessionId: string): Promise<ModelTarget>;
    touchWorkspace(sessionId: string): Promise<unknown>;
  };
  execution: {
    /** Whether the Host knows this authenticated principal as one of the owner's paired devices. */
    isOwnerDevice(principalId: string): Promise<boolean>;
    /** Whether `text` is, unchanged, what the Host stored in this draft for another author. */
    isAgentDraft(sessionId: string, blockId: string, text: string): Promise<boolean>;
    /** Whether other work owns the conversation, or this id before its conversation exists. */
    ownedByOtherWork(sessionId: string, created: boolean): Promise<boolean>;
    persistenceReady(): boolean;
    /** Existing semantic admission (notes, prompts, accounts, workspace etc.). */
    validateCommand(raw: unknown): void;
    validateQuestionAttachments?(
      command: SessionCommand,
      context: HostDomainContext,
    ): Promise<void>;
    attachmentRefs(raw: unknown): readonly { id: string; size: number }[];
    previewContextual(command: Contextual, view: View): Promise<{ digest: string }>;
    /** Git work for a new conversation. It takes seconds, so it runs before the writer is taken. */
    prepareCreate(command: Extract<SessionCommand, { type: "create" }>): Promise<Early | undefined>;
    command(
      command: SessionCommand,
      context?: HostDomainContext,
      source?: CommandTextSource<Author, Early>,
    ): Promise<CommandReceipt>;
    clearConversation(command: Extract<SessionCommand, { type: "send" }>): Promise<CommandReceipt>;
    rewind(command: Extract<SessionCommand, { type: "rewind" }>): Promise<CommandReceipt>;
    /** Makes a new conversation from this one's history, in its own transaction. */
    branch(
      command: Extract<SessionCommand, { type: "branch" }>,
      authorize: () => Promise<void>,
    ): Promise<CommandReceipt>;
    assertHostMayRun(sessionId: string): Promise<void>;
    isClearCommand(text: string): boolean;
    /** Refusal message for a clear command that is also an Orchestrator message. */
    orchestratedClearRefusal(): string;
  };
  queue: {
    /** The client id under which the Host itself writes a steer. */
    steerClient: string;
    reapStale(sessionId: string): Promise<CommandQueueSnapshot>;
    get(sessionId: string): Promise<CommandQueueSnapshot>;
    renew(sessionId: string, clientId: string): Promise<unknown>;
    assertSend(
      sessionId: string,
      id: string,
      clientId: string,
      revision: number,
      selected: boolean,
      authority: { epoch?: number; legacy: boolean; claimToken?: string },
    ): Promise<CommandQueueSnapshot>;
    consumed(sessionId: string, id: string, claimToken?: string): Promise<unknown>;
    /** Who wrote a stored row. */
    rowSource(sessionId: string, id: string): Promise<{ owner: boolean; author?: Author }>;
    /** The owner's message was accepted: a paused queue of only subagent reports runs again. */
    resumeReports(sessionId: string): Promise<unknown>;
    /** Holds waiting subagent reports after a Stop. */
    holdReports(sessionId: string): Promise<boolean>;
    /** Whether a rewind may start: nothing waits, or only subagent reports. Changes nothing. */
    onlyReportsWait(sessionId: string): Promise<boolean>;
    sameModelTarget(a: ModelTarget, b: ModelTarget): boolean;
    kick(sessionId: string): void;
    leaseHeld(holder: string, detail: string): Error;
  };
  crews: {
    ownerDirective(command: SessionCommand): Promise<unknown>;
    /** Refusal message when an unfinished crew run owns this conversation, otherwise undefined. */
    managedSessionRefusal(
      sessionId: string,
      commandType?: SessionCommand["type"],
    ): Promise<string | undefined>;
  };
}

/**
 * Shared admission and orchestration for HTTP and WS. Provider execution and
 * durable receipts stay behind the execution/repository ports; transport loss
 * after acceptance only loses the reply, never rolls back an accepted effect.
 */
export function createCommandService<View, Author = unknown, Early = unknown>(
  ports: CommandServicePorts<View, Author, Early>,
) {
  return {
    async status(params: unknown, context: HostDomainContext): Promise<CommandReceipt | null> {
      await assertDomainAuthority(context);
      const { commandId } = CommandsStatusParamsSchema.parse(params);
      const stored = await ports.repository.receiptStatus(commandId);
      await assertDomainAuthority(context);
      return stored ?? null;
    },
    async dispatch(
      raw: unknown,
      context: HostDomainContext,
      options: CommandAdmissionOptions = {},
    ): Promise<CommandReceipt> {
      await assertDomainAuthority(context);
      // Structural wire validation is distinct from the engine's semantic rules.
      const legacyShape =
        options.legacy && typeof raw === "object" && raw !== null && "type" in raw
          ? CommandDispatchParamsSchema.options.find(
              (schema) => schema.shape.type.value === raw.type,
            )
          : undefined;
      const command = legacyShape
        ? legacyShape.strip().parse(raw)
        : CommandDispatchParamsSchema.parse(raw);
      // Preserve semantic checks on even ignored HTTP fields (for example an
      // invalid noteCard attached to rewind), before using the typed projection.
      // Nothing has run yet, so a failure is a refusal and not an unknown outcome.
      try {
        ports.execution.validateCommand(raw);
      } catch (cause) {
        throw new HostDomainRefusalError(
          "COMMAND_INVALID",
          "validation",
          false,
          cause instanceof Error ? cause.message : "Invalid command",
          { cause },
        );
      }
      if (command.type === "approve" && !isApprovalOccurrenceId(command.approvalOccurrenceId))
        throw new HostDomainRefusalError(
          "COMMAND_INVALID",
          "validation",
          false,
          "Approval request identity is missing or invalid. Refresh this request before responding.",
        );
      const sessionId = command.sessionId ?? "";
      const fromOwnerDevice = async () =>
        !!context.principalId && (await ports.execution.isOwnerDevice(context.principalId));
      // Crew-owned conversations are steered only from Crews, whose service dispatches as `crew:<run>`.
      const crewRefusal =
        CREW_OWNED_COMMANDS.has(command.type) && !context.principalId?.startsWith("crew:")
          ? await ports.crews.managedSessionRefusal(sessionId, command.type)
          : undefined;
      if (crewRefusal)
        throw new HostDomainRefusalError("COMMAND_INVALID", "validation", false, crewRefusal);
      // It never changes this conversation or its queue, so a queue claim does not hold it. Git
      // prepares its folder before the writer is taken, so no outer transaction may hold it.
      if (command.type === "branch") {
        const receipt = await ports.execution.branch(command, () => assertDomainAuthority(context));
        await assertDomainAuthority(context);
        return receipt;
      }
      // Admission: an expired id with no receipt is refused before the command runs.
      const accepted = () => ports.repository.receiptStatus(command.commandId, { admit: true });
      // The mark only adds a refusal. A caller known to be neither the owner's device nor a Crew
      // cannot avoid the rule by leaving it out. An accepted request keeps its receipt.
      const refuseOwnedChat = async () => {
        const marked = marksAppRequest(command);
        const agent =
          (command.type === "send" || command.type === "draft") &&
          !!context.principalId &&
          !context.principalId.startsWith("crew:") &&
          !(await fromOwnerDevice());
        if ((!marked && !agent) || (await accepted())) return;
        if (
          (command.type === "create" && command.inboxAsk) ||
          (await ports.execution.ownedByOtherWork(sessionId, command.type !== "create"))
        )
          throw new HostDomainRefusalError(
            "COMMAND_INVALID",
            "validation",
            false,
            "Other work runs this conversation, so a Room or an agent cannot write to it.",
          );
      };

      if (command.type === "contextual") {
        if (await accepted()) {
          await assertDomainAuthority(context);
          const receipt = await ports.execution.command(command, context);
          await assertDomainAuthority(context);
          return receipt;
        }
        const reviewed = await ports.execution.previewContextual(
          command,
          await ports.repository.readView(sessionId),
        );
        if (reviewed.digest !== command.previewDigest)
          throw new HostDomainRefusalError(
            "CONTEXT_CHANGED",
            "conflict",
            false,
            "The reviewed context changed. Review it again before continuing.",
          );
      }

      const queued = "queued" in command ? command.queued : undefined;
      const changesQueue = ["send", "steer", "compact", "configure", "plan", "rewind"].includes(
        command.type,
      );
      const claim = changesQueue ? (await ports.queue.reapStale(sessionId)).claim : undefined;
      // A new steer only adds its own row, so no claim holds it. A steer of a queued row only
      // marks that row, so the Host's write of another steer does not hold it either.
      const steerWaits =
        command.type === "steer" &&
        (!queued || (claim?.clientId === ports.queue.steerClient && claim.id !== queued.id));
      if (
        claim &&
        !steerWaits &&
        !(
          queued?.claimToken &&
          claim.token === queued.claimToken &&
          claim.id === queued.id &&
          claim.clientId === queued.clientId
        ) &&
        !(await accepted())
      )
        throw refuseHost(
          ports.queue.leaseHeld(
            String((await ports.queue.get(sessionId)).claim?.clientId ?? "desktop"),
            "The owning desktop is preparing a queued send. Wait for its acknowledgement.",
          ),
          "LEASE_HELD",
          "conflict",
          true,
        );

      const queueAuthority = queued && {
        epoch: queued.epoch,
        legacy: queued.leaseAware !== true,
        ...(queued.claimToken ? { claimToken: queued.claimToken } : {}),
        ...(command.type === "steer" ? { joinsTurn: true } : {}),
      };
      let checkedRow: string | undefined;
      if (queued && !(await accepted())) {
        if (command.type !== "send" && command.type !== "steer" && command.type !== "compact")
          throw new HostDomainRefusalError(
            "COMMAND_INVALID",
            "validation",
            false,
            "Invalid queued command",
          );
        await assertDomainAuthority(context);
        await ports.execution.assertHostMayRun(sessionId);
        const aware = queued.leaseAware === true;
        if (!aware) {
          await assertDomainAuthority(context);
          await ports.queue.renew(sessionId, queued.clientId);
        }
        const queue = await ports.queue.assertSend(
          sessionId,
          queued.id,
          queued.clientId,
          queued.revision,
          command.type === "steer" || queued.selected === true,
          queueAuthority!,
        );
        const row = queue.messages.find((entry) => entry.id === queued.id);
        if (row && row.authorityGeneration !== command.authorityGeneration)
          throw new HostDomainRefusalError(
            "QUEUE_ROW_CHANGED",
            "validation",
            false,
            "Queued message authority changed. Review it before sending.",
          );
        if (
          !row ||
          (command.type === "compact"
            ? row.text.trim().toLowerCase() !== "/compact"
            : command.text !== row.text)
        )
          throw new HostDomainRefusalError(
            "QUEUE_ROW_CHANGED",
            "validation",
            false,
            "Queued message content changed.",
          );
        // An agent's text is only ever sent as text, whoever sends its row.
        if (
          command.type === "compact" &&
          !(await ports.queue.rowSource(sessionId, queued.id))?.owner
        )
          throw new HostDomainRefusalError(
            "COMMAND_INVALID",
            "validation",
            false,
            "Only your own message can compact the conversation.",
          );
        if (
          row.modelTarget &&
          !ports.queue.sameModelTarget(
            row.modelTarget,
            await ports.repository.modelTarget(sessionId),
          )
        )
          throw new HostDomainRefusalError(
            "QUEUE_ROW_CHANGED",
            "validation",
            false,
            "Queued message model settings changed.",
          );
        const rawAttachments =
          typeof raw === "object" && raw !== null && "attachments" in raw
            ? raw.attachments
            : undefined;
        const attachments = ports.execution.attachmentRefs(rawAttachments);
        const intent =
          row.intent === "plan" || row.intent === "build" || row.intent === "orchestrate"
            ? row.intent
            : "default";
        const rawIntent =
          typeof raw === "object" && raw !== null && "intent" in raw ? raw.intent : undefined;
        if (
          JSON.stringify(attachments.map((file) => [file.id, file.size])) !==
            JSON.stringify(row.attachments.map((file) => [file.id, file.size])) ||
          (command.type !== "compact" && (rawIntent ?? "default") !== intent)
        )
          throw new HostDomainRefusalError(
            "QUEUE_ROW_CHANGED",
            "validation",
            false,
            "Queued message attachments or intent changed.",
          );
        // Only a send can carry the row's note, so a steer or a command of that row is refused.
        const sentNote = command.type === "send" ? command.noteCard : undefined;
        if (cardKey(sentNote, ports.cards.note) !== cardKey(row.noteCard, ports.cards.note))
          throw new HostDomainRefusalError(
            "QUEUE_ROW_CHANGED",
            "validation",
            false,
            "Queued message note changed.",
          );
        const sentHandoff = command.type === "send" ? command.handoffCard : undefined;
        if (
          cardKey(sentHandoff, ports.cards.handoff) !==
          cardKey(row.handoffCard, ports.cards.handoff)
        )
          throw new HostDomainRefusalError(
            "QUEUE_ROW_CHANGED",
            "validation",
            false,
            "Queued message handoff changed.",
          );
        const sentInboxCard = command.type === "send" ? command.inboxCard : undefined;
        if (cardKey(sentInboxCard, ports.cards.inbox) !== cardKey(row.inboxCard, ports.cards.inbox))
          throw new HostDomainRefusalError(
            "QUEUE_ROW_CHANGED",
            "validation",
            false,
            "Queued message inbox item changed.",
          );
        checkedRow = JSON.stringify(row);
      }

      // Read-only: the engine holds waiting reports when it commits the rewind. A retry skips this.
      if (
        command.type === "rewind" &&
        !(await accepted()) &&
        !(await ports.queue.onlyReportsWait(sessionId))
      )
        throw new HostDomainRefusalError(
          "COMMAND_BUSY",
          "conflict",
          false,
          "Clear the queued messages before rewinding the conversation.",
        );

      if (command.type === "approve" && (await accepted())) {
        // A repeated approval with the same identity returns the original Host receipt.
        await assertDomainAuthority(context);
        const receipt = await ports.execution.command(command, context);
        await assertDomainAuthority(context);
        return receipt;
      }
      if (command.type === "answer" && !(await accepted())) {
        await assertDomainAuthority(context);
        await ports.execution.validateQuestionAttachments?.(command, context);
        await assertDomainAuthority(context);
      }
      if (
        (command.type === "cancel" || command.type === "stopItem") &&
        !ports.execution.persistenceReady()
      ) {
        // The engine can control its verified current run without claiming a
        // durable receipt. Do not prevent it with adoption or an outer SQL write.
        await assertDomainAuthority(context);
        return ports.execution.command(command, context);
      }
      if (["send", "compact", "contextual"].includes(command.type) && !(await accepted())) {
        await assertDomainAuthority(context);
        await ports.execution.assertHostMayRun(sessionId);
      }
      if (command.type === "send" && ports.execution.isClearCommand(command.text)) {
        if (command.intent === "orchestrate")
          throw new HostDomainRefusalError(
            "COMMAND_INVALID",
            "validation",
            false,
            ports.execution.orchestratedClearRefusal(),
          );
        // A Crew or an agent's tool also uses this service. A queued row never clears: the queue
        // must be empty.
        if (
          !(await fromOwnerDevice()) ||
          marksAppRequest(command) ||
          marksAgentText(command) ||
          (command.draftBlockId !== undefined &&
            (await ports.execution.isAgentDraft(sessionId, command.draftBlockId, command.text)))
        )
          throw new HostDomainRefusalError(
            "COMMAND_INVALID",
            "validation",
            false,
            "An agent cannot clear the conversation.",
          );
        if ((await ports.queue.get(sessionId)).messages.length)
          throw new HostDomainRefusalError(
            "COMMAND_BUSY",
            "conflict",
            false,
            "Stop the current turn and clear queued messages before clearing the conversation.",
          );
        await assertDomainAuthority(context);
        const receipt = await ports.execution.clearConversation(command);
        await assertDomainAuthority(context);
        return receipt;
      }
      if (command.type === "rewind") {
        await assertDomainAuthority(context);
        const receipt = await ports.execution.rewind(command);
        await assertDomainAuthority(context);
        return receipt;
      }
      // Utility generation can wait for a provider; never hold an SQL transaction
      // across that wait. The engine atomically records its title and receipt.
      if (command.type === "regenerateTitle") {
        await assertDomainAuthority(context);
        const receipt = await ports.execution.command(command, context);
        await assertDomainAuthority(context);
        return receipt;
      }
      // Git prepares a contextual conversation's folder before the writer is taken, so no outer
      // transaction may hold it. The engine commits the conversation and its receipt atomically.
      const transaction = <T>(work: () => Promise<T>) =>
        command.type === "contextual"
          ? work()
          : ports.repository.transaction(
              work,
              command.type === "create" ? undefined : command.sessionId,
            );
      let early: Early | undefined;
      const dispatch = () =>
        transaction(async () => {
          await assertDomainAuthority(context);
          // Here, so that nothing can take the conversation over between this check and the write.
          await refuseOwnedChat();
          // Fence the exact row again inside the receipt transaction so concurrent
          // edits cannot change it.
          const previous =
            queued || command.type === "send" || command.type === "cancel"
              ? await ports.repository.receiptStatus(command.commandId, { admit: true })
              : undefined;
          if (queued && !previous) {
            const fenced = await ports.queue.assertSend(
              sessionId,
              queued.id,
              queued.clientId,
              queued.revision,
              command.type === "steer" || queued.selected === true,
              queueAuthority!,
            );
            // A steer is not fenced by the revision, so its row must be the one checked above.
            if (
              command.type === "steer" &&
              JSON.stringify(fenced.messages.find((entry) => entry.id === queued.id)) !== checkedRow
            )
              throw new HostDomainRefusalError(
                "QUEUE_ROW_CHANGED",
                "validation",
                false,
                "Queued message content changed.",
              );
          }
          // A steer parks as a queue row (or marks the row it names) inside the engine's
          // own transaction: the Host promotes it, so no claim or delivery wait is left here.
          // Crews and management tools use this service too: only a paired device's text can be
          // the owner's, and a queued row keeps its own author whoever sends it. A retry of an
          // accepted send finds no row and returns its receipt.
          const ownerDevice = await fromOwnerDevice();
          const row =
            queued && !previous ? await ports.queue.rowSource(sessionId, queued.id) : undefined;
          // The sender's mark, or an agent's draft sent unchanged: text that the owner changed is
          // theirs. A retry finds no draft to compare. It gets the stored receipt, and an owner
          // directive was saved together with that, so it never acts as the owner's again.
          const marked =
            marksAgentText(command) ||
            (command.type === "send" &&
              command.draftBlockId !== undefined &&
              (!!previous ||
                (await ports.execution.isAgentDraft(
                  sessionId,
                  command.draftBlockId,
                  command.text,
                ))));
          const agentText = !ownerDevice || marked || (!!queued && !row?.owner);
          const receipt = await ports.execution.command(command, context, {
            agentText,
            ...(row?.author ? { author: row.author } : {}),
            ...(early === undefined ? {} : { early }),
          });
          // These are one admission unit with the receipt; cancellation must not
          // strand a consumed message or skip its accepted owner directive.
          if (
            queued &&
            command.type !== "steer" &&
            (await ports.queue.get(sessionId)).messages.some((row) => row.id === queued.id)
          )
            await ports.queue.consumed(
              sessionId,
              queued.id,
              ...(queued.claimToken ? [queued.claimToken] : []),
            );
          // Only a new message that the owner sent from their device ends their pause: never a
          // retry of an accepted one, one the app sent by itself, or an agent's or a Crew's.
          if (command.type === "send" && !previous && ownerDevice && !marked && !command.automatic)
            await ports.queue.resumeReports(sessionId);
          // The turn may have ended well just before this Stop and released held reports. A retry
          // changes nothing: the owner may have written since.
          if (command.type === "cancel" && !previous && ownerDevice)
            await ports.queue.holdReports(sessionId);
          if (!agentText) await ports.crews.ownerDirective(command);
          return receipt;
        });
      await assertDomainAuthority(context);
      if (command.type === "create") {
        // A refused create leaves no worktree. The transaction checks both again.
        await refuseOwnedChat();
        early = await ports.execution.prepareCreate(command);
      }
      const receipt = await dispatch();
      if (["send", "steer", "compact", "contextual", "shell"].includes(command.type))
        await ports.repository.touchWorkspace(sessionId);
      if (command.type === "usageLimit") ports.queue.kick(sessionId);
      await assertDomainAuthority(context);
      return receipt;
    },
  };
}
