/** Fixed causes the assistant can name. Never derived from page or provider text. */
export type WebResearchErrorCode =
  | "invalid_input"
  | "authority_revoked"
  | "blocked_address"
  | "page_not_found"
  | "access_refused"
  | "page_unavailable"
  | "unsupported_content"
  | "too_large"
  | "timeout"
  | "not_signed_in"
  | "sign_in_refused"
  | "provider_unavailable";

/**
 * Failure of `web.search` or `web.read`. Both only read, so nothing ran (`preEffect`). Messages are
 * fixed text: no URL, query, credential, page or provider text.
 */
export class WebResearchToolError extends Error {
  readonly preEffect = true;

  constructor(
    readonly code: WebResearchErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "WebResearchToolError";
  }
}

export const authorityRevoked = () =>
  new WebResearchToolError("authority_revoked", "Web research authority was revoked.");

/** Settles with `work`, or rejects with the signal's reason as soon as it aborts. */
export async function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  let onAbort: (() => void) | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_resolve, reject) => {
        onAbort = () => reject(signal.reason);
        if (signal.aborted) onAbort();
        else signal.addEventListener("abort", onAbort, { once: true });
      }),
    ]);
  } finally {
    if (onAbort) signal.removeEventListener("abort", onAbort);
  }
}
