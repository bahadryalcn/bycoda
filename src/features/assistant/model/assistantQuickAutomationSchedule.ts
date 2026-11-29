import type { AssistantQuickAutomationAction } from "../../../shared/model/assistantQuickAutomation";
import {
  applyTriggers,
  createAutomationTrigger,
  newAutomationDraft,
  type AutomationDraft,
} from "../../automations/public/repeatDraft";

const TRIGGER_ID = "quick-schedule";

/** A quick job's schedule as the main automation trigger control edits it: one Host trigger. */
export function quickAutomationScheduleDraft(
  action: AssistantQuickAutomationAction,
): AutomationDraft {
  const draft: AutomationDraft = {
    ...newAutomationDraft(action.projectId, action.harness, action.model),
    runInBackground: true,
  };
  if (action.scheduleKind === "once") return { ...draft, hostRunAt: action.runAt };
  return applyTriggers(draft, [
    createAutomationTrigger("time", action.scheduleKind, {
      id: TRIGGER_ID,
      scheduleKind: action.scheduleKind,
      minute: action.minute,
      time: action.time,
      dayOfWeek: action.dayOfWeek,
    }),
  ]);
}

/**
 * The edited schedule back on the action. A job always keeps a schedule: removing the only trigger
 * leaves the main automation's default recurring one, shown in the field, never a silent gap.
 */
export function withQuickAutomationSchedule(
  action: AssistantQuickAutomationAction,
  draft: AutomationDraft,
): AssistantQuickAutomationAction {
  const { runAt: _, ...rest } = action;
  if (draft.hostRunAt !== undefined)
    return { ...rest, scheduleKind: "once", runAt: draft.hostRunAt };
  const trigger = draft.triggers.find((item) => item.kind === "time");
  const schedule = trigger ?? newAutomationDraft(action.projectId, action.harness, action.model);
  return {
    ...rest,
    scheduleKind: schedule.scheduleKind,
    minute: schedule.minute,
    time: schedule.time,
    dayOfWeek: schedule.dayOfWeek,
  };
}
