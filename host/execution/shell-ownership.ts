import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { uptime } from "node:os";
import { resolve } from "node:path";
import type { HostStore } from "../store";
import type { ShellPhysicalIdentity } from "../../src/features/sessions/model/shellRun";
import { elapsedSince, monotonicNow } from "../../src/shared/lib/time/timestamps";

const PREFIX = "shell-physical-owner.v1:";
const INSTANCE = randomUUID();
const held = new Set<string>();
const BOOT_CLOCK_SKEW_MS = 60_000;
const RECONCILE_TERMINATION_DEADLINE_MS = 5_000;
const RECONCILE_POLL_INTERVAL_MS = 25;

type LinuxProcessStat = {
  state: string;
  pgrp: number;
  startTicks: string;
};

type Owner = {
  id: string;
  instance: string;
  cwd: string;
  kind: "task" | "session";
  ownerId: string;
  command: string;
  reservedAt?: number;
  bootId?: string;
  processStartTicks?: string;
  failure?: string;
  physicalIdentity?: ShellPhysicalIdentity;
  workspaceActivityId?: string;
};

export type ShellOwnershipReconcilePorts = {
  platform: NodeJS.Platform;
  currentPid: number;
  now: () => number;
  uptimeSeconds: () => number;
  bootId: () => string | undefined;
  readLinuxProcessStat: (pid: number) => LinuxProcessStat | undefined;
  signal: (target: number, sig: NodeJS.Signals | 0) => void;
  taskkill: (
    pid: number,
    deadlineMs: number,
  ) => Promise<{ code: number | null; error?: string; timedOut?: boolean }>;
  wait: (ms: number) => Promise<void>;
  terminationDeadlineMs: number;
};

export type ShellOwnershipReconcileResult = {
  retired: number;
  blocked: number;
  kept: number;
};

const canonical = (cwd: string) =>
  process.platform === "win32" ? resolve(cwd).toLowerCase() : resolve(cwd);

const isValidPid = (pid: unknown): pid is number =>
  typeof pid === "number" && Number.isSafeInteger(pid) && pid > 0;

let cachedBootId: string | null | undefined;
function readLinuxBootId(): string | undefined {
  if (process.platform !== "linux") return undefined;
  if (cachedBootId !== undefined) return cachedBootId ?? undefined;
  try {
    const value = readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
    cachedBootId = value || null;
  } catch {
    cachedBootId = null;
  }
  return cachedBootId ?? undefined;
}

function readLinuxProcessStat(pid: number): LinuxProcessStat | undefined {
  if (process.platform !== "linux" || !isValidPid(pid)) return undefined;
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    const close = stat.lastIndexOf(")");
    if (close < 0) return undefined;
    const fields = stat
      .slice(close + 2)
      .trim()
      .split(/\s+/);
    const state = fields[0];
    const pgrp = Number(fields[2]);
    const startTicks = fields[19];
    if (!state || !Number.isSafeInteger(pgrp) || !startTicks) return undefined;
    return { state, pgrp, startTicks };
  } catch {
    return undefined;
  }
}

function defaultTaskkill(
  pid: number,
  deadlineMs: number,
): Promise<{ code: number | null; error?: string; timedOut?: boolean }> {
  return new Promise((done) => {
    let settled = false;
    let helper: ReturnType<typeof spawn> | undefined;
    const finish = (result: { code: number | null; error?: string; timedOut?: boolean }) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      done(result);
    };
    const deadline = setTimeout(() => {
      try {
        helper?.kill("SIGKILL");
      } catch {
        /* Helper may already have exited. */
      }
      finish({ code: null, timedOut: true });
    }, deadlineMs);
    deadline.unref?.();
    try {
      helper = spawn("taskkill", ["/pid", String(pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
      })
        .on("error", (error) => finish({ code: null, error: error.message }))
        .on("close", (code) => finish({ code }));
    } catch (error) {
      finish({ code: null, error: error instanceof Error ? error.message : String(error) });
    }
  });
}

const defaultReconcilePorts = (): ShellOwnershipReconcilePorts => ({
  platform: process.platform,
  currentPid: process.pid,
  now: () => Date.now(),
  uptimeSeconds: () => uptime(),
  bootId: readLinuxBootId,
  readLinuxProcessStat,
  signal: (target, sig) => {
    process.kill(target, sig);
  },
  taskkill: defaultTaskkill,
  wait: (ms) => new Promise((done) => setTimeout(done, ms)),
  terminationDeadlineMs: RECONCILE_TERMINATION_DEADLINE_MS,
});

function parseOwner(raw: string): Owner {
  const value = JSON.parse(raw) as Owner;
  if (
    !value?.id ||
    !value.instance ||
    !value.cwd ||
    !value.ownerId ||
    !["task", "session"].includes(value.kind)
  )
    throw new Error("Shell physical ownership cannot be verified.");
  return value;
}

async function rows(store: HostStore): Promise<Owner[]> {
  return (
    await store.db.prepare("SELECT value FROM metadata WHERE key GLOB ?").all(`${PREFIX}*`)
  ).map((row) => parseOwner(String(row.value)));
}

function probeTarget(
  target: number,
  ports: ShellOwnershipReconcilePorts,
): "dead" | "alive" | "eperm" {
  try {
    ports.signal(target, 0);
    return "alive";
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return "dead";
    return "eperm";
  }
}

function isFromPreviousBoot(owner: Owner, ports: ShellOwnershipReconcilePorts): boolean {
  const currentBootId = ports.bootId();
  if (owner.bootId && currentBootId) return owner.bootId !== currentBootId;
  const observedAt = owner.physicalIdentity?.spawnObservedAt ?? owner.reservedAt;
  if (typeof observedAt !== "number" || !Number.isFinite(observedAt) || observedAt <= 0)
    return false;
  const uptimeMs = Math.max(0, Math.floor(ports.uptimeSeconds() * 1000));
  const bootTimeMs = ports.now() - uptimeMs;
  return observedAt < bootTimeMs - BOOT_CLOCK_SKEW_MS;
}

async function deleteOwnerRow(store: HostStore, key: string, raw: string): Promise<void> {
  await store.db.prepare("DELETE FROM metadata WHERE key=? AND value=?").run(key, raw);
}

async function recordReconcileFailure(
  store: HostStore,
  key: string,
  owner: Owner,
  raw: string,
  message: string,
): Promise<void> {
  console.warn(`Shell physical ownership ${owner.id} remains fenced after startup: ${message}`);
  if (owner.failure) return;
  const next = JSON.stringify({ ...owner, failure: message });
  await store.db.prepare("UPDATE metadata SET value=? WHERE key=? AND value=?").run(next, key, raw);
}

async function retirePosixOwner(
  owner: Owner,
  pid: number,
  helperPid: number | undefined,
  ports: ShellOwnershipReconcilePorts,
): Promise<{ retired: true } | { retired: false; reason: string }> {
  const inspect = () => {
    const stat = ports.platform === "linux" ? ports.readLinuxProcessStat(pid) : undefined;
    const pidReused =
      pid === ports.currentPid ||
      (owner.processStartTicks !== undefined &&
        stat !== undefined &&
        stat.startTicks !== owner.processStartTicks);
    const groupBelongsToReusedPid = pidReused && (pid === ports.currentPid || stat?.pgrp === pid);
    const pidStatus = pidReused ? "dead" : probeTarget(pid, ports);
    const groupStatus = groupBelongsToReusedPid ? "dead" : probeTarget(-pid, ports);
    const helperStatus =
      !helperPid || helperPid === ports.currentPid ? "dead" : probeTarget(helperPid, ports);
    return { pidStatus, groupStatus, helperStatus };
  };

  let state = inspect();
  if (state.pidStatus === "dead" && state.groupStatus === "dead" && state.helperStatus === "dead")
    return { retired: true };
  if (
    state.pidStatus === "eperm" ||
    state.groupStatus === "eperm" ||
    state.helperStatus === "eperm"
  )
    return {
      retired: false,
      reason: `Could not verify previous command process (pid ${pid}): permission denied.`,
    };

  const sendKill = (target: number): string | undefined => {
    try {
      ports.signal(target, "SIGKILL");
      return undefined;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ESRCH") return undefined;
      return error instanceof Error ? error.message : String(error);
    }
  };

  if (state.groupStatus === "alive") {
    const error = sendKill(-pid);
    if (error)
      return {
        retired: false,
        reason: `Could not stop previous command process group (pid ${pid}): ${error}`,
      };
  }
  if (state.pidStatus === "alive") {
    const error = sendKill(pid);
    if (error)
      return {
        retired: false,
        reason: `Could not stop previous command process (pid ${pid}): ${error}`,
      };
  }
  if (state.helperStatus === "alive" && helperPid) {
    const error = sendKill(helperPid);
    if (error)
      return {
        retired: false,
        reason: `Could not stop previous command termination helper (pid ${helperPid}): ${error}`,
      };
  }

  const started = monotonicNow();
  while (true) {
    state = inspect();
    if (state.pidStatus === "dead" && state.groupStatus === "dead" && state.helperStatus === "dead")
      return { retired: true };
    // After an accepted SIGKILL, EPERM is not final: macOS and the BSDs answer a
    // probe of a process group that holds only unreaped zombies with EPERM until
    // the parent reaps them. Keep polling until ESRCH or the deadline.
    if (elapsedSince(started) >= ports.terminationDeadlineMs)
      return {
        retired: false,
        reason:
          state.pidStatus === "eperm" ||
          state.groupStatus === "eperm" ||
          state.helperStatus === "eperm"
            ? `Could not confirm retirement of previous command process (pid ${pid}): permission denied.`
            : `Previous command process tree (pid ${pid}) did not exit during Host startup recovery.`,
      };
    await ports.wait(RECONCILE_POLL_INTERVAL_MS);
  }
}

async function retireWindowsOwner(
  pid: number,
  helperPid: number | undefined,
  ports: ShellOwnershipReconcilePorts,
): Promise<{ retired: true } | { retired: false; reason: string }> {
  const targets = [pid, ...(helperPid && helperPid !== pid ? [helperPid] : [])];
  for (const target of targets) {
    if (target === ports.currentPid) continue;
    const status = probeTarget(target, ports);
    if (status === "dead") continue;
    if (status === "eperm")
      return {
        retired: false,
        reason: `Could not verify previous command process (pid ${target}): permission denied.`,
      };
    const killResult = await ports.taskkill(target, ports.terminationDeadlineMs);
    const started = monotonicNow();
    while (probeTarget(target, ports) === "alive") {
      if (elapsedSince(started) >= ports.terminationDeadlineMs) break;
      await ports.wait(RECONCILE_POLL_INTERVAL_MS);
    }
    const after = probeTarget(target, ports);
    const exitAccepted =
      !killResult.error &&
      !killResult.timedOut &&
      (killResult.code === 0 || (killResult.code === 128 && after === "dead"));
    if (after !== "dead" || !exitAccepted)
      return {
        retired: false,
        reason: killResult.timedOut
          ? `Stopping previous command tree (pid ${target}) timed out during Host startup recovery.`
          : killResult.error
            ? `Could not stop previous command tree (pid ${target}): ${killResult.error}`
            : `Stopping previous command tree (pid ${target}) failed (exit ${killResult.code}).`,
      };
  }
  return { retired: true };
}

/**
 * Reconciles stale `shell-physical-owner.v1:*` rows left behind by earlier Host
 * instances. Rows belonging to this process are left untouched. Earlier-instance
 * rows with no observed PID, from before a machine reboot, or whose process tree
 * is proven exited (or terminated cleanly until `ESRCH`) are retired; unprovable
 * or unstoppable rows remain fenced.
 */
export async function reconcileShellOwnership(
  store: HostStore,
  overrides?: Partial<ShellOwnershipReconcilePorts>,
): Promise<ShellOwnershipReconcileResult> {
  const ports: ShellOwnershipReconcilePorts = { ...defaultReconcilePorts(), ...overrides };
  const result: ShellOwnershipReconcileResult = { retired: 0, blocked: 0, kept: 0 };
  const stored = await store.db
    .prepare("SELECT key, value FROM metadata WHERE key GLOB ?")
    .all(`${PREFIX}*`);
  for (const row of stored) {
    const key = String(row.key);
    const raw = String(row.value);
    let owner: Owner;
    try {
      owner = parseOwner(raw);
    } catch {
      console.warn(`Shell physical ownership record ${key} is corrupt and remains fenced.`);
      result.blocked += 1;
      continue;
    }
    if (owner.instance === INSTANCE || held.has(owner.id)) {
      result.kept += 1;
      continue;
    }
    const identity = owner.physicalIdentity;
    if (!identity || !isValidPid(identity.pid)) {
      await deleteOwnerRow(store, key, raw);
      result.retired += 1;
      continue;
    }
    if (isFromPreviousBoot(owner, ports)) {
      await deleteOwnerRow(store, key, raw);
      result.retired += 1;
      continue;
    }
    const helperPid = isValidPid(identity.helperPid) ? identity.helperPid : undefined;
    const outcome =
      ports.platform === "win32"
        ? await retireWindowsOwner(identity.pid, helperPid, ports)
        : await retirePosixOwner(owner, identity.pid, helperPid, ports);
    if (outcome.retired) {
      await deleteOwnerRow(store, key, raw);
      result.retired += 1;
    } else {
      await recordReconcileFailure(store, key, owner, raw, outcome.reason);
      result.blocked += 1;
    }
  }
  return result;
}

export async function assertShellOwnershipAvailable(store: HostStore, cwd: string): Promise<void> {
  const target = canonical(cwd);
  const original = (await rows(store)).find(
    (owner) =>
      canonical(owner.cwd) === target &&
      (owner.failure || held.has(owner.id) || owner.instance !== INSTANCE),
  );
  if (original)
    throw new Error(
      `Command tree retirement is unverified (${original.kind} ${original.ownerId}, operation ${original.id}). Inspect Host diagnostics before retrying.`,
    );
}

export async function hasShellPhysicalOwner(
  store: HostStore,
  kind: Owner["kind"],
  ownerId: string,
): Promise<boolean> {
  return (await rows(store)).some((owner) => owner.kind === kind && owner.ownerId === ownerId);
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
  const bootId = readLinuxBootId();
  let owner: Owner = {
    id: randomUUID(),
    instance: INSTANCE,
    cwd: canonical(cwd),
    kind,
    ownerId,
    command,
    reservedAt: Date.now(),
    ...(bootId ? { bootId } : {}),
    ...(workspaceActivityId ? { workspaceActivityId } : {}),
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
      const startTicks =
        owner.processStartTicks ?? readLinuxProcessStat(physicalIdentity.pid)?.startTicks;
      const nextOwner: Owner = {
        ...owner,
        physicalIdentity,
        ...(startTicks ? { processStartTicks: startTicks } : {}),
      };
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
    async unknown(message: string, physicalIdentity?: ShellPhysicalIdentity): Promise<void> {
      held.add(owner.id);
      const mergedIdentity = owner.physicalIdentity
        ? physicalIdentity?.helperPid && !owner.physicalIdentity.helperPid
          ? { ...owner.physicalIdentity, helperPid: physicalIdentity.helperPid }
          : owner.physicalIdentity
        : physicalIdentity;
      const startTicks =
        owner.processStartTicks ??
        (mergedIdentity ? readLinuxProcessStat(mergedIdentity.pid)?.startTicks : undefined);
      const nextOwner: Owner = {
        ...owner,
        ...(mergedIdentity ? { physicalIdentity: mergedIdentity } : {}),
        ...(startTicks ? { processStartTicks: startTicks } : {}),
        failure: message,
      };
      const next = JSON.stringify(nextOwner);
      const result = await store.db
        .prepare(
          "INSERT INTO metadata(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE metadata.value=?",
        )
        .run(PREFIX + owner.id, next, raw);
      if (result.changes !== 1) throw new Error("The original shell ownership record changed.");
      owner = nextOwner;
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
