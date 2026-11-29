/** The fields needed to authorize a session; transcripts are deliberately absent. */
export type SessionAuthorityIdentity = { projectId: string; provider: string };
export type SessionGrantScope = SessionAuthorityIdentity & {
  sessionId: string;
  environmentId: string;
};
export type AssistantThreadAuthorityResolver = (
  threadId: string,
) => Promise<{ id: string; projectId?: string } | null>;
export type AssistantThreadGrantScope = {
  kind: "assistant-thread";
  threadId: string;
  projectId: string;
  environmentId: string;
};
export type AssistantThreadPrincipal = {
  kind: "assistant-thread";
  threadId: string;
  projectId: string;
  provider: "assistant";
  sessionId?: undefined;
};
export async function assertAssistantThreadScope(
  resolver: AssistantThreadAuthorityResolver | undefined,
  threadId: string,
  projectId: string,
) {
  if (!resolver || !threadId || threadId.length > 200 || !projectId)
    throw new Error("Verified assistant thread identity required.");
  const thread = await resolver(threadId);
  if (
    !thread ||
    thread.id !== threadId ||
    (thread.projectId !== undefined && thread.projectId !== projectId)
  )
    throw new Error("Assistant thread scope changed or belongs to another project.");
}
export function assertAssistantThreadGrantScope(
  expected: unknown,
  current: AssistantThreadGrantScope,
) {
  if (expected === undefined) return;
  if (
    !expected ||
    typeof expected !== "object" ||
    Array.isArray(expected) ||
    Object.keys(expected).length !== 4 ||
    Object.entries(current).some(
      ([key, value]) => (expected as Record<string, unknown>)[key] !== value,
    )
  )
    throw new Error("Assistant thread grant scope changed.");
}

/** Preparation changed while waiting for SQL admission. Keep the grant, but fail closed. */
export class SessionAuthorityUnavailable extends Error {
  constructor() {
    super("Session metadata changed; retry authentication.");
    this.name = "SessionAuthorityUnavailable";
  }
}

/**
 * The caller named a session this machine does not store. Throw it only from an
 * existence check that runs before any effect: the transport then reports the
 * request as not sent instead of an unknown outcome. Clients match the message.
 */
export function sessionNotFound(): HostDomainRefusalError {
  return new HostDomainRefusalError(
    "COMMAND_INVALID",
    "validation",
    false,
    "Session not found on this machine",
  );
}

/** Whether a store read failed because the session does not exist, not for any transient reason. */
export function isSessionNotFound(error: unknown): boolean {
  return error instanceof Error && error.message === sessionNotFound().message;
}

export type SessionAuthorityResolver = {
  /** Checks that the session exists, before reserving the Host SQL owner. */
  prepare(id: string): Promise<void>;
  /** Only fresh, bounded Host SQL checks; never external worker or network I/O. */
  current(id: string): Promise<SessionAuthorityIdentity>;
};

/** Resolves the identity of a session the Host stores; any other id is not found. */
export function createSessionAuthorityResolver(store: HostStore): SessionAuthorityResolver {
  return {
    async prepare(id) {
      if (store.db.ownsScope) throw new SessionAuthorityUnavailable();
      if (await store.sessionAuthority(id)) return;
      throw sessionNotFound();
    },
    async current(id) {
      const host = await store.sessionAuthority(id);
      if (host) return host;
      // Not the typed refusal: this check is also repeated after an effect ran.
      throw new Error("Session not found on this machine");
    },
  };
}

export function assertSessionGrantScope(expected: unknown, current: SessionGrantScope): void {
  if (expected === undefined) return;
  if (
    !expected ||
    typeof expected !== "object" ||
    Array.isArray(expected) ||
    Object.keys(expected).length !== 4 ||
    Object.keys(expected).some((key) => !Object.hasOwn(current, key)) ||
    Object.entries(current).some(
      ([key, value]) => (expected as Record<string, unknown>)[key] !== value,
    )
  )
    throw new Error("Session grant scope changed; reconnect this session explicitly.");
}
import { HostDomainRefusalError } from "../domains/context";
import type { HostStore } from "../store";
