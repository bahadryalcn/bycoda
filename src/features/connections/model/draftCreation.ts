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

/** Marks a draft whose model is already chosen, so the machine's defaults leave it alone. */
export function draftSeededKey(environmentId: string, shellId: string, projectCwd: string): string {
  return `bycoda.remoteDraftSeeded:${environmentId}:${shellId}:${projectCwd}`;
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
