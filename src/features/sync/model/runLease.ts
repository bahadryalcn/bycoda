/**
 * The Host runs every turn, so there is no desktop run lease any more. What remains is the
 * `LEASE_HELD` refusal a shared-queue lease request can still answer, and its expiry.
 */
/** A queue lease ends this long after its last heartbeat. */
export const RUN_LEASE_TTL_MS = 90_000;

export const RUN_LEASE_HELD = "LEASE_HELD";

const HELD = new RegExp(`(^|[^A-Z_])${RUN_LEASE_HELD}\\b`);

/** A refusal, however it arrived (an error object, or the host's text after the wire). */
export function isLeaseHeld(failure: unknown): boolean {
  const text =
    typeof failure === "string"
      ? failure
      : failure instanceof Error
        ? failure.message
        : failure === undefined || failure === null
          ? ""
          : String(failure);
  return HELD.test(text);
}
