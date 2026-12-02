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
import { subscribeWorkingIndicator } from "../../../model/workingIndicator";
import { subscribeLiveBackground } from "../../../model/liveBackground";
import { subscribeDecorativeMotion } from "../../../model/decorativeMotion";
import {
  subscribeCrewGrowthEnabled,
  subscribeCrewSceneEnabled,
  subscribeCrewTheme,
  subscribeTabAnimationsEnabled,
} from "../../../model/settings";
import type { AppearanceSettings } from "../../useAppearanceSettings";

export function subscribeSelection(listener: () => void) {
  const releases = [
    subscribeChatBackgroundPath(listener),
    subscribeThemeStorage(listener),
    subscribeProjectChatBackground(listener),
    subscribeWorkingIndicator(listener),
    subscribeLiveBackground(listener),
    subscribeDecorativeMotion(listener),
    subscribeCrewSceneEnabled(listener),
    subscribeCrewTheme(listener),
    subscribeCrewGrowthEnabled(listener),
    subscribeTabAnimationsEnabled(listener),
  ];
  return () => releases.forEach((release) => release());
}

/** What the app or a project shows now, as one comparable value. */
export function readSelection(project?: string): string {
  if (project) return JSON.stringify(loadProjectChatBackgroundSettings(projectKey(project)));
  const { image, motion, live, working } = captureAppearanceSnapshot();
  return JSON.stringify({ path: loadChatBackgroundPath(), image, motion, live, working });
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
