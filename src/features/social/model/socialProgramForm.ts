import { dateTimeFormat, t } from "../../../shared/i18n";
import type { ProgramConfig, SocialProgram } from "./socialProgram";

/** The translated name of an approval step; an unknown step shows its id. */
export function programStepLabel(step: string): string {
  switch (step) {
    case "text":
      return t("Text");
    case "image":
      return t("Image");
    case "adaptation":
      return t("Platform adaptation");
    case "schedule":
      return t("Schedule");
    case "publish":
      return t("Final publication");
    default:
      return step;
  }
}

/** `datetime-local` value for an epoch timestamp in the device time zone. */
export const localDateTimeInput = (at: number) => {
  const d = new Date(at);
  return new Date(at - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
};

/** Editable configuration of a stored program (identity and runtime state removed). */
export function programConfigFromProgram(program: SocialProgram): ProgramConfig {
  const {
    id: _,
    revision: __,
    enabled: ___,
    cancelled: ____,
    reason: _____,
    createdAt: ______,
    updatedAt: _______,
    executorId: ________,
    generationCount: _________,
    imageGenerationCount: __________,
    generationDay: ___________,
    dailyGenerationCount: ____________,
    nextSequence: _____________,
    nextAt: ______________,
    authorization: _______________,
    ...config
  } = program;
  return config;
}

export function formatScheduledDate(locale: string, timeZone: string, at: number): string {
  return dateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short", timeZone }).format(at);
}
