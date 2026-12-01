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
import { readNoteContext } from "../../../src/features/notes/noteContext";
import { readHandoffCard } from "../../../src/features/sessions/model/handoffCard";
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
  "steer",
  "cancel",
  "stopItem",
  "compact",
  "shell",
  "contextual",
  "rewind",
]);

type Contextual = Extract<SessionCommand, { type: "contextual" }>;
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
    attachments: { id: string; size: number }[];
    modelTarget?: ModelTarget;
  }[];
}
export interface CommandServicePorts<View> {
  repository: {
    receiptStatus(
      commandId: string,
      options?: { admit?: boolean },
    ): Promise<CommandReceipt | null | undefined>;
    transaction<T>(operation: () => Promise<T>): Promise<T>;
    readView(sessionId: string): Promise<View>;
    modelTarget(sessionId: string): Promise<ModelTarget>;
    touchWorkspace(sessionId: string): Promise<unknown>;
  };
  execution: {
    persistenceReady(): boolean;
    /** Existing semantic admission (notes, prompts, accounts, workspace etc.). */
    validateCommand(raw: unknown): void;
    validateQuestionAttachments?(
      command: SessionCommand,
      context: HostDomainContext,
    ): Promise<void>;
    attachmentRefs(raw: unknown): readonly { id: string; size: number }[];
    previewContextual(command: Contextual, view: View): Promise<{ digest: string }>;
    command(command: SessionCommand, context?: HostDomainContext): Promise<CommandReceipt>;
    clearConversation(command: Extract<SessionCommand, { type: "send" }>): Promise<CommandReceipt>;
    rewind(command: Extract<SessionCommand, { type: "rewind" }>): Promise<CommandReceipt>;
    assertHostMayRun(sessionId: string): Promise<void>;
    isClearCommand(text: string): boolean;
  };
  queue: {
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
export function createCommandService<View>(ports: CommandServicePorts<View>) {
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
      // Crew-owned conversations are steered only from Crews, whose service dispatches as `crew:<run>`.
      const crewRefusal =
        CREW_OWNED_COMMANDS.has(command.type) && !context.principalId?.startsWith("crew:")
          ? await ports.crews.managedSessionRefusal(sessionId, command.type)
          : undefined;
      if (crewRefusal)
        throw new HostDomainRefusalError("COMMAND_INVALID", "validation", false, crewRefusal);
      // Admission: an expired id with no receipt is refused before the command runs.
      const accepted = () => ports.repository.receiptStatus(command.commandId, { admit: true });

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
      // A new steer only adds its own row behind the others, so a claim on another row never
      // holds it. The Host itself holds one for as long as it writes the steer before it.
      const addsSteer = command.type === "steer" && !queued;
      if (
        claim &&
        !addsSteer &&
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
      };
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
        const intent = row.intent === "plan" || row.intent === "build" ? row.intent : "default";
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
        if (cardKey(sentNote, readNoteContext) !== cardKey(row.noteCard, readNoteContext))
          throw new HostDomainRefusalError(
            "QUEUE_ROW_CHANGED",
            "validation",
            false,
            "Queued message note changed.",
          );
        const sentHandoff = command.type === "send" ? command.handoffCard : undefined;
        if (cardKey(sentHandoff, readHandoffCard) !== cardKey(row.handoffCard, readHandoffCard))
          throw new HostDomainRefusalError(
            "QUEUE_ROW_CHANGED",
            "validation",
            false,
            "Queued message handoff changed.",
          );
      }

      if (command.type === "rewind" && (await ports.queue.get(sessionId)).messages.length)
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
      const dispatch = () =>
        ports.repository.transaction(async () => {
          await assertDomainAuthority(context);
          // Fence the exact row again inside the receipt transaction so concurrent
          // edits cannot change it.
          const previous = queued
            ? await ports.repository.receiptStatus(command.commandId, { admit: true })
            : undefined;
          if (queued && !previous)
            await ports.queue.assertSend(
              sessionId,
              queued.id,
              queued.clientId,
              queued.revision,
              command.type === "steer" || queued.selected === true,
              queueAuthority!,
            );
          // A steer parks as a queue row (or marks the row it names) inside the engine's
          // own transaction: the Host promotes it, so no claim or delivery wait is left here.
          const receipt = await ports.execution.command(command, context);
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
          await ports.crews.ownerDirective(command);
          return receipt;
        });
      await assertDomainAuthority(context);
      const receipt = await dispatch();
      if (["send", "steer", "compact", "contextual", "shell"].includes(command.type))
        await ports.repository.touchWorkspace(sessionId);
      if (command.type === "usageLimit") ports.queue.kick(sessionId);
      await assertDomainAuthority(context);
      return receipt;
    },
  };
}
