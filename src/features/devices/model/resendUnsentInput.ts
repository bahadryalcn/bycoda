import { classifyCommandFailure } from "../../connections/public/connections";
import {
  isTimeoutFailure,
  isTransientTransportError,
} from "../../connections/public/remoteFailure";

/** Waits between attempts, about three seconds in all: enough for a dropped connection to be
 * dialed again, short enough that the input still belongs to the screen the user touched. */
export const UNSENT_INPUT_RETRY_MS = [250, 500, 1_000, 1_250];

/** The connection was down and the Host never received the input, so it cannot apply twice. A
 * passed deadline is left out: it already used up the time in which the input was still wanted. */
export function isUnsentInput(cause: unknown): boolean {
  // The capability read that precedes input failed, whatever became of that read.
  if (/\(environment\.describe\)/.test(String(cause))) return isTransientTransportError(cause);
  return (
    classifyCommandFailure(cause) === "not-sent" &&
    isTransientTransportError(cause) &&
    !isTimeoutFailure(cause)
  );
}

/**
 * Sends device input, waiting out a short connection loss. Only a failure that proves the input
 * never left is sent again; one with an unknown outcome is reported at once. `stillWanted` is
 * checked before each further attempt (same device, lease and visible panel).
 */
export async function resendUnsentInput<T>(
  send: () => Promise<T>,
  stillWanted: () => boolean,
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await send();
    } catch (cause) {
      const wait = UNSENT_INPUT_RETRY_MS[attempt];
      if (wait === undefined || !isUnsentInput(cause)) throw cause;
      await new Promise((resolve) => setTimeout(resolve, wait));
      if (!stillWanted()) throw cause;
    }
  }
}
