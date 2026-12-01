import { gitTrustRepository } from "../../../platform/tauri/fs";
import { t } from "../../../shared/i18n/git";
import { confirmGitAction } from "./gitConfirmation";

/** Asks the owner, then trusts this checkout on the machine that holds it. False when declined. */
export async function confirmTrustRepository(cwd: string, onStart?: () => void): Promise<boolean> {
  const confirmed = await confirmGitAction({
    title: t("Trust Git repository at {p0}?", { p0: cwd }),
    message: t("This adds only this path to Git safe.directory."),
    confirmLabel: t("Trust this repository"),
    tone: "normal",
  });
  if (!confirmed) return false;
  onStart?.();
  await gitTrustRepository(cwd);
  return true;
}
