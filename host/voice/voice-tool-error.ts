export type VoiceToolErrorCode =
  | "VOICE_TOOL_UNKNOWN"
  | "VOICE_TOOL_INVALID_PARAMS"
  | "DESKTOP_RELAY_TIMEOUT"
  | "DESKTOP_RELAY_BUSY"
  | "GOAL_MISSING"
  | "INTENT_REFUSED";

/**
 * A voice tool failure with a stable code. `preEffect` is true when nothing happened yet, so the
 * caller may retry or rephrase without checking state first.
 */
export class VoiceToolError extends Error {
  constructor(
    readonly code: VoiceToolErrorCode,
    message: string,
    readonly preEffect: boolean,
  ) {
    super(message);
    this.name = "VoiceToolError";
  }
}

/**
 * The text a client sees for a failure that is known to have changed nothing: the error did not
 * reach the effect (`preEffect`) or the action only reads. The bracketed code lets the voice
 * runtime report `failed` instead of `uncertain`; any other failure keeps its plain message.
 */
export function voiceToolFailureText(error: unknown, readOnly: boolean): string | undefined {
  return error instanceof VoiceToolError && (error.preEffect || readOnly)
    ? `[${error.code}] ${error.message}`
    : undefined;
}
