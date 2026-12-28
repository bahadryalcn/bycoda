import { createHash } from "node:crypto";
import { z } from "zod";
import type { HostSession } from "../../src/features/connections/model/protocol";
import { startsWithCommand } from "../../src/features/sessions/model/hostWorkModes";
import {
  sessionNeedsInput,
  type SessionMessageAuthor,
} from "../../src/features/sessions/model/session";
import type { RuntimeLogSubjectPrincipal } from "../execution/runtime-log-tools";
import { saveOperatorLimit } from "../operator/operator-limit";
import type { SessionQueues } from "../sessions/session-queue";
import { ownedByOtherWork } from "../sessions/session-owner";
import type { HostStore } from "../store";
import { truncateGraphemes } from "../../src/shared/lib/text/truncate";

const identity = z.string().min(1).max(200);
const fields = {
  requestId: identity,
  sessionId: identity,
};
const schemas = {
  "sessions.message": z.strictObject({
    ...fields,
    text: z
      .string()
      .min(1)
      .max(12_000)
      .refine((value) => !!value.trim()),
    mode: z.enum(["auto", "queue", "steer"]).optional(),
    runId: identity.optional(),
  }),
  "sessions.cancel": z.strictObject({ ...fields, runId: identity }),
};
export type SessionControlAction = keyof typeof schemas;
export const SESSION_CONTROL_TOOLS = {
  "sessions.message": z.toJSONSchema(schemas["sessions.message"], { unrepresentable: "any" }),
  "sessions.cancel": z.toJSONSchema(schemas["sessions.cancel"]),
};
export const isSessionControlAction = (action: string): action is SessionControlAction =>
  Object.hasOwn(schemas, action);
export function describeSessionControlTool(action: string) {
  if (action === "sessions.message")
    return "Send a message to another conversation. auto (default) steers if possible and queues otherwise. queue waits for idle. For a correction to work in progress, use mode steer with the exact runId from sessions.configuration. It never falls back to the queue. The owner is asked if the target has more access or extra folders, or the text starts with a command. Keep requestId when reconciling delivery.";
  if (action === "sessions.cancel")
    return "Request owner approval to stop another conversation's exact current run in the same project. Read sessions.configuration for runId first. Refuses changed runs and conversations owned by tasks, crews or other supervisors. Does not clear drafts or queued messages. Keep requestId for receipt reconciliation.";
  return undefined;
}

/**
 * Whether a coding session's message goes out without asking the owner (owner decision
 * 2026-12-03): the target may have no more access or folders than the sender. That is saved as
 * the message's limit, and every path that gives the message to a provider checks it again, so
 * access the target gains while the message waits does not reach it. A text that looks like a
 * command stays with the owner, although an agent's text never runs as one. So does a sender that
 * other work owns (a task, a crew, a subagent): its own limits are not an access mode.
 */
export async function sessionMessageCovers(
  store: Pick<HostStore, "db">,
  input: Record<string, unknown>,
  source: HostSession,
  session: (id: string) => Promise<HostSession>,
  targetProjectId = source.projectId,
): Promise<boolean> {
  const { sessionId, requestId, text } = input;
  if (typeof sessionId !== "string" || typeof requestId !== "string" || typeof text !== "string")
    return false;
  if (startsWithCommand(text)) return false;
  if (await ownedByOtherWork(store, source)) return false;
  const target = await session(sessionId).catch(() => undefined);
  if (
    !target ||
    target.projectId !== targetProjectId ||
    target.archived ||
    (await ownedByOtherWork(store, target))
  )
    return false;
  return saveOperatorLimit(store, source.session, target.session, requestId);
}

export type SessionControlPorts = {
  session(id: string): Promise<HostSession>;
  messageProject?: { id: string; recheck(): Promise<void> };
  queues: Pick<SessionQueues, "get" | "update">;
  owned(id: string, target: HostSession): Promise<boolean>;
  cancel(target: HostSession, commandId: string, check: () => Promise<void>): Promise<unknown>;
  /**
   * Writes the message into the target's running turn. `not-taken`: certainly not written, so it
   * may be queued. Throws when the Host cannot tell, and the message is never sent again.
   */
  steer(
    target: HostSession,
    message: { id: string; text: string; author: SessionMessageAuthor },
    fallback: boolean,
  ): Promise<"steered" | "not-taken">;
  /** See `HostStore.acceptedProjectId`; a message that still waits in the queue counts too. */
  acceptedProjectId?(projectId: string, commandId: (projectId: string) => string): Promise<string>;
  /** Runs the queue read and write as one database owner. */
  atomic<T>(work: () => Promise<T>): Promise<T>;
  /** The link the owner's apps open that conversation with; none for one they cannot name. */
  link(sessionId: string): Promise<string | undefined>;
};

/**
 * Runs behind the management receipt, after the approval the action needs: a coding session's
 * message within its own access needs none. Never grants future control.
 */
export async function dispatchSessionControl(
  action: SessionControlAction,
  raw: Record<string, unknown>,
  principal: RuntimeLogSubjectPrincipal,
  authorized: () => Promise<boolean>,
  ports: SessionControlPorts,
) {
  const input = schemas[action].parse(raw);
  if (principal.kind === "session" && principal.sessionId === input.sessionId)
    throw new Error("Use the current conversation's own controls.");
  const codingMessage = principal.kind === "session" && action === "sessions.message";
  const message = "text" in input ? input : undefined;
  if (message?.runId && message.mode !== "steer")
    throw new Error("A run-bound message requires steer mode.");
  const messageProject = codingMessage ? ports.messageProject : undefined;
  const check = async () => {
    if (!(await authorized())) throw new Error("Conversation authority revoked.");
    const target = await ports.session(input.sessionId);
    if (
      target.projectId !== (messageProject?.id ?? principal.projectId) ||
      target.session.id !== input.sessionId
    )
      throw new Error("Conversation belongs to another project.");
    if (codingMessage && target.archived) throw new Error("The target conversation is archived.");
    if (
      target.managedBy ||
      target.session.orchestrationLeadId ||
      target.session.inboxAsk ||
      target.session.managedBy ||
      (await ports.owned(input.sessionId, target))
    )
      throw new Error("This conversation requires its existing work owner.");
    if (input.runId !== undefined && (target.status !== "running" || target.runId !== input.runId))
      throw new Error("The exact conversation run changed.");
    if (!(await authorized())) throw new Error("Conversation authority revoked.");
    return target;
  };
  const target = await check();
  const commandIdOf = (projectId: string) =>
    `session_control_${createHash("sha256")
      .update(
        JSON.stringify([
          projectId,
          principal.kind === "session"
            ? ["session", principal.sessionId]
            : ["thread", principal.threadId],
          input.requestId,
          action,
        ]),
      )
      .digest("hex")}`;
  const commandId = commandIdOf(
    (await ports.acceptedProjectId?.(principal.projectId, commandIdOf)) ?? principal.projectId,
  );
  if (action === "sessions.cancel")
    return ports.cancel(target, commandId, async () => {
      await check();
    });

  if (!message) throw new Error("Missing conversation message.");
  const { text, mode = "auto" } = message;
  const sender =
    principal.kind === "session" ? await ports.session(principal.sessionId) : undefined;
  if (sender && sender.projectId !== principal.projectId)
    throw new Error("Conversation belongs to another project.");
  const senderName = truncateGraphemes(sender?.session.title || "", 200);
  const author: SessionMessageAuthor =
    principal.kind === "session"
      ? {
          kind: "conversation",
          id: principal.sessionId,
          name: senderName && senderName.length <= 200 ? senderName : principal.sessionId,
          reason: "message",
          operationId: input.requestId,
        }
      : {
          kind: "assistant-room",
          threadId: principal.threadId,
          name: "Assistant",
          reason: "message",
          operationId: input.requestId,
        };
  const sent = {
    sessionId: input.sessionId,
    messageId: commandId,
    link: await ports.link(input.sessionId),
  };
  const waiting = (queue: { status?: string }) => ({
    delivery: "queued" as const,
    ...sent,
    // What the message waits for, so the sender does not read "queued" as "running now".
    waitsFor:
      queue.status === "paused"
        ? "the owner to resume that conversation's queue"
        : target.status === "running"
          ? "that conversation's current turn to end"
          : "its turn in that conversation's queue",
  });
  if (mode !== "queue") {
    const before = await ports.queues.get(input.sessionId);
    if (before.messages.some((row) => row.id === commandId)) return waiting(before);
    // A turn that waits for the owner's answer takes no message.
    const steerable = target.status === "running" && !sessionNeedsInput(target.session);
    if (steerable) {
      if (messageProject) await messageProject.recheck();
      const live = messageProject || message?.runId ? await check() : target;
      if (message?.runId && sessionNeedsInput(live.session))
        throw new Error("This turn is waiting for the owner. Nothing was delivered.");
      if (
        (await ports.steer(
          message?.runId ? live : target,
          { id: commandId, text, author },
          mode === "auto",
        )) === "steered"
      )
        return { delivery: "steered" as const, ...sent };
    }
    if (mode === "steer")
      throw new Error(
        steerable
          ? "The running turn ended before it could take the message. Nothing was delivered."
          : "That conversation has no running turn that can take a message now. Nothing was delivered.",
      );
  }
  await messageProject?.recheck();
  return ports.atomic(async () => {
    const before = await ports.queues.get(input.sessionId);
    if (before.messages.some((row) => row.id === commandId)) return waiting(before);
    await check();
    // The check may wait, so the queue is read again together with the write.
    const after = await ports.queues.update(input.sessionId, (current) =>
      current.messages.some((row) => row.id === commandId)
        ? undefined
        : {
            ...current,
            status: current.status ?? "active",
            messages: [
              ...current.messages,
              {
                id: commandId,
                text,
                attachments: [],
                author,
                ...(target.authorityGeneration !== undefined
                  ? { authorityGeneration: target.authorityGeneration }
                  : {}),
                modelTarget: {
                  harness: target.session.harness,
                  model: target.session.model,
                  modelSettings: target.session.modelSettings ?? {},
                  ...(target.session.providerAccountId
                    ? { providerAccountId: target.session.providerAccountId }
                    : {}),
                },
              },
            ],
          },
    );
    return waiting(after);
  });
}
