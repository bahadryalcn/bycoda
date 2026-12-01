import { useState, type RefObject } from "react";
import { t } from "../../../shared/i18n";
import { openAutomationProposal } from "../../automations/public/proposal";
import type { Attachment, ComposerTurnOptions, Session } from "../../sessions";
import { readAppCommand } from "../../sessions/public/appCommands";
import { createSessionTask } from "../../tasks/public/taskCreation";
import { presentRemoteError } from "../model/remoteFailure";
import { keepUnsentAsDraft } from "../model/sendBudgetGate";

type TaskNotice = {
  /** New for every notice: closing one never hides a later one with the same text. */
  id: string;
  text: string;
  detail?: string;
  retry?: () => void;
};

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
    onSendRejected?: () => boolean,
  ) => {
    setTaskNotice(undefined);
    void createSessionTask(target, request).then(
      (task) => {
        if (alive.current) notify({ text: t("Task created: {p0}", { p0: task.title }) });
      },
      (error: unknown) => {
        if (!alive.current) return keepUnsentAsDraft(shellId, { text, attachments: [] });
        const reason = presentRemoteError(error, { explicit: true });
        const failed = t("Couldn’t create the task.");
        if (onSendRejected?.()) notify({ text: failed, detail: reason });
        // Newer text owns the composer, so the notice keeps the request. The same request sent
        // again does not create a second task.
        else
          notify({
            text: failed,
            detail: `${reason}\n\n${text}`,
            retry: () => createTask(target, text, request),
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
      createTask(session, text, command.request, options?.onSendRejected);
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
