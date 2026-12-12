import {
  ASSISTANT_MIN_DAILY_TOKEN_BUDGET,
  type AssistantProfilePatch,
} from "../../../shared/model/host-contracts/assistant";

export const ASSISTANT_SETUP_TOKEN_BUDGET = 1_000_000;

/** Offer a usable budget in setup when none (or one below the minimum) is saved. Setup no
 * longer asks for a budget, so a missing one must not block it; Start saves the shown value. */
export function assistantSetupDefaults(profile: AssistantProfilePatch): AssistantProfilePatch {
  return (profile.dailyTokenBudget ?? 0) < ASSISTANT_MIN_DAILY_TOKEN_BUDGET
    ? { ...profile, dailyTokenBudget: ASSISTANT_SETUP_TOKEN_BUDGET }
    : profile;
}

function untouchedAccess(profile: AssistantProfilePatch): boolean {
  return (
    !profile.setupComplete &&
    (profile.autonomy ?? "report") === "report" &&
    !profile.execution &&
    !profile.permissionLevel &&
    (profile.planApproval === undefined || profile.planApproval === "large") &&
    (profile.confirmJobs === undefined || profile.confirmJobs === false) &&
    (profile.allowRoutineQuestions === undefined || profile.allowRoutineQuestions === false)
  );
}

/**
 * Initial profile draft for first setup. Gives an untouched unconfigured profile safe
 * report-only starting defaults without granting execution or resetting pre-configured access.
 */
export function assistantSetupStartingProfile(
  profile: AssistantProfilePatch,
): AssistantProfilePatch {
  const defaults = assistantSetupDefaults(profile);
  if (!untouchedAccess(defaults)) return defaults;
  return {
    ...defaults,
    autonomy: "report",
    planApproval: "always",
    confirmJobs: true,
    allowRoutineQuestions: false,
  };
}

/**
 * A resumed setup draft may predate the central Access page. Only the current Host
 * profile may supply job settings. Existing profiles never rewrite their grants.
 */
export function assistantSetupProfilePatch(
  patch: AssistantProfilePatch,
  { current, voice }: { current: AssistantProfilePatch; voice: boolean },
): AssistantProfilePatch {
  const starting = assistantSetupStartingProfile(current);
  return {
    name: patch.name,
    showTitle: patch.showTitle,
    avatar: patch.avatar,
    addressAs: patch.addressAs,
    language: patch.language,
    ...(current.setupComplete
      ? {}
      : {
          execution: starting.execution,
          autonomy: starting.autonomy,
          allowRoutineQuestions: starting.allowRoutineQuestions,
          confirmJobs: starting.confirmJobs,
          planApproval: starting.planApproval,
        }),
    addressFrequency: patch.addressFrequency,
    tone: patch.tone,
    allowProfanity: patch.allowProfanity,
    persona: patch.persona,
    dailyTokenBudget: patch.dailyTokenBudget,
    perWakeTokenCap: patch.perWakeTokenCap,
    chiefSoftContext: patch.chiefSoftContext,
    chiefHardContext: patch.chiefHardContext,
    workerSoftContext: patch.workerSoftContext,
    workerHardContext: patch.workerHardContext,
    workerCompactPercent: patch.workerCompactPercent,
    workerHandoffPercent: patch.workerHandoffPercent,
    voiceNarration: patch.voiceNarration,
    proactiveSpeech: patch.proactiveSpeech,
    keepAwakeWhileWorking: patch.keepAwakeWhileWorking,
    keepAwakeWhileAway: patch.keepAwakeWhileAway,
    urgentNotificationRepeats: patch.urgentNotificationRepeats,
    urgentNotificationIntervalMinutes: patch.urgentNotificationIntervalMinutes,
    notificationTelegram: patch.notificationTelegram,
    quietStart: patch.quietStart,
    quietEnd: patch.quietEnd,
    stallMinutes: patch.stallMinutes,
    idleMinutes: patch.idleMinutes,
    awayMinutes: patch.awayMinutes,
    chiefWakeLimit: patch.chiefWakeLimit,
    summaryRefreshMessages: patch.summaryRefreshMessages,
    ...(!current.setupComplete && {
      activeStart: patch.activeStart,
      activeEnd: patch.activeEnd,
      nudgeLimit: patch.nudgeLimit,
      enabled: true,
    }),
    notificationPresent: patch.notificationPresent,
    notificationAway: patch.notificationAway,
    notificationDnd: patch.notificationDnd,
    observationTaskDone: patch.observationTaskDone,
    observationTaskNeedsInput: patch.observationTaskNeedsInput,
    setupComplete: true,
    ...(voice ? { voiceSetupComplete: true } : {}),
  };
}
