import { t } from "../../../shared/i18n/core";
import { TurnNotReadyError } from "./types";

/**
 * The message may only go to the provider session it was checked against, and that one is gone.
 * Throw it only before the message was written, so the caller may keep the message.
 */
export class ProviderSessionChangedError extends TurnNotReadyError {
  /** `detail`: the provider's own words. Notices lead with the first line and fold the rest. */
  constructor(
    message = t("This subagent belongs to an earlier provider session and cannot be reached."),
    detail?: string,
  ) {
    super(detail ? `${message}\n${detail}` : message);
    this.name = "ProviderSessionChangedError";
  }
}

/** `actual` is the session that would get the message; undefined when a new one would start. */
export function requireProviderSession(
  required: string | undefined,
  actual: string | undefined,
): void {
  if (required !== undefined && required !== actual) throw new ProviderSessionChangedError();
}
