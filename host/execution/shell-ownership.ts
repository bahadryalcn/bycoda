import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { uptime } from "node:os";
import { resolve } from "node:path";
import type { HostStore } from "../store";
import type { ShellPhysicalIdentity } from "../../src/features/sessions/model/shellRun";
import { execFileAsync } from "../../src/shared/lib/processExecution.node";
import { elapsedSince, monotonicNow } from "../../src/shared/lib/time/timestamps";

const PREFIX = "shell-physical-owner.v1:";
const SCOPE_PREFIX = "shell-physical-owner-scope.v1:";
const INSTANCE = randomUUID();
const held = new Set<string>();
const BOOT_CLOCK_SKEW_MS = 60_000;
const RECONCILE_TERMINATION_DEADLINE_MS = 5_000;
const RECONCILE_POLL_INTERVAL_MS = 25;
const DARWIN_IDENTITY_TIMEOUT_MS = 2_000;

// System Perl reads proc_bsdinfo via PROC_INFO_CALL_PIDINFO (336) without invoking developer tools.
const DARWIN_PROCESS_IDENTITY_SCRIPT = `use strict;use warnings;use JSON::PP;
my ($pid)=@ARGV;my $buffer="\\0" x 136;
my $length=syscall(336,2,int($pid),3,0,$buffer,136);
exit 0 unless $length == 136;
exit 0 unless unpack('L',substr($buffer,12,4)) == int($pid);
my $pgrp=unpack('L',substr($buffer,100,4));
my ($sec,$usec)=unpack('Q2',substr($buffer,120,16));
exit 0 unless $sec > 978307200 && $sec <= time()+60 && $usec < 1000000;
print encode_json({startedAt=>"$sec:$usec",pgrp=>int($pgrp)});`;

type LinuxProcessStat = {
  state: string;
  pgrp: number;
  startTicks: string;
};

export type DarwinProcessIdentity = {
  startedAt: string;
  pgrp: number;
};

type OwnerScope = {
  id: string;
  cwd: string;
  kind: "task" | "session";
  ownerId: string;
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
  processStartedAt?: string;
  processGroupId?: number;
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
  readDarwinProcessIdentity: (
    pid: number,
  ) => Promise<DarwinProcessIdentity | undefined> | DarwinProcessIdentity | undefined;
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

async function readDarwinProcessIdentity(pid: number): Promise<DarwinProcessIdentity | undefined> {
  if (process.platform !== "darwin" || !isValidPid(pid)) return undefined;
  try {
    const { stdout } = await execFileAsync(
      "/usr/bin/perl",
      ["-e", DARWIN_PROCESS_IDENTITY_SCRIPT, String(pid)],
      {
        timeout: DARWIN_IDENTITY_TIMEOUT_MS,
        lane: "control",
      },
    );
    const trimmed = stdout.trim();
    if (!trimmed) return undefined;
    const parsed = JSON.parse(trimmed) as { startedAt?: unknown; pgrp?: unknown };
    if (
      typeof parsed.startedAt !== "string" ||
      !/^\d+:\d+$/.test(parsed.startedAt) ||
      !isValidPid(parsed.pgrp)
    )
      return undefined;
    return { startedAt: parsed.startedAt, pgrp: parsed.pgrp };
  } catch {
    return undefined;
  }
}

export type ShellOwnershipCapturePorts = Partial<
  Pick<
    ShellOwnershipReconcilePorts,
    "platform" | "readLinuxProcessStat" | "readDarwinProcessIdentity"
  >
>;

async function capturePosixProcessIdentity(
  pid: number,
  ports?: ShellOwnershipCapturePorts,
): Promise<{ processStartTicks?: string; processStartedAt?: string; processGroupId?: number }> {
  if (!isValidPid(pid)) return {};
  const platform = ports?.platform ?? process.platform;
  if (platform === "linux") {
    const stat = (ports?.readLinuxProcessStat ?? readLinuxProcessStat)(pid);
    return stat ? { processStartTicks: stat.startTicks, processGroupId: stat.pgrp } : {};
  }
  if (platform === "darwin") {
    const info = await (ports?.readDarwinProcessIdentity ?? readDarwinProcessIdentity)(pid);
    return info ? { processStartedAt: info.startedAt, processGroupId: info.pgrp } : {};
  }
  return {};
}

async function defaultTaskkill(
  pid: number,
  deadlineMs: number,
): Promise<{ code: number | null; error?: string; timedOut?: boolean }> {
  try {
    await execFileAsync("taskkill", ["/pid", String(pid), "/T", "/F"], {
      windowsHide: true,
      timeout: deadlineMs,
      lane: "control",
    });
    return { code: 0 };
  } catch (caught) {
    const error = caught as { code?: unknown; killed?: boolean; message?: string };
    if (error?.killed || error?.code === "ETIMEDOUT") return { code: null, timedOut: true };
    if (typeof error?.code === "number") return { code: error.code };
    return { code: null, error: error instanceof Error ? error.message : String(caught) };
  }
}

const defaultReconcilePorts = (): ShellOwnershipReconcilePorts => ({
  platform: process.platform,
  currentPid: process.pid,
  now: () => Date.now(),
  uptimeSeconds: () => uptime(),
  bootId: readLinuxBootId,
  readLinuxProcessStat,
  readDarwinProcessIdentity,
  signal: (target, sig) => {
    process.kill(target, sig);
  },
  taskkill: defaultTaskkill,
  wait: (ms) => new Promise((done) => setTimeout(done, ms)),
  terminationDeadlineMs: RECONCILE_TERMINATION_DEADLINE_MS,
});

function isValidPhysicalIdentity(value: unknown): value is ShellPhysicalIdentity {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const candidate = value as Record<string, unknown>;
  return (
    isValidPid(candidate.pid) &&
    isValidPid(candidate.hostPid) &&
    typeof candidate.spawnObservedAt === "number" &&
    Number.isFinite(candidate.spawnObservedAt) &&
    candidate.spawnObservedAt > 0 &&
    (candidate.helperPid === undefined || isValidPid(candidate.helperPid))
  );
}

function parseOwner(raw: string, expectedId?: string): Owner {
  const value = JSON.parse(raw) as Record<string, unknown>;
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    typeof value.id !== "string" ||
    !value.id ||
    (expectedId !== undefined && value.id !== expectedId) ||
    typeof value.instance !== "string" ||
    !value.instance ||
    typeof value.cwd !== "string" ||
    !value.cwd ||
    typeof value.ownerId !== "string" ||
    !value.ownerId ||
    (value.kind !== "task" && value.kind !== "session") ||
    (value.command !== undefined && typeof value.command !== "string") ||
    (value.reservedAt !== undefined &&
      (typeof value.reservedAt !== "number" || !Number.isFinite(value.reservedAt))) ||
    (value.bootId !== undefined && typeof value.bootId !== "string") ||
    (value.processStartTicks !== undefined && typeof value.processStartTicks !== "string") ||
    (value.processStartedAt !== undefined && typeof value.processStartedAt !== "string") ||
    (value.processGroupId !== undefined && !isValidPid(value.processGroupId)) ||
    (value.failure !== undefined && typeof value.failure !== "string") ||
    (value.workspaceActivityId !== undefined && typeof value.workspaceActivityId !== "string") ||
    (value.physicalIdentity !== undefined && !isValidPhysicalIdentity(value.physicalIdentity))
  )
    throw new Error("Shell physical ownership cannot be verified.");
  return value as unknown as Owner;
}

function parseOwnerScope(raw: string, expectedId: string): OwnerScope | undefined {
  try {
    const value = JSON.parse(raw) as Partial<OwnerScope>;
    if (
      typeof value?.id !== "string" ||
      value.id !== expectedId ||
      typeof value.cwd !== "string" ||
      !value.cwd ||
      typeof value.ownerId !== "string" ||
      !value.ownerId ||
      (value.kind !== "task" && value.kind !== "session")
    )
      return undefined;
    return { id: value.id, cwd: value.cwd, kind: value.kind, ownerId: value.ownerId };
  } catch {
    return undefined;
  }
}

function ownerMatchesScope(owner: Owner, scope: OwnerScope): boolean {
  return (
    owner.id === scope.id &&
    owner.kind === scope.kind &&
    owner.ownerId === scope.ownerId &&
    canonical(owner.cwd) === canonical(scope.cwd)
  );
}

type OwnershipEntry =
  | { state: "valid"; key: string; owner: Owner }
  | { state: "corrupt-scoped"; key: string; scope: OwnerScope }
  | { state: "corrupt-unscoped"; key: string };

async function readOwnershipEntries(store: HostStore): Promise<OwnershipEntry[]> {
  const [ownerRows, scopeRows] = await Promise.all([
    store.db.prepare("SELECT key, value FROM metadata WHERE key GLOB ?").all(`${PREFIX}*`),
    store.db.prepare("SELECT key, value FROM metadata WHERE key GLOB ?").all(`${SCOPE_PREFIX}*`),
  ]);
  const rawScopes = new Map<string, string>();
  const scopes = new Map<string, OwnerScope>();
  for (const row of scopeRows) {
    const key = String(row.key);
    const id = key.slice(SCOPE_PREFIX.length);
    const raw = String(row.value);
    rawScopes.set(id, raw);
    const scope = parseOwnerScope(raw, id);
    if (scope) scopes.set(id, scope);
  }
  const entries: OwnershipEntry[] = [];
  for (const row of ownerRows) {
    const key = String(row.key);
    const raw = String(row.value);
    const id = key.slice(PREFIX.length);
    const hasScopeRow = rawScopes.has(id);
    const scope = scopes.get(id);
    if (hasScopeRow && !scope) {
      entries.push({ state: "corrupt-unscoped", key });
      continue;
    }
    try {
      const owner = parseOwner(raw, id);
      if (scope && !ownerMatchesScope(owner, scope)) {
        entries.push({ state: "corrupt-scoped", key, scope });
      } else {
        entries.push({ state: "valid", key, owner });
      }
    } catch {
      if (scope) entries.push({ state: "corrupt-scoped", key, scope });
      else entries.push({ state: "corrupt-unscoped", key });
    }
  }
  return entries;
}

function corruptDiagnostic(key: string, scope?: OwnerScope): string {
  if (scope) {
    return `Shell physical ownership record ${key} (${scope.kind} ${scope.ownerId}, operation ${scope.id}) is corrupt and remains fenced. Inspect Host diagnostics and repair or remove the corrupt metadata record before retrying.`;
  }
  return `Shell physical ownership record ${key} is corrupt and unscoped; ownership cannot be verified. Inspect Host diagnostics and repair or remove the corrupt metadata record before retrying.`;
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
  const id = key.slice(PREFIX.length);
  await store.transaction(async () => {
    const result = await store.db
      .prepare("DELETE FROM metadata WHERE key=? AND value=?")
      .run(key, raw);
    if (result.changes === 1) {
      await store.db.prepare("DELETE FROM metadata WHERE key=?").run(SCOPE_PREFIX + id);
    }
  });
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
  // Normal POSIX runs never record a Windows taskkill helperPid; refuse to act on an unexpected PID.
  if (helperPid !== undefined) {
    return {
      retired: false,
      reason: `Unexpected POSIX termination helper (pid ${helperPid}) cannot be verified; ownership remains fenced.`,
    };
  }

  const recordedBirth =
    ports.platform === "linux"
      ? owner.processStartTicks
      : ports.platform === "darwin"
        ? owner.processStartedAt
        : undefined;
  const expectedPgrp = owner.processGroupId ?? pid;

  const readLiveIdentity = async (): Promise<{ birth: string; pgrp: number } | undefined> => {
    if (pid === ports.currentPid) return undefined;
    if (ports.platform === "linux") {
      const stat = ports.readLinuxProcessStat(pid);
      return stat ? { birth: stat.startTicks, pgrp: stat.pgrp } : undefined;
    }
    if (ports.platform === "darwin") {
      const info = await ports.readDarwinProcessIdentity(pid);
      return info ? { birth: info.startedAt, pgrp: info.pgrp } : undefined;
    }
    return undefined;
  };

  const inspect = async () => {
    const live = await readLiveIdentity();
    const pidReused =
      pid === ports.currentPid ||
      (recordedBirth !== undefined && live !== undefined && live.birth !== recordedBirth);
    const groupBelongsToReusedPid = pidReused && (pid === ports.currentPid || live?.pgrp === pid);
    const pidStatus = pidReused ? "dead" : probeTarget(pid, ports);
    const groupStatus = groupBelongsToReusedPid ? "dead" : probeTarget(-pid, ports);
    const identityVerified =
      !pidReused &&
      recordedBirth !== undefined &&
      live !== undefined &&
      live.birth === recordedBirth &&
      expectedPgrp === pid &&
      live.pgrp === pid;
    return { pidStatus, groupStatus, pidReused, identityVerified };
  };

  let state = await inspect();
  if (state.pidStatus === "dead" && state.groupStatus === "dead") return { retired: true };
  if (state.pidStatus === "eperm" || state.groupStatus === "eperm")
    return {
      retired: false,
      reason: `Could not verify previous command process (pid ${pid}): permission denied.`,
    };
  if (!state.identityVerified) {
    return {
      retired: false,
      reason: state.pidReused
        ? `Could not verify previous command process group (pid ${pid}): process identity changed.`
        : `Could not verify previous command process identity and group ownership (pid ${pid}); ownership remains fenced.`,
    };
  }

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

  const started = monotonicNow();
  while (true) {
    state = await inspect();
    if (state.pidStatus === "dead" && state.groupStatus === "dead") return { retired: true };
    // After an accepted SIGKILL, EPERM is not final: macOS and the BSDs answer a
    // probe of a process group that holds only unreaped zombies with EPERM until
    // the parent reaps them. Keep polling until ESRCH or the deadline.
    if (elapsedSince(started) >= ports.terminationDeadlineMs)
      return {
        retired: false,
        reason:
          state.pidStatus === "eperm" || state.groupStatus === "eperm"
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
  const activeOwnerIds = new Set<string>();
  for (const row of stored) {
    const key = String(row.key);
    const raw = String(row.value);
    const id = key.slice(PREFIX.length);
    const scopeRow = await store.db
      .prepare("SELECT value FROM metadata WHERE key=?")
      .get(SCOPE_PREFIX + id);
    const scope = scopeRow ? parseOwnerScope(String(scopeRow.value), id) : undefined;
    let owner: Owner;
    try {
      if (scopeRow && !scope) throw new Error("Shell physical ownership scope is corrupt.");
      owner = parseOwner(raw, id);
      if (scope && !ownerMatchesScope(owner, scope))
        throw new Error("Shell physical ownership scope mismatch.");
    } catch {
      console.warn(corruptDiagnostic(key, scope));
      activeOwnerIds.add(id);
      result.blocked += 1;
      continue;
    }
    if (owner.instance === INSTANCE || held.has(owner.id)) {
      activeOwnerIds.add(id);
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
      activeOwnerIds.add(id);
      await recordReconcileFailure(store, key, owner, raw, outcome.reason);
      result.blocked += 1;
    }
  }
  const scopeRows = await store.db
    .prepare("SELECT key FROM metadata WHERE key GLOB ?")
    .all(`${SCOPE_PREFIX}*`);
  for (const row of scopeRows) {
    const scopeKey = String(row.key);
    const id = scopeKey.slice(SCOPE_PREFIX.length);
    if (!activeOwnerIds.has(id) && !held.has(id)) {
      const ownerExists = await store.db
        .prepare("SELECT 1 FROM metadata WHERE key=?")
        .get(PREFIX + id);
      if (!ownerExists) await store.db.prepare("DELETE FROM metadata WHERE key=?").run(scopeKey);
    }
  }
  return result;
}

export async function assertShellOwnershipAvailable(store: HostStore, cwd: string): Promise<void> {
  const target = canonical(cwd);
  const entries = await readOwnershipEntries(store);
  let unscopedCorruptKey: string | undefined;
  for (const entry of entries) {
    if (entry.state === "valid") {
      const { owner } = entry;
      if (
        canonical(owner.cwd) === target &&
        (owner.failure || held.has(owner.id) || owner.instance !== INSTANCE)
      )
        throw new Error(
          `Command tree retirement is unverified (${owner.kind} ${owner.ownerId}, operation ${owner.id}). Inspect Host diagnostics before retrying.`,
        );
    } else if (entry.state === "corrupt-scoped") {
      if (canonical(entry.scope.cwd) === target)
        throw new Error(corruptDiagnostic(entry.key, entry.scope));
    } else {
      unscopedCorruptKey ??= entry.key;
    }
  }
  if (unscopedCorruptKey) throw new Error(corruptDiagnostic(unscopedCorruptKey));
}

export async function hasShellPhysicalOwner(
  store: HostStore,
  kind: Owner["kind"],
  ownerId: string,
): Promise<boolean> {
  const entries = await readOwnershipEntries(store);
  let unscopedCorruptKey: string | undefined;
  for (const entry of entries) {
    if (entry.state === "valid") {
      if (entry.owner.kind === kind && entry.owner.ownerId === ownerId) return true;
    } else if (entry.state === "corrupt-scoped") {
      if (entry.scope.kind === kind && entry.scope.ownerId === ownerId) return true;
    } else {
      unscopedCorruptKey ??= entry.key;
    }
  }
  if (unscopedCorruptKey) throw new Error(corruptDiagnostic(unscopedCorruptKey));
  return false;
}

/** Persist before spawn. Unknown owners survive task edits, deletion and Host restart. */
export async function reserveShellOwnership(
  store: HostStore,
  cwd: string,
  kind: Owner["kind"],
  ownerId: string,
  command: string,
  workspaceActivityId?: string,
  capturePorts?: ShellOwnershipCapturePorts,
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
  const scopeRaw = JSON.stringify({
    id: owner.id,
    cwd: owner.cwd,
    kind: owner.kind,
    ownerId: owner.ownerId,
  } satisfies OwnerScope);
  let raw = JSON.stringify(owner);
  await store.transaction(async () => {
    await assertShellOwnershipAvailable(store, cwd);
    await store.db
      .prepare("INSERT INTO metadata(key,value) VALUES (?,?)")
      .run(PREFIX + owner.id, raw);
    await store.db
      .prepare("INSERT INTO metadata(key,value) VALUES (?,?)")
      .run(SCOPE_PREFIX + owner.id, scopeRaw);
  });
  return {
    id: owner.id,
    async observe(
      physicalIdentity: ShellPhysicalIdentity,
      isOriginalChildAlive?: () => boolean,
    ): Promise<void> {
      if (
        owner.physicalIdentity &&
        (owner.physicalIdentity.pid !== physicalIdentity.pid ||
          owner.physicalIdentity.spawnObservedAt !== physicalIdentity.spawnObservedAt)
      )
        throw new Error("The original shell process identity changed.");
      // Persist the observed PID before any external identity query so a crash mid-query never
      // leaves a PID-less row that startup reconciliation would delete.
      const baseOwner: Owner = { ...owner, physicalIdentity };
      const baseRaw = JSON.stringify(baseOwner);
      const baseResult = await store.db
        .prepare("UPDATE metadata SET value=? WHERE key=? AND value=?")
        .run(baseRaw, PREFIX + owner.id, raw);
      if (baseResult.changes !== 1) {
        held.add(owner.id);
        throw new Error("The original shell ownership record changed.");
      }
      owner = baseOwner;
      raw = baseRaw;

      // Only record POSIX birth/group identity when the caller proves the original child has not
      // exited before and after the query; otherwise a reused PID's birth could be stored.
      if (
        owner.processStartTicks ||
        owner.processStartedAt ||
        !isOriginalChildAlive ||
        !isOriginalChildAlive()
      )
        return;
      const posix = await capturePosixProcessIdentity(physicalIdentity.pid, capturePorts);
      if (
        (!posix.processStartTicks && !posix.processStartedAt) ||
        !isOriginalChildAlive() ||
        held.has(owner.id)
      )
        return;
      const enrichedOwner: Owner = {
        ...owner,
        ...(posix.processStartTicks ? { processStartTicks: posix.processStartTicks } : {}),
        ...(posix.processStartedAt ? { processStartedAt: posix.processStartedAt } : {}),
        ...(posix.processGroupId !== undefined ? { processGroupId: posix.processGroupId } : {}),
      };
      const enrichedRaw = JSON.stringify(enrichedOwner);
      const enrichedResult = await store.db
        .prepare("UPDATE metadata SET value=? WHERE key=? AND value=?")
        .run(enrichedRaw, PREFIX + owner.id, raw);
      if (enrichedResult.changes === 1) {
        owner = enrichedOwner;
        raw = enrichedRaw;
      }
    },
    async unknown(message: string, physicalIdentity?: ShellPhysicalIdentity): Promise<void> {
      held.add(owner.id);
      const mergedIdentity = owner.physicalIdentity
        ? physicalIdentity?.helperPid && !owner.physicalIdentity.helperPid
          ? { ...owner.physicalIdentity, helperPid: physicalIdentity.helperPid }
          : owner.physicalIdentity
        : physicalIdentity;
      // Never run a late first birth query from unknown(): the original child may already have
      // exited and had its PID reused. Retain any birth already proven by observe().
      const nextOwner: Owner = {
        ...owner,
        ...(mergedIdentity ? { physicalIdentity: mergedIdentity } : {}),
        failure: message,
      };
      const next = JSON.stringify(nextOwner);
      await store.transaction(async () => {
        const result = await store.db
          .prepare(
            "INSERT INTO metadata(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE metadata.value=?",
          )
          .run(PREFIX + owner.id, next, raw);
        if (result.changes !== 1) throw new Error("The original shell ownership record changed.");
        await store.db
          .prepare("INSERT OR IGNORE INTO metadata(key,value) VALUES (?,?)")
          .run(SCOPE_PREFIX + owner.id, scopeRaw);
      });
      owner = nextOwner;
      raw = next;
    },
    async complete(): Promise<void> {
      if (held.has(owner.id)) throw new Error("Command tree retirement remains unverified.");
      try {
        await store.transaction(async () => {
          const result = await store.db
            .prepare("DELETE FROM metadata WHERE key=? AND value=?")
            .run(PREFIX + owner.id, raw);
          if (result.changes !== 1) throw new Error("The original shell ownership record changed.");
          await store.db.prepare("DELETE FROM metadata WHERE key=?").run(SCOPE_PREFIX + owner.id);
        });
      } catch (error) {
        held.add(owner.id);
        throw error;
      }
    },
  };
}
