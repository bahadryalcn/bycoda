import { useState, type RefObject } from "react";
import { t } from "../../../shared/i18n";
import { openAutomationProposal } from "../../automations/public/proposal";
import type { Attachment, ComposerTurnOptions, Session } from "../../sessions";
import { readAppCommand } from "../../sessions/public/appCommands";
import {
  createSessionTask,
  type SessionTaskResult,
  type TaskAnswer,
} from "../../tasks/public/taskCreation";
import { openWorkBoardAt } from "../../tasks/public/workBoard";
import {
  beginTaskSend,
  clearKeptTask,
  endTaskSend,
  hasKeptTask,
  isTaskStillKept,
  keepTask,
  keptTaskRequest,
} from "../model/keptTasks";
import { presentRemoteError } from "../model/remoteFailure";
import type { OptimisticTurn } from "../model/remoteSessionTypes";

type TaskNotice = {
  /** New for every notice: closing one never hides a later one with the same text. */
  id: string;
  text: string;
  tone: "success" | "info" | "warning";
  createdTask?: { machineId: string; taskId: string };
  detail?: string;
  retry?: () => void;
  /** Shows the task on the Work board. */
  open?: () => void;
  /** The owner's choice to create another task. */
  createNew?: () => void;
};

function openTask({ machineId, taskId }: Extract<SessionTaskResult, { taskId: string }>) {
  const target = { source: "all" as const, task: { machineId, taskId } };
  openWorkBoardAt(target);
}

/** Runs `/task` and `/automation` in the app. No turn starts, so a running turn is no obstacle. */
export function useAppCommands(input: {
  /** The conversation as the app knows it, with the settings its next turn would use. */
  session: Session;
  shellId: string;
  alive: RefObject<boolean>;
  refuse: (reason: string) => false;
}) {
  const { session, shellId, alive, refuse } = input;
  const [taskNotice, setTaskNotice] = useState<TaskNotice>();
  const notify = (notice: Omit<TaskNotice, "id">) =>
    setTaskNotice({ ...notice, id: crypto.randomUUID() });

  const createTask = (
    target: Session,
    text: string,
    request: string,
    {
      onSendRejected,
      attachments = [],
      createNew,
      fromUnsent,
    }: {
      onSendRejected?: () => boolean;
      attachments?: readonly Attachment[];
      createNew?: TaskAnswer;
      /** "Try again" of an unsent message, which stays in the list until the result is known. */
      fromUnsent?: boolean;
    } = {},
  ): boolean => {
    const send = beginTaskSend(target, shellId, text, request, attachments);
    if (!send) return refuse(t("The host is not connected."));
    setTaskNotice(undefined);
    const another = (answer: TaskAnswer) => () =>
      void createTask(target, text, request, { attachments, createNew: answer });
    /** Nothing was created. Says who has the text now. */
    const keep = (reason: string): "composer" | "list" | "deleted" | "nobody" => {
      // Deleted from the list, here or in another window, while this ran.
      if (fromUnsent && !hasKeptTask(send)) return "deleted";
      if (alive.current && onSendRejected?.()) return "composer";
      return keepTask(send, reason, alive.current) ? "list" : "nobody";
    };
    const attempt = createSessionTask(target, request, {
      earlierId: shellId,
      attachments,
      createNew,
      stillUnsent: fromUnsent ? () => isTaskStillKept(send) : undefined,
      clearUnsent: () => clearKeptTask(send),
    }).then(
      (result) => {
        if (result.kind === "gone") return;
        if (result.kind === "ask") {
          const question =
            result.reason === "deleted"
              ? t("This message’s earlier task was deleted. No new task was created.")
              : t(
                  "This message may already have created a task. Check your tasks before you create a new one.",
                );
          const detail = keep(question) === "nobody" ? text : undefined;
          if (alive.current)
            notify({
              tone: "warning",
              text: question,
              detail,
              createNew: another(result.answer),
            });
          return;
        }
        if (!alive.current) return;
        if (result.kind === "created")
          return notify({
            tone: "success",
            createdTask: { machineId: result.machineId, taskId: result.taskId },
            text: t("Task created: {p0}", { p0: result.title }),
            open: () => openTask(result),
          });
        notify({
          tone: "info",
          text: t("This task already exists"),
          detail: result.title,
          open: () => openTask(result),
          createNew: another(result.answer),
        });
      },
      (error: unknown) => {
        const reason = presentRemoteError(error, { explicit: true });
        const owner = keep(reason);
        // The unsent message shows the same reason, with its own "Try again".
        if (!alive.current || owner === "list") return;
        notify({
          tone: "warning",
          text: t("Couldn’t create the task."),
          detail: owner === "nobody" ? `${reason}\n\n${text}` : reason,
          // A retry never asks for a new id, so it cannot create a second task.
          ...(owner === "nobody"
            ? { retry: () => void createTask(target, text, request, { attachments }) }
            : {}),
        });
      },
    );
    void attempt
      .catch((error: unknown) => console.error("The result of a /task could not be shown", error))
      .finally(() => endTaskSend(send));
    return true;
  };

  /**
   * "Try again" of an unsent message. A `/task` runs here, never as plain text, and finds its
   * earlier attempt. Returns true when the message is one. It stays in the list until its result
   * is known, so the caller must not remove it.
   */
  const retryKeptTask = (turn: OptimisticTurn): boolean => {
    const request = keptTaskRequest(turn);
    if (request === undefined) return false;
    createTask(session, turn.text, request, { attachments: turn.attachments, fromUnsent: true });
    return true;
  };

  /** The result for the composer, or `undefined` when the message is not the app's to handle. */
  const runAppCommand = (
    text: string,
    attachments: readonly Attachment[],
    options: ComposerTurnOptions | undefined,
  ): boolean | undefined => {
    const intent = options?.intent ?? "default";
    if (intent !== "default" && intent !== "plan") return undefined;
    const command = readAppCommand(text, {
      plan: intent === "plan",
      edited: !!options?.resendEdited,
      attachments: attachments.length > 0,
    });
    if (!command) return undefined;
    if ("refusal" in command) return refuse(command.refusal);
    if (command.name === "task")
      return createTask(session, text, command.request, {
        onSendRejected: options?.onSendRejected,
        attachments,
      });
    // Opening a proposal sends nothing, so the composer keeps the draft either way.
    return openAutomationProposal(session, command.request, attachments)
      ? false
      : refuse(t("Finish or cancel the open automation proposal first."));
  };

  return {
    runAppCommand,
    retryKeptTask,
    taskNotice,
    dismissTaskNotice: () => setTaskNotice(undefined),
  };
}
