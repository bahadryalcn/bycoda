/**
 * `devices.list` answers before its slowest source and names the missing ones in `errors`. That
 * field and its text stay as they are, because installed clients decode the result strictly.
 */
const PENDING = " device discovery is still running; refresh to include its results.";

export const pendingDiscoveryNotice = (source: string) => `${source}${PENDING}`;

/** The list is incomplete for a moment; nothing failed. */
export const isPendingDiscovery = (error: string) => error.endsWith(PENDING);
