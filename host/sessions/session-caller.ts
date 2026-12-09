/** The run that started the provider process holding a session token. */
export type SessionCaller = Readonly<{ sessionId: string; runId: string }>;

/**
 * Keyed by the principal object that the Host creates when a request arrives. A copy, or anything
 * a client sends, has no entry. Voice, native and other tokens never have one either.
 */
const callers = new WeakMap<object, SessionCaller>();

export type SessionHubLaunch = Readonly<{
  wiredServers: readonly string[];
  /** Permission mode the provider process was launched with, when it has a native reviewer. */
  launchMode?: string;
  tokenForGroup: (group: "social" | "runtime-logs") => Promise<string | undefined>;
}>;
const hubLaunches = new WeakMap<object, SessionHubLaunch>();

export const recordSessionHubLaunch = (principal: object, launch: SessionHubLaunch) =>
  hubLaunches.set(principal, launch);

export const sessionHubLaunch = (principal: object): SessionHubLaunch | undefined =>
  hubLaunches.get(principal);

/** Only the token lookup calls this. */
export function recordSessionCaller(principal: object, caller: SessionCaller | undefined): void {
  if (caller) callers.set(principal, caller);
}

/**
 * The run that made this request, or `undefined` if that is not certain. A process that a later
 * run uses again still counts for the run that started it. Agents inside one process share its
 * token, so they count as the run that started the process.
 */
export const sessionCaller = (principal: object): SessionCaller | undefined =>
  callers.get(principal);
