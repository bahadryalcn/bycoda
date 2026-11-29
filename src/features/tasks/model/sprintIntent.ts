import { t } from "../../../shared/i18n/core";
import type { SprintIntentFailureReason } from "./hostSprints";

/** The row line for a sprint intent the planning Host could not apply. */
export function sprintIntentFailureText(reason: SprintIntentFailureReason): string {
  const why =
    reason === "sprint_missing"
      ? t("The sprint no longer exists")
      : reason === "sprint_closed"
        ? t("The sprint is closed")
        : t("The project is not in this sprint");
  return t("Couldn't add to sprint: {p0}", { p0: why });
}
