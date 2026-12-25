import { ZodError } from "zod";
import { SmartHomeClientError } from "./ha-client";

export class SmartHomeToolError extends Error {
  readonly code: string;
  /** True only when this request certainly sent no command. */
  readonly preEffect: boolean;
  constructor(code: string, message: string, options?: { preEffect?: boolean; cause?: unknown }) {
    super(message, options?.cause === undefined ? undefined : { cause: options.cause });
    this.name = "SmartHomeToolError";
    this.code = code;
    this.preEffect = options?.preEffect ?? true;
  }
}

/** Gives every failure a stable code and says whether a command may have been sent. */
export function toSmartHomeToolError(error: unknown, preEffect: boolean): SmartHomeToolError {
  if (error instanceof SmartHomeToolError && (preEffect || !error.preEffect)) return error;
  const code =
    error instanceof SmartHomeToolError || error instanceof SmartHomeClientError
      ? error.code
      : error instanceof ZodError
        ? "invalid_arguments"
        : "smart_home_failed";
  const message = error instanceof Error ? error.message : "The smart home request failed.";
  return new SmartHomeToolError(code, message, { preEffect, cause: error });
}
