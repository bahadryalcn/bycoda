import { createHash } from "node:crypto";
import type { Block, Session } from "../../src/features/sessions/model/session";
import { readAppCommand } from "../../src/features/sessions/model/appCommands";
import { readCrewCommand } from "../../src/features/sessions/model/workCommands";
import { t } from "../../src/shared/i18n/core";
import { truncateGraphemes } from "../../src/shared/lib/text/truncate";
import {
  parseWorkDraft,
  type WorkComposeResult,
  type WorkDraft,
} from "../../src/shared/model/host-contracts/work-draft";
import { HostDomainRefusalError } from "../domains/context";
import { isProjectlessScope } from "./projectless-scope";

/**
 * Creates Work. The Host sets it only after its tasks have started: `/task` runs while the engine
 * holds the writer, which that start also needs, so waiting for it there would never end.
 */
export type ComposeWork = (
  draft: WorkDraft,
  options?: { sameMessage?: boolean },
) => Promise<WorkComposeResult>;

const TITLE_LENGTH = 80;

const refusal = (message: string) =>
  new HostDomainRefusalError("COMMAND_INVALID", "validation", false, message);

/**
 * The request of a `/task` the owner sent, or `undefined` when the message starts a turn. The app
 * runs these commands before it sends; this covers queued rows, steers and other clients. Throws
 * before anything is written when the command cannot run here, so its text is never sent as a
 * prompt. Call it only with the owner's own text.
 */
export function readOwnerTask(
  text: string,
  message: { plan: boolean; attachments: boolean; cards: boolean },
): string | undefined {
  // `owner-crews.ts` starts the crew or explains why not, also for an incomplete command.
  if (readCrewCommand(text)) return undefined;
  const command = readAppCommand(text, {
    plan: message.plan,
    edited: false,
    attachments: message.attachments,
  });
  if (!command) return undefined;
  if ("refusal" in command) throw refusal(command.refusal);
  // Creating an automation needs the owner's review of its proposal, which only the app shows.
  if (command.name === "automation")
    throw refusal(t("Send /automation from the desktop composer, where you review it first."));
  if (message.cards) throw refusal(t("/task does not take attached cards. Remove them first."));
  return command.request;
}

/**
 * Whether the owner's message is a command the Host runs or refuses itself. Such a message never
 * joins a running turn: it stays in the queue, whose ordinary send runs the command.
 */
export function isHeldCommand(
  text: string,
  message: { plan: boolean; attachments: boolean },
): boolean {
  try {
    return readOwnerTask(text, { ...message, cards: false }) !== undefined;
  } catch (error) {
    if (error instanceof HostDomainRefusalError) return true;
    throw error;
  }
}

type TaskSession = Pick<
  Session,
  "id" | "harness" | "model" | "modelSettings" | "runtimeMode" | "providerAccountId"
>;

/** The same to-do task the app's `/task` makes, with an id that a repeated message keeps. */
export function ownerTaskDraft(
  session: TaskSession,
  projectId: string,
  messageId: string,
  request: string,
): WorkDraft {
  const digest = createHash("sha256")
    .update(JSON.stringify([session.id, messageId]))
    .digest("hex")
    .slice(0, 40);
  const line = request.split(/\r?\n/).find((entry) => entry.trim()) ?? request;
  return parseWorkDraft({
    requestId: `message-task-${digest}`,
    request,
    title: truncateGraphemes(line.trim(), TITLE_LENGTH),
    projectIds: [projectId],
    shape: "task",
    when: { kind: "later" },
    execution: {
      harness: session.harness,
      model: session.model,
      modelSettings: session.modelSettings ?? {},
      runtimeMode: session.runtimeMode,
      ...(session.providerAccountId ? { providerAccountId: session.providerAccountId } : {}),
    },
    review: { enabled: true },
    origin: { kind: "session", sessionId: session.id },
  });
}

/**
 * Creates the task and returns the one row to add. No turn starts. It is not a `user` row: those
 * count as turns and reach the next provider in a handoff, where the command could run again.
 * The caller saves the row and the command's receipt in the same transaction, and the task keeps
 * the same id on every attempt, so a lost reply, a retry or a restart makes one task.
 */
export async function runOwnerTask(
  compose: ComposeWork | undefined,
  input: {
    session: TaskSession;
    projectId: string;
    messageId: string;
    /** The command's id, which the sending client waits for. */
    blockId: string;
    request: string;
    attachments?: WorkDraft["attachments"];
  },
): Promise<Block> {
  if (isProjectlessScope(input.projectId))
    throw refusal(t("/task needs a project. Open the chat in a project and try again."));
  // The queue drain matches this text and tries the row again later.
  if (!compose)
    throw new HostDomainRefusalError(
      "COMMAND_BUSY",
      "conflict",
      true,
      "Task startup is in progress. Try /task again in a moment.",
    );
  const draft = ownerTaskDraft(input.session, input.projectId, input.messageId, input.request);
  if (input.attachments?.length) draft.attachments = input.attachments;
  await compose(draft, { sameMessage: true });
  return {
    id: input.blockId,
    role: "system",
    notice: "info",
    text: t("Task created: {p0}", { p0: draft.title ?? "" }),
  };
}
