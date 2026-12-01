import { useState, type RefObject } from "react";
import { t } from "../../../shared/i18n";
import { openAutomationProposal } from "../../automations/public/proposal";
import type { Attachment, ComposerTurnOptions, Session } from "../../sessions";
import { readAppCommand } from "../../sessions/public/appCommands";
import { createSessionTask, type SessionTaskResult } from "../../tasks/public/taskCreation";
import { openWorkBoardAt } from "../../tasks/public/workBoard";
import { presentRemoteError } from "../model/remoteFailure";
import { keepUnsentAsDraft } from "../model/sendBudgetGate";

type TaskNotice = {
  /** New for every notice: closing one never hides a later one with the same text. */
  id: string;
  text: string;
  tone: "success" | "info" | "warning";
  detail?: string;
  retry?: () => void;
  /** Shows the existing task on the Work board. */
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
    { onSendRejected, createNew }: { onSendRejected?: () => boolean; createNew?: boolean } = {},
  ) => {
    setTaskNotice(undefined);
    const another = () => createTask(target, text, request, { createNew: true });
    void createSessionTask(target, request, { earlierId: shellId, createNew }).then(
      (result) => {
        if (result.kind === "ask") {
          if (!alive.current) return keepUnsentAsDraft(shellId, { text, attachments: [] });
          return notify({
            tone: "warning",
            text:
              result.reason === "deleted"
                ? t("This message’s earlier task was deleted. No new task was created.")
                : t(
                    "This message may already have created a task. Check your tasks before you create a new one.",
                  ),
            // Newer text can own the composer. Then the notice keeps the request.
            detail: onSendRejected?.() ? undefined : text,
            createNew: another,
          });
        }
        if (!alive.current) return;
        if (result.kind === "created")
          return notify({
            tone: "success",
            text: t("Task created: {p0}", { p0: result.title }),
          });
        notify({
          tone: "info",
          text: t("This task already exists"),
          detail: result.title,
          open: () => openTask(result),
          createNew: another,
        });
      },
      (error: unknown) => {
        if (!alive.current) return keepUnsentAsDraft(shellId, { text, attachments: [] });
        const reason = presentRemoteError(error, { explicit: true });
        const returned = !!onSendRejected?.();
        notify({
          tone: "warning",
          text: t("Couldn’t create the task."),
          detail: returned ? reason : `${reason}\n\n${text}`,
          // A retry never asks for a new id, so it cannot create a second task.
          ...(returned ? {} : { retry: () => createTask(target, text, request) }),
        });
      },
    );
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
    if (command.name === "task") {
      createTask(session, text, command.request, { onSendRejected: options?.onSendRejected });
      return true;
    }
    // Opening a proposal sends nothing, so the composer keeps the draft either way.
    return openAutomationProposal(session, command.request)
      ? false
      : refuse(t("Finish or cancel the open automation proposal first."));
  };

  return {
    runAppCommand,
    taskNotice,
    dismissTaskNotice: () => setTaskNotice(undefined),
  };
}
