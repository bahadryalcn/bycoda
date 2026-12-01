import { createHash } from "node:crypto";
import type { Block, Session } from "../../src/features/sessions/model/session";
import { readAppCommand } from "../../src/features/sessions/model/appCommands";
import { t } from "../../src/shared/i18n/core";
import { truncateGraphemes } from "../../src/shared/lib/text/truncate";
import {
  parseWorkDraft,
  type WorkComposeResult,
  type WorkDraft,
} from "../../src/shared/model/host-contracts/work-draft";
import { HostDomainRefusalError } from "../domains/context";
import type { OwnerMessage } from "./owner-message";
import { isProjectlessScope } from "./projectless-scope";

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
 * Creates the task and returns the rows to add: the typed message and its result. No turn starts.
 * The caller saves the rows and the command's receipt in the same transaction, and the task keeps
 * the same id on every attempt, so a lost reply, a retry or a restart makes one task.
 */
export async function runOwnerTask(
  compose: (draft: WorkDraft) => Promise<WorkComposeResult>,
  input: {
    session: TaskSession;
    projectId: string;
    message: OwnerMessage;
    /** The row id of the message: the command's id, which the sending client waits for. */
    blockId: string;
    request: string;
  },
): Promise<Block[]> {
  if (isProjectlessScope(input.projectId))
    throw refusal(t("/task needs a project. Open the chat in a project and try again."));
  const draft = ownerTaskDraft(input.session, input.projectId, input.message.id, input.request);
  await compose(draft);
  return [
    { id: input.blockId, role: "user", text: input.message.text },
    {
      id: `${input.blockId}:task`,
      role: "system",
      notice: "info",
      text: t("Task created: {p0}", { p0: draft.title ?? "" }),
    },
  ];
}
