/** A repeat's trigger as the work composer edits it; exports stay explicit to preserve load isolation. */
export {
  applyTriggers,
  createAutomationTrigger,
  draftFromAutomation,
  newAutomationDraft,
  type Automation,
  type AutomationDraft,
} from "../model/automations";
export { saveHostAutomation } from "../model/hostAutomationClient";
export { GRACE_OPTIONS, RUNS_PER_DAY_OPTIONS } from "../model/automationLimitOptions";
