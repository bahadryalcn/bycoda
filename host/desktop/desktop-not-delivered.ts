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
    throw error instanceof DesktopNotDelivered ? error : new DesktopNotDelivered(error);
  }
}

/** The owner's Stop and the live approval behind one dispatching call. */
export type DesktopAuthority = { signal?: AbortSignal; authorize?: () => Promise<boolean> };

/** Call right before the step that has the effect: discovery and queues take time. */
export const confirmAuthority = (authority?: DesktopAuthority) =>
  beforeDispatch(async () => {
    authority?.signal?.throwIfAborted();
    if (authority?.authorize && !(await authority.authorize()))
      throw new Error("The desktop approval ended before dispatch.");
    authority?.signal?.throwIfAborted();
  });
