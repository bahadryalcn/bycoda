export type VoiceToolErrorCode =
  | "VOICE_TOOL_UNKNOWN"
  | "VOICE_TOOL_INVALID_PARAMS"
  | "DESKTOP_RELAY_TIMEOUT"
  | "DESKTOP_RELAY_BUSY"
  | "EPIC_MISSING"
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

/** A definitive failure requires a pre-effect refusal or a read-only action. */
export function voiceToolFailure(error: unknown, readOnly: boolean) {
  return error instanceof VoiceToolError && (error.preEffect || readOnly)
    ? voiceToolErrorDetails(error)
    : undefined;
}

/** Retain recovery details while keeping diagnostic metadata out of the spoken message. */
export function voiceToolErrorDetails(error: unknown) {
  const message = error instanceof Error ? error.message.trim() : "";
  const legacy = /^(?:Host rejected request:\s*)?(?:\[([A-Z][A-Z0-9_]{1,63})\]\s*)?/u.exec(message);
  const code =
    error instanceof Error &&
    "code" in error &&
    typeof error.code === "string" &&
    /^[A-Z][A-Z0-9_]{1,63}$/u.test(error.code)
      ? error.code
      : legacy?.[1];
  const requestId =
    error instanceof Error &&
    "requestId" in error &&
    typeof error.requestId === "string" &&
    error.requestId.length <= 300
      ? error.requestId
      : undefined;
  return {
    error:
      message.slice(legacy?.[0].length ?? 0) ||
      "The assistant is unavailable. Check the connection.",
    ...(code ? { code } : {}),
    ...(requestId ? { requestId } : {}),
  };
}
