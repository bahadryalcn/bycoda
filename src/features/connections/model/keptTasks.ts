import type { Session } from "../../sessions";
import { readAppCommand } from "../../sessions/public/appCommands";
import { modelDisplayName } from "../../sessions/public/modelDisplayName";
import {
  chatDeletedSince,
  chatDeletionMark,
  copySessionTaskRecords,
} from "../../tasks/public/sessionTaskReceipts";
import { remoteSessionFor } from "./connections";
import type { OptimisticTurn } from "./remoteSessionTypes";
import { hostExecutionProject, hostSessionBinding } from "./sessionExecutionBinding";
import { remoteSessionProject } from "./sessionMachineTarget";
import { isPlainMessage, type UnsentMessage } from "./unsentMessages";
import {
  keepUnsentMessage,
  refreshUnsentMessages,
  removeUnsentMessage,
  unsentMessages,
} from "./unsentMessageStore";

/** A `/task` whose result is not known yet, with what is needed to keep its text. */
export type TaskSend = {
  environmentId: string;
  shellId: string;
  session: Session;
  text: string;
  request: string;
  attachments: OptimisticTurn["attachments"];
  /** Deletions before this send do not count: a tab can start over with the same id. */
  deletions: number;
  /** The owner agreed to lose it and closed its tab. */
  discarded?: true;
};

const running = new Set<TaskSend>();

/** Starts following a `/task`. Returns nothing while the chat's Host is not known. */
export function beginTaskSend(
  session: Session,
  shellId: string,
  text: string,
  request: string,
  attachments: readonly OptimisticTurn["attachments"][number][] = [],
): TaskSend | undefined {
  const project =
    hostExecutionProject({ ...session, id: shellId }) ?? remoteSessionProject(session);
  if (!project) return undefined;
  const send: TaskSend = {
    environmentId: project.environmentId,
    shellId,
    session,
    text,
    request,
    attachments: [...attachments],
    deletions: chatDeletionMark(),
  };
  running.add(send);
  return send;
}

export function endTaskSend(send: TaskSend): void {
  running.delete(send);
}

/** Whether a tab still waits for the result of a `/task`. */
export function hasRunningTask(shellId: string): boolean {
  return [...running].some((send) => send.shellId === shellId && !send.discarded);
}

/** The owner agreed to lose what is unsent in this tab, so a failure keeps nothing. */
export function discardRunningTasks(shellId: string): void {
  for (const send of running) if (send.shellId === shellId) send.discarded = true;
}

/** The request of an unsent message that is only a `/task`. */
export function keptTaskRequest(turn: OptimisticTurn): string | undefined {
  if (!isPlainMessage({ ...turn, attachments: [] })) return undefined;
  const command = readAppCommand(turn.text, {
    plan: false,
    edited: false,
    attachments: turn.attachments.length > 0,
  });
  return command && "name" in command && command.name === "task" ? command.request : undefined;
}

/** The chat this message belongs to now: a tab can get its chat while the task is created. */
function chatOf({ session, shellId }: TaskSend): string {
  if (session.id !== shellId) return session.id;
  const binding = hostSessionBinding(session);
  return (binding?.created ? binding.sessionId : remoteSessionFor(shellId)) ?? shellId;
}

/** The unsent messages with the same request. One in a composer is not among them. */
function keptCopies(send: TaskSend): UnsentMessage[] {
  const chats = new Set([chatOf(send), send.session.id, send.shellId]);
  return [...chats]
    .flatMap((chat) => unsentMessages(send.environmentId, chat))
    .filter(
      ({ turn, returning }) =>
        !returning &&
        keptTaskRequest(turn) === send.request &&
        turn.attachments.length === send.attachments.length &&
        turn.attachments.every((file, index) => file.id === send.attachments[index].id),
    );
}

export const hasKeptTask = (send: TaskSend): boolean => keptCopies(send).length > 0;

/** Reads the list first: another window may have sent or deleted the message. */
export async function isTaskStillKept(send: TaskSend): Promise<boolean> {
  await refreshUnsentMessages();
  return hasKeptTask(send);
}

/**
 * Keeps a `/task` that created nothing with its chat's unsent messages, with the reason. The same
 * request is kept once. Returns false when its chat was deleted or its tab was closed for good.
 */
export function keepTask(send: TaskSend, reason: string, open: boolean): boolean {
  if (send.discarded) return false;
  let chat = chatOf(send);
  if (chatDeletedSince(chat, send.deletions)) {
    // An open tab starts over without its chat. Otherwise the message went with the chat.
    if (!open) return false;
    chat = send.shellId;
  }
  // "Try again" in the chat must find this attempt.
  copySessionTaskRecords(send.session.id, chat);
  const { harness, model } = send.session;
  const turn = keptCopies(send)[0]?.turn ?? {
    commandId: crypto.randomUUID(),
    text: send.text,
    attachments: send.attachments,
    intent: "default" as const,
    startedAt: Date.now(),
    turnModel: { harness, id: model, name: modelDisplayName(model, harness) },
  };
  // It is in the list at once. The store shows a failed save there and tries it again.
  void keepUnsentMessage(send.environmentId, chat, turn, reason).catch((error: unknown) =>
    console.warn("An unsent /task is kept in this window but not saved yet", error),
  );
  return true;
}

/** Removes the unsent copies of a request whose task exists. Returns nothing without a copy. */
export function clearKeptTask(send: TaskSend): Promise<void> | undefined {
  const copies = keptCopies(send);
  if (!copies.length) return undefined;
  return Promise.all(
    copies.map(({ turn }) => removeUnsentMessage(send.environmentId, turn.commandId)),
  ).then(() => undefined);
}
