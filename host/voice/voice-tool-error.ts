import { failureCode, failures, serviceFailureCode, type FailureCode } from "./diagnosis/failures";
import type { z } from "zod";

export type VoiceToolErrorCode = FailureCode;

/** Only the layer that knows delivery may assert preEffect. */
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

/** Only local validators can supply this hint. Keep input values and dynamic keys out of it. */
export class VoiceToolInputError extends VoiceToolError {
  constructor(
    readonly hint: string,
    diagnostic = hint,
  ) {
    super("VOICE_TOOL_INVALID_PARAMS", diagnostic, true);
  }

  /** For fixed-shape schemas only. Zod messages and unrecognized keys can contain private data. */
  static fromIssue(issue: z.core.$ZodIssue, prefix = "") {
    const field = issue.path.join(".") || "input";
    let expected = "expected a value matching the tool schema";
    if (issue.code === "invalid_type") expected = `expected ${issue.expected}`;
    if (issue.code === "too_small") expected = `minimum ${issue.minimum}`;
    if (issue.code === "too_big") expected = `maximum ${issue.maximum}`;
    if (issue.code === "unrecognized_keys") expected = "remove fields outside the schema";
    return new VoiceToolInputError(`${prefix}${field}: ${expected}.`);
  }
}

/** The owner did not approve an address in the call. The check runs before any effect. */
export class AddressReviewError extends VoiceToolError {
  constructor(code: VoiceToolErrorCode) {
    super(code, "The owner did not approve an address in this request.", true);
  }
}

export function voiceToolErrorDetails(error: unknown, readOnly = false, action = "") {
  const detail = error && typeof error === "object" ? (error as Record<string, unknown>) : {};
  const text = (
    typeof error === "string" ? error : typeof detail.message === "string" ? detail.message : ""
  )
    .slice(0, 4096)
    .trim()
    .replace(/^Host rejected request:\s*/u, "");
  const legacy = /^\[([A-Z][A-Z0-9_]{1,63})\]\s*/u.exec(text);
  const raw = detail.code ?? detail.errorCode ?? legacy?.[1];
  // A mail or calendar account error carries its exact cause beside its general code.
  const cause =
    detail.failure && typeof detail.failure === "object"
      ? (detail.failure as { code?: unknown }).code
      : undefined;
  const code =
    (error instanceof VoiceToolInputError ? error.code : undefined) ??
    serviceFailureCode(cause, action) ??
    serviceFailureCode(raw, action) ??
    (detail.name === "ZodError"
      ? "VOICE_TOOL_INVALID_PARAMS"
      : failureCode(typeof raw === "string" ? raw.toUpperCase() : "", text, action));
  const rule = failures[code];
  const effect =
    detail.delivery === "unknown" ||
    detail.delivery === "partial" ||
    detail.delivery === "delivery_uncertain" ||
    detail.delivery === "delivered_unverified"
      ? "unknown"
      : detail.delivery === "delivered" || detail.delivery === "delivered_verified"
        ? "applied"
        : // Checked by shape: every service layer has its own error class with the same flag.
          readOnly || detail.preEffect === true || detail.delivery === "not_delivered"
          ? "none"
          : "unknown";
  const message = text.slice(legacy?.[0].length ?? 0);
  // Preserve only recognized recovery sentences, never arbitrary backend text.
  const recovery =
    /^Request [\w-]{1,64} is unconfirmed\. Read its status before retrying\.$/u.test(message) ||
    message === "This desktop request was interrupted before dispatch." ||
    message === "Voice tool session belongs to another project." ||
    message === "Voice tools require an explicit verified project and session." ||
    message ===
      "Desktop relay is offline. Open the updated bycoda desktop connected to this host." ||
    message === "A verified global assistant thread and supported global operation are required." ||
    message ===
      "This voice tool call already has a disclosure receipt. Inspect its outcome instead of replaying it." ||
    message === "Assistant thread scope changed or belongs to another project." ||
    message === "The reply cannot be read with the current project access.";
  return {
    code,
    error:
      error instanceof VoiceToolInputError && effect === "none"
        ? error.hint
        : recovery
          ? message
          : rule.cause,
    effect,
    next: effect === "none" ? rule.next : "check_status",
    fix: effect === "none" ? rule.fix : "Read the operation status. Do not resend.",
    ...(typeof detail.requestId === "string" && /^[\w.-]{1,300}$/u.test(detail.requestId)
      ? { requestId: detail.requestId }
      : {}),
  } as const;
}

/** Preserve the definitive-only contract of the old IPC prefix. */
export function voiceToolFailure(error: unknown, readOnly: boolean, action = "") {
  const details = voiceToolErrorDetails(error, readOnly, action);
  return details.effect === "none" ? details : undefined;
}

/** Native IPC flattens HTTP errors to strings. Preserve the code and delivery there too. */
export function voiceToolWireFailure(error: unknown, readOnly: boolean, action: string) {
  const details = voiceToolErrorDetails(error, readOnly, action);
  return {
    ...details,
    error: "[voice:" + details.code + ":" + details.effect + "] " + details.error,
    ...(details.effect !== "none" ? { delivery: "unknown" } : {}),
  };
}

/** A desktop refusal can arrive as a settled receipt rather than a thrown exception. */
export function voiceToolResult(value: unknown, action: string): unknown {
  if (
    !action.startsWith("desktop.") ||
    !value ||
    typeof value !== "object" ||
    !("operation" in value)
  )
    return value;
  const op = value.operation;
  if (!op || typeof op !== "object" || !("ok" in op) || op.ok !== false) return value;
  const receipt = op as Record<string, unknown>;
  const details = voiceToolErrorDetails(
    { ...receipt, message: receipt.errorMessage },
    false,
    action,
  );
  return {
    ...value,
    operation: { ...op, errorCode: details.code, errorMessage: details.error },
    failure: details,
  };
}
