/** Shared wire boundary for prepared work. Semantic intent is interpreted by the
 * companion; this rejects malformed payloads without truncating their meaning. */
export function isVoiceWorkText(value: unknown): value is string {
  return (
    typeof value === "string" &&
    !!value.trim() &&
    value.length <= 16_000 &&
    // eslint-disable-next-line no-control-regex -- Reject C0 controls except tabs and line breaks.
    !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value)
  );
}

export function voiceWorkText(value: unknown): string {
  if (!isVoiceWorkText(value))
    throw new Error("The voice work brief is empty or invalid. Please try again.");
  return value.trim();
}
