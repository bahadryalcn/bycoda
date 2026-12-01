import type { HostSession } from "../../../features/connections/model/protocol";
import { remoteSessionProject } from "../../../features/connections/model/sessionMachineTarget";
import { DEFAULT_PROVIDER_ACCOUNT_ID } from "../../../features/providers/model/providerAccounts";
import { exhaustedWindowResetAt } from "../../../features/providers/model/rateLimits";
import { loadFreshRateLimits } from "../../../features/providers/model/rateLimitsCache";
import type { Session } from "../../../features/sessions/model/session";
import { readStartedSession } from "./appRequest";

type HostCopy = Pick<HostSession, "session" | "runId">;

/**
 * Names one exact usage limit in the Host's copy of a chat: its model and account, its reset time
 * and the last message before it. Every new message changes it.
 */
export function limitKey(session: Session): string {
  return JSON.stringify([
    session.id,
    session.harness,
    session.model,
    session.providerAccountId ?? DEFAULT_PROVIDER_ACCOUNT_ID,
    session.usageLimit?.resetsAt ?? null,
    session.blocks[session.blocks.length - 1]?.id ?? null,
  ]);
}

/** Reset times that the Host does not have, each for one exact limit. */
const found = new Map<string, number>();
/** When a lookup first saw each exact limit. Only a later reading can describe it. */
const firstSeen = new Map<string, number>();
const keyOf = (host: HostCopy) => JSON.stringify([host.runId ?? null, limitKey(host.session)]);

/** When this exact limit resets, or undefined when that is not certain. */
export function knownResetTime(host: HostCopy): number | undefined {
  const limit = host.session.usageLimit;
  return limit && (limit.resetsAt ?? found.get(keyOf(host)));
}

/**
 * Finds when the chat's current limit on its Host resets. If the Host does not know, it asks the
 * provider for the limited account, but only on this computer: a connected computer has its own
 * accounts. A reading from before a lookup first saw this exact limit, or a reset in the past,
 * does not count. Returns undefined when the time is not certain.
 */
export async function findResetTime(session: Session): Promise<number | undefined> {
  const host = await readStartedSession(session, true);
  if (!host?.session.usageLimit || host.session.usageLimit.recoveryFrom) return undefined;
  const known = knownResetTime(host);
  if (known !== undefined || remoteSessionProject(session)) return known;
  const provider = host.session.harness;
  if (provider !== "claude" && provider !== "codex") return undefined;
  const key = keyOf(host);
  const since = firstSeen.get(key) ?? Date.now();
  firstSeen.set(key, since);
  // Through the shared cache: several sessions hitting the limit at once must not each ask the
  // provider, which rate-limits this request.
  const limits = await loadFreshRateLimits(
    provider,
    host.session.providerAccountId ?? DEFAULT_PROVIDER_ACCOUNT_ID,
    60_000,
  );
  if (limits.status !== "ok" || limits.updatedAt < since) return undefined;
  const resetsAt = exhaustedWindowResetAt(limits);
  if (resetsAt == null || resetsAt <= Date.now()) return undefined;
  firstSeen.delete(key);
  found.set(key, resetsAt);
  return resetsAt;
}
