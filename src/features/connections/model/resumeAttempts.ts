const running = new Set<string>();

/**
 * Marks an automatic resume of a chat as running. Returns the call that ends it, or undefined
 * while another one runs.
 */
export function beginResume(viewId: string): (() => void) | undefined {
  if (running.has(viewId)) return undefined;
  running.add(viewId);
  return () => void running.delete(viewId);
}

/** Whether an automatic resume is being sent, so the Resume button must not send another one. */
export function isResuming(viewId: string): boolean {
  return running.has(viewId);
}
