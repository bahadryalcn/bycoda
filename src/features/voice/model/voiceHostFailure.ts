import { t } from "../../../shared/i18n";

/** Codes of `VoiceToolError` (host/voice/voice-tool-error.ts) the Host sends in brackets for a failure that changed nothing. */
export const HOST_FAILURE_CODE =
  /^(?:Host rejected request:\s*)?\[(VOICE_TOOL_UNKNOWN|VOICE_TOOL_INVALID_PARAMS|DESKTOP_RELAY_TIMEOUT|DESKTOP_RELAY_BUSY|EPIC_MISSING|INTENT_REFUSED)\]\s/;

/** The owner-readable sentence for a Host failure code; undefined when the message carries none. */
export function hostFailureSentence(message: string): string | undefined {
  switch (HOST_FAILURE_CODE.exec(message)?.[1]) {
    case "DESKTOP_RELAY_TIMEOUT":
      return t("The desktop did not respond.");
    case "DESKTOP_RELAY_BUSY":
      return t("The desktop is busy with another request.");
    case "VOICE_TOOL_UNKNOWN":
      return t("That voice action is not available.");
    case "VOICE_TOOL_INVALID_PARAMS":
      return t("The voice action request was not valid.");
    case "EPIC_MISSING":
      return t("That epic no longer exists.");
    case "INTENT_REFUSED":
      return t("The request was not confirmed, so nothing was changed.");
    default:
      return undefined;
  }
}
