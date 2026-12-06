import { randomUUID } from "node:crypto";
import { uptime } from "node:os";
import { resolve } from "node:path";
import type { HostStore } from "../store";
import type { ShellPhysicalIdentity } from "../../src/features/sessions/model/shellRun";
const PREFIX = "shell-physical-owner.v1:";
const INSTANCE = randomUUID();
const held = new Set<string>();
type Owner = {
  id: string;
  instance: string;
  cwd: string;
  kind: "task" | "session";
  ownerId: string;
  command: string;
  failure?: string;
  physicalIdentity?: ShellPhysicalIdentity;
  workspaceActivityId?: string;
  /** Wall-clock time of the reservation; proves a row without a process identity predates a reboot. */
  reservedAt?: number;
};
const canonical = (cwd: string) =>
  process.platform === "win32" ? resolve(cwd).toLowerCase() : resolve(cwd);
async function rows(store: HostStore): Promise<Owner[]> {
  return (
    await store.db.prepare("SELECT value FROM metadata WHERE key GLOB ?").all(`${PREFIX}*`)
  ).map((row) => {
    const value = JSON.parse(String(row.value)) as Owner;
    if (
      !value?.id ||
      !value.instance ||
      !value.cwd ||
      !value.ownerId ||
      !["task", "session"].includes(value.kind)
    )
      throw new Error("Shell physical ownership cannot be verified.");
    return value;
  });
}
/** An earlier Host's row may have outlived its command since startup; recheck before it blocks. */
async function rowsAfterRecheck(
  store: HostStore,
  matches: (owner: Owner) => boolean,
): Promise<Owner[]> {
  const current = (await rows(store)).filter(matches);
  if (!current.some((owner) => owner.instance !== INSTANCE && !held.has(owner.id))) return current;
  await reconcileShellOwnership(store);
  return (await rows(store)).filter(matches);
}
export async function assertShellOwnershipAvailable(store: HostStore, cwd: string): Promise<void> {
  const original = (
    await rowsAfterRecheck(
      store,
      (owner) =>
        owner.cwd === canonical(cwd) &&
        Boolean(owner.failure || held.has(owner.id) || owner.instance !== INSTANCE),
    )
  )[0];
  if (original)
    throw new Error(
      `Command tree retirement is unverified (${original.kind} ${original.ownerId}, operation ${original.id}). Inspect Host diagnostics before retrying.`,
    );
}
/** A process id names a running process; EPERM means it runs under another user. */
function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Retires the ownership rows of earlier Host processes whose command tree is proven gone,
 * because it started before this boot or none of its recorded processes (the command, its
 * process group, its termination helper, its Host) still runs. A row without a recorded
 * process identity is retired only when it was reserved before this boot. Any other row,
 * or one whose process may still run, keeps blocking. Runs at Host startup and again
 * whenever such a row is about to block, since a command can outlive a crashed Host.
 */
export async function reconcileShellOwnership(
  store: HostStore,
  alive: (pid: number) => boolean = processAlive,
  bootedAt = Date.now() - uptime() * 1000,
): Promise<number> {
  let retired = 0;
  const entries = await store.db
    .prepare("SELECT key, value FROM metadata WHERE key GLOB ?")
    .all(`${PREFIX}*`);
  for (const entry of entries) {
    let owner: Owner;
    try {
      owner = JSON.parse(String(entry.value)) as Owner;
    } catch {
      continue;
    }
    if (!owner?.id || owner.instance === INSTANCE || held.has(owner.id)) continue;
    const identity = owner.physicalIdentity;
    if (!identity) {
      // The Host stopped between reservation and spawn observation: only a reboot proves it gone.
      if (!(typeof owner.reservedAt === "number" && owner.reservedAt < bootedAt)) continue;
      const removed = await store.db
        .prepare("DELETE FROM metadata WHERE key=? AND value=?")
        .run(String(entry.key), String(entry.value));
      retired += Number(removed.changes);
      continue;
    }
    const processes = [
      identity.pid,
      process.platform === "win32" ? undefined : -identity.pid,
      identity.helperPid,
      identity.hostPid === process.pid ? undefined : identity.hostPid,
    ].filter((pid): pid is number => typeof pid === "number" && pid !== 0);
    const beforeBoot = identity.spawnObservedAt < bootedAt;
    if (!beforeBoot && processes.some((pid) => alive(pid))) continue;
    const removed = await store.db
      .prepare("DELETE FROM metadata WHERE key=? AND value=?")
      .run(String(entry.key), String(entry.value));
    retired += Number(removed.changes);
  }
  return retired;
}
export async function hasShellPhysicalOwner(
  store: HostStore,
  kind: Owner["kind"],
  ownerId: string,
): Promise<boolean> {
  return (
    (await rowsAfterRecheck(store, (owner) => owner.kind === kind && owner.ownerId === ownerId))
      .length > 0
  );
}
/** Persist before spawn. Unknown owners survive task edits, deletion and Host restart. */
export async function reserveShellOwnership(
  store: HostStore,
  cwd: string,
  kind: Owner["kind"],
  ownerId: string,
  command: string,
  workspaceActivityId?: string,
) {
  let owner: Owner = {
    id: randomUUID(),
    instance: INSTANCE,
    cwd: canonical(cwd),
    kind,
    ownerId,
    command,
    ...(workspaceActivityId ? { workspaceActivityId } : {}),
    reservedAt: Date.now(),
  };
  let raw = JSON.stringify(owner);
  await store.transaction(async () => {
    await assertShellOwnershipAvailable(store, cwd);
    await store.db
      .prepare("INSERT INTO metadata(key,value) VALUES (?,?)")
      .run(PREFIX + owner.id, raw);
  });
  return {
    id: owner.id,
    async observe(physicalIdentity: ShellPhysicalIdentity): Promise<void> {
      if (
        owner.physicalIdentity &&
        (owner.physicalIdentity.pid !== physicalIdentity.pid ||
          owner.physicalIdentity.spawnObservedAt !== physicalIdentity.spawnObservedAt)
      )
        throw new Error("The original shell process identity changed.");
      const nextOwner = { ...owner, physicalIdentity };
      const next = JSON.stringify(nextOwner);
      const result = await store.db
        .prepare("UPDATE metadata SET value=? WHERE key=? AND value=?")
        .run(next, PREFIX + owner.id, raw);
      if (result.changes !== 1) {
        held.add(owner.id);
        throw new Error("The original shell ownership record changed.");
      }
      owner = nextOwner;
      raw = next;
    },
    async unknown(message: string): Promise<void> {
      held.add(owner.id);
      const next = JSON.stringify({ ...owner, failure: message });
      const result = await store.db
        .prepare(
          "INSERT INTO metadata(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE metadata.value=?",
        )
        .run(PREFIX + owner.id, next, raw);
      if (result.changes !== 1) throw new Error("The original shell ownership record changed.");
      raw = next;
    },
    async complete(): Promise<void> {
      if (held.has(owner.id)) throw new Error("Command tree retirement remains unverified.");
      try {
        const result = await store.db
          .prepare("DELETE FROM metadata WHERE key=? AND value=?")
          .run(PREFIX + owner.id, raw);
        if (result.changes !== 1) throw new Error("The original shell ownership record changed.");
      } catch (error) {
        held.add(owner.id);
        throw error;
      }
    },
  };
}
