/** A refusal raised before anything was written or sent: a retry may give the same answer, but
 * nothing happened on the computer. Every other error leaves the outcome unknown. */
export class DesktopNotDelivered extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
    this.name = "DesktopNotDelivered";
  }
}

/** Runs the checks that precede dispatch and marks their failure as not delivered. */
export async function beforeDispatch<T>(check: () => T | Promise<T>): Promise<T> {
  try {
    return await check();
  } catch (error) {
    throw new DesktopNotDelivered(error);
  }
}
