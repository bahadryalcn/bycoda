import { t } from "../../../../shared/i18n";
import type { WorkState } from "../../../../shared/model/voice-realtime/talkerWork";
import type { WorkStepKind } from "../../../../shared/model/voice-realtime/talkerWorkSteps";

function stepName(step: WorkStepKind): string {
  switch (step) {
    case "screen":
      return t("Screen");
    case "app":
      return t("App");
    case "web":
      return t("Web");
    case "mail":
      return t("Mail");
    case "calendar":
      return t("Calendar");
    case "home":
      return t("Home");
    case "files":
      return t("Files");
    case "sessions":
      return t("Sessions");
    case "tasks":
      return t("Tasks");
    case "notes":
      return t("Notes");
    case "social":
      return t("Social media");
    case "code":
      return t("Project");
    case "device":
      return t("Devices");
  }
}

/** What the assistant is busy with for the owner, without the names of its tools. */
export function talkerWorkText(work: WorkState | undefined): string {
  if (!work) return "";
  return work.step ? t("{p0}: {p1}", { p0: t("Working"), p1: stepName(work.step) }) : t("Working…");
}
