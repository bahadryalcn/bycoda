import { t } from "../../../../../shared/i18n";
import { projectKey } from "../../../../../shared/lib/paths";
import {
  loadProjectChatBackgroundSettings,
  subscribeProjectChatBackground,
} from "../../../../projects/public/projectChatBackground";
import {
  loadChatBackgroundPath,
  subscribeChatBackgroundPath,
  subscribeThemeStorage,
} from "../../../model/appearance";
import { captureAppearanceSnapshot } from "../../../model/appearanceSnapshot";
import { designIsCurrent, type DesignDraft } from "../../../model/designs";
import { removeAppliedDesign } from "../../../runtime/savedDesigns";
import type { AppearanceSettings } from "../../useAppearanceSettings";

export function subscribeSelection(listener: () => void) {
  const releases = [
    subscribeChatBackgroundPath(listener),
    subscribeThemeStorage(listener),
    subscribeProjectChatBackground(listener),
  ];
  return () => releases.forEach((release) => release());
}

/** What the app or a project shows now, as one comparable value. */
export function readSelection(project?: string): string {
  if (project) return JSON.stringify(loadProjectChatBackgroundSettings(projectKey(project)));
  const { image, motion, live } = captureAppearanceSnapshot();
  return JSON.stringify({ path: loadChatBackgroundPath(), image, motion, live });
}

/** Takes a design off, unless something else has replaced it since the owner was asked. */
export async function removeCurrentDesign(
  appearance: AppearanceSettings,
  design: DesignDraft,
  project?: string,
) {
  if (!designIsCurrent(design, JSON.parse(readSelection(project)), !!project))
    throw new Error(t("Another design is in use now. Nothing was removed."));
  await removeAppliedDesign(appearance, design, project);
}
