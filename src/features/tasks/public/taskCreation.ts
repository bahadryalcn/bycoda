/** Task creation shared with Crew handoff; execution stays behind Host authority. */
export {
  newTaskDraft,
  saveTask,
  startTask,
  taskMachineFor,
  type BoardTask,
  type TaskDraft,
} from "../model/taskClient";
export { createSessionTask, type SessionTaskResult, type TaskAnswer } from "../model/sessionTask";
export {
  automationDraftFromComposer,
  composerDraftFromAutomation,
  newComposerDraft,
  type WorkComposerDraft,
} from "../model/workComposerDraft";
export { WorkComposerDialog } from "../ui/WorkComposerDialog";
