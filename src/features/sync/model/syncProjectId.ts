import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { SYNC_MAX_ID_LENGTH } from "./syncProtocol";

/** The one spelling of a folder path every desktop computes, whatever OS it
 * runs on: forward slashes, no trailing slash, and lower case for a Windows
 * drive path only (its file system ignores case; others do not). */
export function canonicalHostPath(path: string): string {
  const trimmed = path.replace(/\\/g, "/").replace(/\/+$/, "") || "/";
  return /^[A-Za-z]:\//.test(`${trimmed}/`) ? trimmed.toLowerCase() : trimmed;
}

const PREFIX = "loc:";
const SESSION_PREFIX = "sess:";

function sha256Hex(input: string): string {
  return bytesToHex(sha256(utf8ToBytes(input)));
}

/** Keeps short ids verbatim and shortens longer ones the same way on every computer. */
function compactSyncId(kindPrefix: string, scopePrefix: string, tail: string): string {
  const full = `${scopePrefix}${tail}`;
  if (full.length <= SYNC_MAX_ID_LENGTH) return full;
  const scoped = `${scopePrefix}hash:${sha256Hex(tail)}`;
  if (scoped.length <= SYNC_MAX_ID_LENGTH) return scoped;
  return `${kindPrefix}hash:${sha256Hex(full)}`;
}

/** A synced project is its folder: the host serving the machine it is on, plus its path there. */
export function hostProjectId(hostEnvironmentId: string, path: string): string {
  return compactSyncId(PREFIX, `${PREFIX}${hostEnvironmentId}:`, canonicalHostPath(path));
}

/** What the ids of folders on a desktop without a host of its own start with. */
export function machineProjectIdPrefix(machineId: string): string {
  return `${PREFIX}machine:${machineId}:`;
}

export function machineProjectId(machineId: string, path: string): string {
  return compactSyncId(PREFIX, machineProjectIdPrefix(machineId), canonicalHostPath(path));
}

/** The folder that an id names; nothing for an id that was shortened. */
export function projectIdLocation(
  id: string,
): { machineId?: string; hostEnvironmentId?: string; path: string } | undefined {
  const [, machineId, hostEnvironmentId, path] =
    /^loc:(?:machine:([^:]+)|([^:]+)):(.+)$/s.exec(id) ?? [];
  if (!path || path.startsWith("hash:")) return undefined;
  return machineId ? { machineId, path } : { hostEnvironmentId, path };
}

/**
 * The id this build uses for a project id read from the Host. Earlier builds stored a long folder
 * path as it is inside the rail layout, although no Host accepted a record under such an id.
 */
export function currentProjectId(id: string): string {
  if (id.length <= SYNC_MAX_ID_LENGTH) return id;
  const [, scope, path] = /^loc:((?:machine:)?[^:]+):(.+)$/s.exec(id) ?? [];
  return scope && path ? compactSyncId(PREFIX, `${PREFIX}${scope}:`, path) : id;
}

/** The record in which `machineId` says that two project ids name one folder. */
export function sameFolderId(machineId: string, projectId: string, sameAs: string): string {
  return `same:${sha256Hex([machineId, projectId, sameAs].join("\n"))}`;
}

/** False for ids of the older name-based scheme, which no longer resolve to anything. */
export function isLocationProjectId(id: string): boolean {
  return id.startsWith(PREFIX);
}

/** A synced session record id: owning Host environment id plus Host session id. */
export function hostSessionId(hostEnvironmentId: string, sessionId: string): string {
  return compactSyncId(SESSION_PREFIX, `${SESSION_PREFIX}${hostEnvironmentId}:`, sessionId);
}

export function isSessionSyncId(id: string): boolean {
  return id.startsWith(SESSION_PREFIX);
}

export function folderName(path: string): string {
  return path.replace(/\\/g, "/").replace(/\/+$/, "").split("/").pop() || path;
}
