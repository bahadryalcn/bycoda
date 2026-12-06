import { newRequestId } from "../../../shared/lib/id/requestId";

const PREFIX = "bycoda.managedCreate:";

/** Names the creation of one unsent conversation in one folder on one machine. */
export function draftCreationKey(
  environmentId: string,
  shell: { id: string; cwd: string },
): string {
  return `${PREFIX}${environmentId}:${shell.id}:${shell.cwd}`;
}

/** The creation's request id, stored once the Host refused the first one. */
export function draftCreateRequestKey(creationKey: string): string {
  return `${creationKey}:request`;
}

/**
 * Drops the reserved identity of the tab whose bound conversation the Host deleted. Ids are never
 * reused, so the next create from the same tab must reserve a new session id and request id.
 * The stored id may differ from the deleted one: a Host without managed creation assigns its own
 * session id, while the reserved id was still sent as the create's command id.
 */
export function forgetDraftCreation(creationKey: string): void {
  try {
    localStorage.removeItem(creationKey);
    localStorage.removeItem(draftCreateRequestKey(creationKey));
    localStorage.removeItem(`${creationKey}:snapshot`);
  } catch {
    // Without storage there is no stored identity to reuse.
  }
}

/**
 * Gives a conversation that moves to another folder its own create request. A conversation on
 * this computer keeps its id when it moves, and that id is also its first request id. If the
 * Host already refused that request in another folder, sending it again would repeat the refusal.
 */
export function renewDraftCreateRequest(
  environmentId: string,
  shell: { id: string; cwd: string },
): void {
  const ownPrefix = `${PREFIX}${environmentId}:${shell.id}:`;
  for (let index = 0; index < localStorage.length; index += 1) {
    const key = localStorage.key(index);
    if (!key?.startsWith(ownPrefix) || !key.endsWith(":request")) continue;
    localStorage.setItem(
      draftCreateRequestKey(draftCreationKey(environmentId, shell)),
      newRequestId(),
    );
    return;
  }
}
