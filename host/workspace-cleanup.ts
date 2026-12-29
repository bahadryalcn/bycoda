import { randomUUID } from "node:crypto";
import { Worker } from "node:worker_threads";
import {
  copyFileSync,
  cpSync,
  lstatSync,
  mkdirSync,
  readlinkSync,
  renameSync,
  rmdirSync,
  unlinkSync,
} from "node:fs";
import { writeFileAtomic } from "./storage/atomic-write";
import { dirname, join, relative, resolve, sep } from "node:path";
import { runGitText } from "../src/shared/lib/processExecution.node";
import { UNSAVED_EDITORS_MESSAGE } from "./editor-drafts/worktree-drafts";
import { withHostGitMutation } from "./git/git-mutations";
import {
  invalidateHostWorktrees,
  removeSiblingWorktree,
  siblingBlocker,
} from "./git/git-worktrees";

import {
  assertNoFollowPath,
  entryMissing,
  exists,
  inside,
  inventoryWorkspaceLinks,
  workspaceHasLinks,
  validateWorkspaceCleanupPaths,
  type Link,
} from "./workspaces/workspace-cleanup-paths";
import {
  canonicalWorkspaceDirectorySync,
  canonicalWorkspacePathSync,
  workspacePathKey,
} from "./workspaces/workspace-paths";
import type {
  ManagedWorkspace,
  WorkspaceActivity,
  WorkspaceCleanupPlan,
  WorkspaceRemovalOperation,
  WorkspaceReservation,
} from "./workspaces/workspace-contracts";
import type {
  ExecutionActivityReservations,
  WorkspaceOwnerAuthorization,
  WorkspaceRegistry,
  WorkspaceRemovalService,
} from "./workspaces/workspace-service-contracts";
import type {
  WorkspaceActivityPersistence,
  WorkspaceActivityReconciliation,
  WorkspaceActivityReconciliationRequest,
} from "./workspaces/workspace-activity-store";
import type { WorkspaceMutation, WorkspaceOperation } from "./workspaces/workspace-contracts";

export const sameWorkspacePath = (a: string, b: string) =>
  workspacePathKey(canonicalWorkspaceDirectorySync(a)) ===
  workspacePathKey(canonicalWorkspaceDirectorySync(b));

const git = (cwd: string, args: string[]) =>
  runGitText(["-c", "core.longpaths=true", ...args], {
    cwd,
    windowsHide: true,
    timeout: 120_000,
    maxBuffer: 32 * 1024 * 1024,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" },
  });

let membershipGeneration = 0;

export function workspaceCleanupMembershipGeneration(): number {
  return membershipGeneration;
}

async function mutateWorktreeMembership(cwd: string, args: string[]) {
  try {
    return await git(cwd, args);
  } finally {
    // Git can unregister a worktree before reporting a directory removal failure.
    invalidateHostWorktrees();
    membershipGeneration++;
  }
}

async function registrations(cwd: string) {
  const records = (await git(cwd, ["worktree", "list", "--porcelain", "-z"]))
    .split("\0\0")
    .filter(Boolean);
  return records.map((record, index) => {
    const fields = record.split("\0");
    return {
      path: fields.find((f) => f.startsWith("worktree "))?.slice(9) ?? "",
      head: fields.find((f) => f.startsWith("HEAD "))?.slice(5) ?? "",
      branch: fields.find((f) => f.startsWith("branch "))?.slice(7) ?? "",
      locked: fields.some((f) => f === "locked" || f.startsWith("locked ")),
      main: index === 0,
    };
  });
}

/** Reproducible gitignored build, dependency and tool-cache outputs that do not hold private inputs. */
const DISPOSABLE_IGNORED_SEGMENTS = new Set([
  "node_modules",
  "temp",
  "dist",
  "build",
  "out",
  "target",
  "coverage",
  ".vite",
  ".next",
  ".nuxt",
  ".turbo",
  ".cache",
  ".parcel-cache",
  ".svelte-kit",
  ".astro",
  ".expo",
  ".webpack",
  ".rollup.cache",
  ".eslintcache",
  "__pycache__",
  ".pytest_cache",
  ".mypy_cache",
  ".ruff_cache",
  ".gradle",
  ".venv",
  "venv",
]);

export function isDisposableIgnoredEntry(file: string): boolean {
  const normalized = file.replace(/\\/g, "/").replace(/\/+$/, "");
  if (!normalized) return true;
  if (normalized.endsWith(".tsbuildinfo")) return true;
  return normalized.split("/").some((segment) => DISPOSABLE_IGNORED_SEGMENTS.has(segment));
}

/** A negative result only rejects automatic retention; it never authorizes removal. */
export async function retentionSourceClean(path: string): Promise<boolean> {
  const status = await git(path, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]);
  if (status) return false;
  const ignored = await git(path, [
    "ls-files",
    "-z",
    "--others",
    "--ignored",
    "--exclude-standard",
    "--directory",
  ]);
  return !ignored
    .split("\0")
    .filter(Boolean)
    .some((file) => !isDisposableIgnoredEntry(file));
}

// Serialize CPU/IO-heavy scans and bound both worker lifetime and queued admission.
let fingerprintPending = 0;
let fingerprintTail: Promise<void> = Promise.resolve();
export async function fingerprintSource(data: Record<string, unknown>): Promise<string> {
  if (fingerprintPending >= 16) throw new Error("Cleanup fingerprint capacity exceeded; retry.");
  fingerprintPending++;
  const previous = fingerprintTail;
  let release!: () => void;
  fingerprintTail = new Promise<void>((resolve) => {
    release = resolve;
  });
  try {
    await previous;
    const worker = new Worker(new URL("./workspace-cleanup-worker.mjs", import.meta.url), {
      workerData: data,
    });
    try {
      return await new Promise<string>((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error("Cleanup fingerprint timed out.")),
          120_000,
        );
        worker.once("message", (result: { fingerprint?: string; error?: string }) => {
          clearTimeout(timer);
          if (result.error || !result.fingerprint)
            reject(new Error(result.error ?? "Cleanup fingerprint failed."));
          else resolve(result.fingerprint);
        });
        worker.once("error", (error) => {
          clearTimeout(timer);
          reject(error);
        });
        worker.once("exit", (code) => {
          clearTimeout(timer);
          reject(new Error(`Cleanup fingerprint worker exited (${code}).`));
        });
      });
    } finally {
      await worker.terminate();
    }
  } finally {
    fingerprintPending--;
    release();
  }
}

async function captureTrackedLinks(
  workspacePath: string,
  links: readonly Link[],
): Promise<Record<string, string>> {
  if (links.length === 0) return {};
  const entries = (await git(workspacePath, ["ls-files", "--stage", "-z"]))
    .split("\0")
    .filter(Boolean);
  const tracked: Record<string, string> = {};
  for (const link of links) {
    const name = relative(workspacePath, link.path).split(sep).join("/");
    if (entries.some((entry) => entry.startsWith("120000 ") && entry.endsWith(`\t${name}`)))
      tracked[name] = readlinkSync(link.path);
  }
  return tracked;
}

async function restoreMissingTrackedLinks(
  workspacePath: string,
  recorded?: Record<string, string>,
): Promise<Map<string, string>> {
  const restored = new Map<string, string>();
  if (!recorded) return restored;
  const pairs = Object.entries(recorded);
  if (pairs.length === 0) return restored;
  const entries = (await git(workspacePath, ["ls-files", "--stage", "-z"]))
    .split("\0")
    .filter(Boolean);
  for (const [name, target] of pairs) {
    if (!name || typeof target !== "string" || /(^|[\\/])\.{1,2}([\\/]|$)/.test(name)) continue;
    const full = resolve(workspacePath, name);
    if (!inside(workspacePath, full)) continue;
    if (!entries.some((entry) => entry.startsWith("120000 ") && entry.endsWith(`\t${name}`)))
      continue;
    if (lstatSync(full, { throwIfNoEntry: false }) !== undefined) continue;
    restored.set(name, target);
  }
  return restored;
}

async function sourceState(path: string, detachedLinks = new Map<string, string>()) {
  // A failed status is propagated, never converted to a clean result.
  const status = (await git(path, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]))
    .split("\0")
    .filter((entry) => !(entry.startsWith(" D ") && detachedLinks.has(entry.slice(3))))
    .join("\0");
  const head = (await git(path, ["rev-parse", "HEAD"])).trim();
  const branch = (await git(path, ["symbolic-ref", "HEAD"])).trim();
  const files = (await git(path, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"]))
    .split("\0")
    .filter(Boolean);
  const ignored = (
    await git(path, [
      "ls-files",
      "-z",
      "--others",
      "--ignored",
      "--exclude-standard",
      "--directory",
    ])
  )
    .split("\0")
    .filter(Boolean)
    .filter((file) => !isDisposableIgnoredEntry(file));
  const index = resolve(path, (await git(path, ["rev-parse", "--git-path", "index"])).trim());
  const fingerprint = await fingerprintSource({
    path,
    files,
    ignored,
    index,
    head,
    branch,
    status,
    detachedLinks: [...detachedLinks],
  });
  return {
    status: status || (ignored.length ? "ignored-private-inputs" : ""),
    head,
    branch,
    fingerprint,
  };
}

export function createExecutionActivityReservations(deps: {
  get(workspaceId: string): Promise<ManagedWorkspace>;
  /** S3 adapters include providers, shells, buffers, servers, leases and unknown activity. */
  probe(workspaceId: string): Promise<WorkspaceActivity[]>;
  pending(workspaceId: string, exceptOperationId?: string): Promise<boolean>;
  persistence?: WorkspaceActivityPersistence;
  /** Optional journal check prevents releasing an unfinished durable operation. */
  operation?(operationId: string): Promise<WorkspaceOperation | null>;
  /** Authoritative proof that this prior-runtime host-owned process has ended.
   * No callback, unknown ownership or uncertain process state must return false. */
  canReconcileActivity?(activity: WorkspaceActivity): Promise<boolean>;
}): ExecutionActivityReservations & {
  verifyReservation(
    request: Pick<WorkspaceMutation, "workspaceId" | "expectedRevision"> & {
      reservationId: string;
    },
  ): Promise<void>;
  recoverOrphanReservations(): Promise<{
    released: string[];
    blocked: { reservationId: string; reason: string }[];
  }>;
  reconcilePreviousActivities(
    request?: WorkspaceActivityReconciliationRequest,
  ): Promise<WorkspaceActivityReconciliation>;
} {
  const activities = new Map<string, WorkspaceActivity>();
  const reservations = new Map<string, WorkspaceReservation>();
  const reserving = new Set<string>();
  const previousActivityIds = new Set<string>();
  const ready = deps.persistence
    ? deps.persistence.load().then((saved) => {
        for (const activity of saved.activities) {
          activities.set(activity.id, activity);
          previousActivityIds.add(activity.id);
        }
        for (const reservation of saved.reservations) reservations.set(reservation.id, reservation);
      })
    : Promise.resolve();
  const inUse = async (workspaceId: string) => {
    if (
      [...activities.values()].some((a) => a.workspaceId === workspaceId) ||
      (await deps.probe(workspaceId)).length
    )
      throw new Error("Workspace is still in use or activity is unknown.");
  };
  return {
    async start(input) {
      await ready;
      if (
        reserving.has(input.workspaceId) ||
        [...reservations.values()].some((r) => r.workspaceId === input.workspaceId)
      )
        throw new Error("Workspace is reserved.");
      // Install before awaiting durable recovery checks; reserve sees the start too.
      const activity = { ...input, id: randomUUID(), startedAt: Date.now() };
      activities.set(activity.id, activity);
      try {
        const artifactOperationId =
          input.kind === "operation" && input.ownerId.startsWith("task-artifacts:")
            ? input.ownerId.slice("task-artifacts:".length)
            : undefined;
        const artifactOperation = artifactOperationId
          ? await deps.operation?.(artifactOperationId)
          : undefined;
        const recoveryOperationId =
          artifactOperation?.kind === "delivery" &&
          artifactOperation.phase === "complete" &&
          artifactOperation.workspaceId === input.workspaceId &&
          artifactOperation.merge
            ? artifactOperation.id
            : undefined;
        if (await deps.pending(input.workspaceId, recoveryOperationId))
          throw new Error("Workspace recovery is pending.");
        const workspace = await deps.get(input.workspaceId);
        if (workspace.directoryState !== "present")
          throw new Error("Workspace directory is not available.");
        await deps.persistence?.saveActivity(activity);
        return activity;
      } catch (error) {
        activities.delete(activity.id);
        throw error;
      }
    },
    async stop(id) {
      await ready;
      await deps.persistence?.removeActivity(id);
      activities.delete(id);
      previousActivityIds.delete(id);
    },
    async list(id) {
      await ready;
      return [...activities.values()]
        .filter((a) => a.workspaceId === id)
        .concat(await deps.probe(id));
    },
    async reserve(input) {
      await ready;
      const sameOperation = reservations.get(`reservation:${input.operationId}`);
      if (sameOperation && sameOperation.workspaceId !== input.workspaceId)
        throw new Error("Reservation operation belongs to another workspace.");
      const previous = [...reservations.values()].find((r) => r.workspaceId === input.workspaceId);
      if (
        previous &&
        (previous.operationId !== input.operationId || previous.purpose !== input.purpose)
      )
        throw new Error("Workspace is reserved or reservation request changed.");
      if (reserving.has(input.workspaceId)) throw new Error("Workspace is reserved.");
      reserving.add(input.workspaceId);
      try {
        const workspace = await deps.get(input.workspaceId);
        if (await deps.pending(input.workspaceId, input.operationId))
          throw new Error("Workspace recovery is pending.");
        // Recovery can have already advanced the workspace under this durable reservation.
        if (
          (!previous || previous.expectedRevision !== input.expectedRevision) &&
          workspace.revision !== input.expectedRevision
        )
          throw new Error("Workspace revision changed.");
        await inUse(input.workspaceId);
        if (previous) return previous;
        const reservation = {
          ...input,
          id: `reservation:${input.operationId}`,
          acquiredAt: Date.now(),
        };
        await deps.persistence?.saveReservation(reservation);
        reservations.set(reservation.id, reservation);
        return reservation;
      } finally {
        reserving.delete(input.workspaceId);
      }
    },
    async release(id) {
      await ready;
      const reservation = reservations.get(id);
      if (reservation && deps.operation) {
        const operation = await deps.operation(reservation.operationId);
        if (operation && operation.phase !== "complete")
          throw new Error("Workspace operation must settle before releasing its reservation.");
      }
      await deps.persistence?.removeReservation(id);
      reservations.delete(id);
    },
    async verifyReservation(request) {
      await ready;
      const reservation = reservations.get(request.reservationId);
      if (!reservation || reservation.workspaceId !== request.workspaceId)
        throw new Error("Workspace reservation is missing or belongs to another workspace.");
      if ((await deps.get(request.workspaceId)).revision !== request.expectedRevision)
        throw new Error("Workspace revision changed.");
      if (await deps.pending(request.workspaceId, reservation.operationId))
        throw new Error("Workspace recovery is pending.");
      await inUse(request.workspaceId);
    },
    async recoverOrphanReservations() {
      await ready;
      const released: string[] = [];
      const blocked: { reservationId: string; reason: string }[] = [];
      if (!deps.operation) return { released, blocked };
      for (const reservation of reservations.values()) {
        try {
          // A journal owns reconciliation once intent is durable. Before intent
          // is saved, these services have not performed an authorized Git effect.
          if (await deps.operation(reservation.operationId)) continue;
          await inUse(reservation.workspaceId);
          if (await deps.pending(reservation.workspaceId, reservation.operationId))
            throw new Error("Workspace recovery is pending.");
          await deps.persistence?.removeReservation(reservation.id);
          reservations.delete(reservation.id);
          released.push(reservation.id);
        } catch (error) {
          blocked.push({
            reservationId: reservation.id,
            reason: error instanceof Error ? error.message : String(error),
          });
        }
      }
      return { released, blocked };
    },
    async reconcilePreviousActivities(request = {}) {
      await ready;
      const released: string[] = [];
      const blocked: { activityId: string; reason: string }[] = [];
      for (const id of Array.from(previousActivityIds)) {
        const activity = activities.get(id);
        if (!activity || (request.workspaceId && activity.workspaceId !== request.workspaceId))
          continue;
        let acquired = false;
        try {
          if (!["provider", "shell", "devServer"].includes(activity.kind))
            throw new Error(
              "Editor, native or unknown activity requires explicit owner reconciliation.",
            );
          if (reserving.has(activity.workspaceId))
            throw new Error("Workspace admission is in progress.");
          reserving.add(activity.workspaceId);
          acquired = true;
          if (
            [...activities.values()].some(
              (current) =>
                current.workspaceId === activity.workspaceId &&
                !previousActivityIds.has(current.id),
            )
          )
            throw new Error("Current-runtime activity is still in use.");
          if (!deps.canReconcileActivity || !(await deps.canReconcileActivity(activity)))
            throw new Error("Previous process ownership or stopped state is unknown.");
          if ((await deps.probe(activity.workspaceId)).length)
            throw new Error("Workspace is still in use or activity is unknown.");
          if (request.operationId) {
            const operation = await deps.operation?.(request.operationId);
            if (!operation || operation.workspaceId !== activity.workspaceId)
              throw new Error(
                "Activity recovery journal belongs to another workspace or is missing.",
              );
          }
          if (await deps.pending(activity.workspaceId, request.operationId))
            throw new Error("Another workspace operation recovery is pending.");
          await deps.persistence?.removeActivity(activity.id);
          activities.delete(activity.id);
          previousActivityIds.delete(activity.id);
          released.push(activity.id);
        } catch (error) {
          blocked.push({
            activityId: activity.id,
            reason: error instanceof Error ? error.message : String(error),
          });
        } finally {
          if (acquired) reserving.delete(activity.workspaceId);
        }
      }
      return { released, blocked };
    },
  };
}

/**
 * Detaches each inventoried link entry itself: its parents are re-checked without following
 * links, and a junction or symlink is removed as an entry, never recursively and never through
 * its target. Returns the detached paths.
 */
export function detachWorkspaceLinks(root: string, links: readonly Link[]): string[] {
  const detached: string[] = [];
  for (const link of links) {
    assertNoFollowPath(root, dirname(link.path));
    if (!lstatSync(link.path).isSymbolicLink())
      throw new Error("Dependency link changed during cleanup.");
    if (link.kind === "dependencyJunction") rmdirSync(link.path);
    else unlinkSync(link.path);
    detached.push(link.path);
  }
  return detached;
}

export interface GuardedRemovalInput {
  /** Trusted request context; absent for independent autonomous recovery. */
  assertAuthorized?(): Promise<void>;
  projectCwd: string;
  managedRoot: string;
  path: string;
  branchRef: string;
  head?: string;
  archiveRoot: string;
  operationId: string;
  allowDirty?: boolean;
  fingerprint?: string;
  /** The caller holds an exclusive start/removal reservation for this entire call. */
  inUse(): boolean | Promise<boolean>;
  phase?(
    phase: Exclude<
      WorkspaceRemovalOperation["phase"],
      "prepared" | "reserved" | "complete" | "blocked"
    >,
    recoveryIds: string[],
    archives: string[],
  ): Promise<void>;
  /** Only durable removal recovery may accept remnants whose status no longer reads. */
  recovering?: boolean;
  /** Tracked symlinks (repo-relative POSIX path -> target) journaled before detachment. */
  detachedTrackedLinks?: Record<string, string>;
  /** Called immediately before detaching links so tracked targets are durably journaled first. */
  beforeDetach?(trackedLinks: Record<string, string>): Promise<void>;
}

/** Shared destructive primitive: legacy tasks and all managed removals use the same order. */
export async function guardedRemoveWorkspace(
  input: GuardedRemovalInput,
): Promise<{ archives: string[]; recoveryIds: string[] }> {
  const paths = await validateWorkspaceCleanupPaths(input.managedRoot, input.path);
  if (!inside(paths.root, paths.target))
    throw new Error("Cleanup path is outside its absolute managed root.");
  const archive = await validateWorkspaceCleanupPaths(input.archiveRoot, input.archiveRoot);
  input = {
    ...input,
    projectCwd: canonicalWorkspacePathSync(input.projectCwd),
    managedRoot: paths.root,
    path: paths.target,
    archiveRoot: archive.target,
  };
  return withHostGitMutation(input.projectCwd, async () => {
    await input.assertAuthorized?.();
    await validateWorkspaceCleanupPaths(input.managedRoot, input.path);
    const listed = await registrations(input.projectCwd);
    const registered = listed.find((r) => sameWorkspacePath(r.path, input.path));
    if (listed.some((r) => r.main && sameWorkspacePath(r.path, input.path)))
      throw new Error("Main cannot be removed.");
    if (registered && (registered.branch !== input.branchRef || registered.locked))
      throw new Error("Workspace branch changed or checkout is locked.");
    if (registered && input.head && registered.head !== input.head)
      throw new Error("Workspace HEAD changed.");
    if (await input.inUse()) throw new Error("Workspace is still in use.");
    if (!registered && exists(input.path) && exists(join(input.path, ".git")))
      throw new Error("Unregistered directory contains Git metadata.");
    const links = await inventoryWorkspaceLinks(input.path);
    if (links.some((l) => l.kind === "unsafe"))
      throw new Error("Unsafe or unknown reparse point blocks cleanup.");
    const priorTrackedLinks =
      exists(input.path) && (registered || exists(join(input.path, ".git")))
        ? await restoreMissingTrackedLinks(input.path, input.detachedTrackedLinks)
        : new Map<string, string>();
    let beforeDetachment: Awaited<ReturnType<typeof sourceState>> | null = null;
    if (registered && exists(input.path) && !input.recovering) {
      const state = await sourceState(input.path, priorTrackedLinks);
      if (state.branch !== input.branchRef || (input.head && state.head !== input.head))
        throw new Error("Workspace branch/HEAD changed.");
      if (input.fingerprint && state.fingerprint !== input.fingerprint)
        throw new Error("Cleanup fingerprint changed; preview again.");
      if (state.status && !input.allowDirty)
        throw new Error("Cleanup blocked: uncommitted changes (changes made after delivery).");
      beforeDetachment = state;
    }
    await validateWorkspaceCleanupPaths(input.archiveRoot, input.archiveRoot);
    if (sameWorkspacePath(input.archiveRoot, input.path) || inside(input.path, input.archiveRoot))
      throw new Error("Recovery must be outside the workspace.");
    const archives: string[] = [];
    const recoveryIds: string[] = [];
    const trackedLinks = new Map<string, string>(priorTrackedLinks);
    if (beforeDetachment) {
      for (const [name, target] of Object.entries(await captureTrackedLinks(input.path, links)))
        trackedLinks.set(name, target);
    }
    await input.assertAuthorized?.();
    if (trackedLinks.size > 0 && input.beforeDetach) {
      await input.beforeDetach(Object.fromEntries(trackedLinks));
      await input.assertAuthorized?.();
    }
    // Keep link detachment synchronous right after the final grant check; do not add
    // a cancellation yield before detaching entries or before recording the phase.
    detachWorkspaceLinks(input.managedRoot, links);
    await input.phase?.("links-detached", recoveryIds, archives);
    await validateWorkspaceCleanupPaths(input.managedRoot, input.path);
    await input.assertAuthorized?.();
    mkdirSync(input.archiveRoot, { recursive: true, mode: 0o700 });
    const archive = (source: string, label: string) => {
      const destination = join(input.archiveRoot, label);
      if (exists(destination))
        throw new Error("Recovery archive already exists; reconcile before retry.");
      renameSync(source, destination);
      archives.push(destination);
      return destination;
    };
    if (input.allowDirty && registered && exists(input.path) && !input.recovering) {
      // Preserve all private source (including ignored inputs), index metadata and HEAD before force removal.
      const destination = join(input.archiveRoot, "source");
      cpSync(input.path, destination, {
        recursive: true,
        dereference: false,
        errorOnExist: true,
        force: false,
        filter: (source) => source !== join(input.path, ".git"),
      });
      const index = resolve(
        input.path,
        (await git(input.path, ["rev-parse", "--git-path", "index"])).trim(),
      );
      if (exists(index)) copyFileSync(index, join(input.archiveRoot, "index"));
      const ref = `refs/bycoda/rewinds/${input.operationId}/rescue-head`;
      await input.assertAuthorized?.();
      await git(input.projectCwd, ["update-ref", ref, registered.head]);
      const indexRef = `refs/bycoda/rewinds/${input.operationId}/rescue-index`;
      // A copied index alone does not retain staged-only blobs against Git GC.
      // Write through the copied index so the source fingerprint remains unchanged.
      const indexTree = (
        await runGitText(["write-tree"], {
          cwd: input.path,
          windowsHide: true,
          timeout: 30_000,
          env: { ...process.env, GIT_INDEX_FILE: join(input.archiveRoot, "index") },
        })
      ).trim();
      await git(input.projectCwd, ["update-ref", indexRef, indexTree]);
      await writeFileAtomic(
        join(input.archiveRoot, "source-state.json"),
        JSON.stringify({
          head: registered.head,
          branchRef: input.branchRef,
          fingerprint: input.fingerprint,
        }),
        { mode: 0o600 },
      );
      recoveryIds.push(ref, indexRef, destination);
      if (
        input.fingerprint &&
        (await sourceState(input.path, trackedLinks)).fingerprint !== input.fingerprint
      )
        throw new Error("Source changed while preserving recovery material; preview again.");
    }
    if (exists(join(input.path, "temp"))) {
      await input.assertAuthorized?.();
      archive(
        join(input.path, "temp"),
        exists(join(input.archiveRoot, "temp")) ? `temp-${randomUUID()}` : "temp",
      );
    }
    await input.phase?.("evidence-preserved", recoveryIds, archives);
    if (await input.inUse()) throw new Error("Workspace is still in use.");
    if (beforeDetachment && !input.allowDirty) {
      if (links.some((link) => exists(link.path)) || (await workspaceHasLinks(input.path)))
        throw new Error("Dependency links changed during cleanup.");
      const afterDetachment = await sourceState(input.path, trackedLinks);
      if (afterDetachment.fingerprint !== beforeDetachment.fingerprint)
        throw new Error("Source changed during link detachment; preview again.");
    }
    if (input.recovering && exists(input.path)) {
      if (exists(join(input.path, ".git"))) {
        const state = await sourceState(input.path, priorTrackedLinks);
        if (state.status || (input.fingerprint && state.fingerprint !== input.fingerprint))
          throw new Error(
            "Cleanup blocked: uncommitted changes or changed source; owner preview required.",
          );
      }
      // Preserve every remaining byte, including edits made after the prior preservation.
      await validateWorkspaceCleanupPaths(input.managedRoot, input.path);
      if (await workspaceHasLinks(input.path))
        throw new Error("Links appeared during recovery; cleanup remains blocked.");
      await input.assertAuthorized?.();
      archive(input.path, `recovered-directory-${randomUUID()}`);
    }
    // A missing directory completes removal. Git may retain its stale registration.
    const directoryAlreadyMissing = await entryMissing(input.path);
    if (registered && !directoryAlreadyMissing) {
      await input.assertAuthorized?.();
      try {
        await mutateWorktreeMembership(input.projectCwd, [
          "worktree",
          "remove",
          ...(input.allowDirty || trackedLinks.size > 0 ? ["--force"] : []),
          "--",
          input.path,
        ]);
      } catch (error) {
        // Git can unregister first or partially delete. Preserve remnants, never recurse through them.
        await validateWorkspaceCleanupPaths(input.managedRoot, input.path);
        // A registered checkout may have been refused because new source appeared,
        // or may be partially deleted. Keep it fenced for explicit journal recovery.
        if (
          (await registrations(input.projectCwd)).some((r) => sameWorkspacePath(r.path, input.path))
        )
          throw error;
        if (exists(input.path)) {
          if (await workspaceHasLinks(input.path))
            throw new Error("Links appeared during removal; cleanup remains blocked.");
          await input.assertAuthorized?.();
          archive(input.path, `remaining-${randomUUID()}`);
        }
        if (
          (await registrations(input.projectCwd)).some((r) => sameWorkspacePath(r.path, input.path))
        ) {
          await input.assertAuthorized?.();
          await mutateWorktreeMembership(input.projectCwd, [
            "worktree",
            "remove",
            "--",
            input.path,
          ]).catch(() => {
            throw error;
          });
        }
      }
    } else if (exists(input.path)) {
      await input.assertAuthorized?.();
      archive(input.path, `remaining-${randomUUID()}`);
    }
    await input.phase?.("git-removed", recoveryIds, archives);
    if (
      !(await entryMissing(input.path)) ||
      (!directoryAlreadyMissing &&
        (await registrations(input.projectCwd)).some((r) => sameWorkspacePath(r.path, input.path)))
    )
      throw new Error("Cleanup reconciliation pending; retry after handles unlock.");
    await input.phase?.("reconciled", recoveryIds, archives);
    return { archives, recoveryIds };
  });
}

export interface WorkspaceCleanupDependencies {
  assertAuthorized?(): Promise<void>;
  withRemovalLease?<T>(
    path: string,
    run: (assertLease: () => void) => Promise<T>,
    project: () => Promise<string>,
  ): Promise<T>;
  /** True while the Host holds unsaved editor text inside the folder; a removal never starts then. */
  unsavedEditors?(path: string): Promise<boolean>;
  /** @internal Only the existing failed removal's blocked metadata, never filesystem work. */
  recoveryBookkeeping?<T>(work: () => Promise<T>): Promise<T>;
  registry: Pick<
    WorkspaceRegistry,
    "get" | "update" | "saveOperation" | "getOperation" | "findOperation" | "listOperations"
  >;
  reservations: ExecutionActivityReservations;
  /** Sibling worktrees (other repositories) of the workspace; retired together with it. */
  siblings?(
    workspace: ManagedWorkspace,
  ): Promise<{ repository: string; path: string; branch: string }[]>;
  /** Resolve recorded materialization root, project checkout and private recovery root (not a changed policy root). */
  location(
    workspace: ManagedWorkspace,
  ): Promise<{ projectCwd: string; managedRoot: string; archiveRoot: string }>;
  storageStatus: WorkspaceRemovalService["storageStatus"];
  /** Re-resolve current policy, pin, lifecycle and timestamp immediately before automatic apply. */
  retentionEligible(workspace: ManagedWorkspace): Promise<boolean>;
  authorize(owner: WorkspaceOwnerAuthorization, workspace: ManagedWorkspace): Promise<boolean>;
  now?(): number;
}

/** S4 journal extension; registry adapters must persist it verbatim. Missing metadata fails closed. */
export type WorkspaceRemovalJournal = WorkspaceRemovalOperation & {
  automatic?: boolean;
  workspaceRevision?: number;
  archiveRoot?: string;
  detachedTrackedLinks?: Record<string, string>;
};
type RemovalJournal = WorkspaceRemovalJournal;

export function createWorkspaceRemovalService(
  deps: WorkspaceCleanupDependencies,
): WorkspaceRemovalService {
  const plans = new Map<string, WorkspaceCleanupPlan>();
  const now = deps.now ?? Date.now;
  const get = async (id: string) => {
    const w = await deps.registry.get({ workspaceId: id });
    if (!w) throw new Error("Unknown managed workspace.");
    return w;
  };
  const requireRevision = (w: ManagedWorkspace, revision: number) => {
    if (w.revision !== revision) throw new Error("Workspace revision changed.");
  };
  const service: WorkspaceRemovalService = {
    async plan(request) {
      const workspace = await get(request.workspaceId);
      requireRevision(workspace, request.expectedRevision);
      const location = await deps.location(workspace);
      const blockers: string[] = [];
      let head = "",
        fingerprint = "",
        dirty = false,
        links: Link[] = [];
      try {
        await validateWorkspaceCleanupPaths(location.managedRoot, workspace.path);
        const missing = await entryMissing(workspace.path);
        const listed = await registrations(location.projectCwd);
        const registered = listed.find((r) => sameWorkspacePath(r.path, workspace.path));
        if (
          (!registered && !missing) ||
          registered?.main ||
          (registered && (registered.branch !== workspace.branchRef || registered.locked))
        )
          throw new Error("Managed ownership/branch/registration is invalid or locked.");
        if (missing) {
          // Nothing is left to inventory, fingerprint or preserve; apply prunes the stale row only.
          head = registered?.head ?? "";
        } else {
          const common = resolve(
            workspace.path,
            (await git(workspace.path, ["rev-parse", "--git-common-dir"])).trim(),
          );
          if (!sameWorkspacePath(common, workspace.repositoryId))
            throw new Error("Workspace repository identity changed.");
          links = await inventoryWorkspaceLinks(workspace.path);
          if (links.some((l) => l.kind === "unsafe"))
            throw new Error("Unsafe or unknown reparse point blocks cleanup.");
          const state = await sourceState(workspace.path);
          head = state.head;
          fingerprint = state.fingerprint;
          dirty = !!state.status;
          if (state.branch !== workspace.branchRef) throw new Error("Workspace branch changed.");
        }
        if ((await deps.reservations.list(workspace.id)).length)
          throw new Error("Workspace is still in use.");
        if (workspace.state === "active") throw new Error("Active workspace cannot be removed.");
        if (!missing && (await deps.unsavedEditors?.(workspace.path)))
          throw new Error(UNSAVED_EDITORS_MESSAGE);
        // Siblings keep the primary's safety: locked, re-pointed or dirty ones block the removal.
        for (const sibling of (await deps.siblings?.(workspace)) ?? []) {
          const blocker = await siblingBlocker(sibling);
          if (blocker) throw new Error(blocker);
        }
      } catch (error) {
        blockers.push(error instanceof Error ? error.message : String(error));
      }
      const plan: WorkspaceCleanupPlan = {
        token: randomUUID(),
        expiresAt: now() + 5 * 60_000,
        workspaceId: workspace.id,
        expectedRevision: workspace.revision,
        path: workspace.path,
        branchRef: workspace.branchRef,
        head,
        statusFingerprint: fingerprint,
        dirty,
        preservationRequired: dirty,
        blockers,
        links,
      };
      for (const [token, previous] of plans) if (previous.expiresAt <= now()) plans.delete(token);
      plans.set(plan.token, structuredClone(plan));
      return plan;
    },
    async apply(request, authority, assertLease?: () => void) {
      const existing = await deps.registry.findOperation({
        workspaceId: request.workspaceId,
        kind: "removal",
        idempotencyKey: request.idempotencyKey,
      });
      if (existing) {
        if (
          existing.kind !== "removal" ||
          existing.plan.token !== request.planToken ||
          existing.expectedRevision !== request.expectedRevision
        )
          throw new Error("Idempotency key payload changed.");
        if (existing.receipt) return existing.receipt;
        throw new Error("Removal is pending; reconcile its operation before retrying.");
      }
      const plan = plans.get(request.planToken);
      if (
        !plan ||
        plan.expiresAt < now() ||
        plan.workspaceId !== request.workspaceId ||
        plan.expectedRevision !== request.expectedRevision
      )
        throw new Error("Cleanup plan expired or changed; preview again.");
      const w = await get(request.workspaceId);
      requireRevision(w, request.expectedRevision);
      if (plan.blockers.length) throw new Error(plan.blockers.join(" "));
      const scheduler = "kind" in authority;
      if (
        scheduler
          ? plan.dirty || !(await deps.retentionEligible(w))
          : !(await deps.authorize(authority, w))
      )
        throw new Error(
          plan.dirty
            ? "Cleanup blocked: uncommitted changes"
            : "Cleanup is not authorized or eligible.",
        );
      if (!scheduler) {
        // A renewed authenticated preview may supersede a blocked operation on
        // an intact checkout. Retain all earlier archives/refs and settle its fence.
        for (const previous of await deps.registry.listOperations(w.id)) {
          if (previous.kind !== "removal" || previous.phase !== "blocked") continue;
          if (previous.plan.path !== plan.path || previous.plan.branchRef !== plan.branchRef)
            throw new Error("Blocked removal ownership changed.");
          const fence = await deps.reservations.reserve({
            workspaceId: w.id,
            operationId: previous.id,
            purpose: "removal",
            expectedRevision: w.revision,
          });
          await deps.registry.saveOperation(
            {
              ...previous,
              phase: "complete",
              resumePhase: undefined,
              updatedAt: now(),
              receipt: {
                operationId: previous.id,
                workspaceId: w.id,
                directoryState: "blocked",
                workspaceRevision: w.revision,
                retainedBranchRef: w.branchRef,
                recoveryIds: previous.recoveryIds,
              },
            },
            "blocked",
          );
          await deps.reservations.release(fence.id);
        }
      }
      const op: RemovalJournal = {
        ...request,
        id: randomUUID(),
        kind: "removal",
        phase: "prepared",
        createdAt: now(),
        updatedAt: now(),
        plan,
        recoveryIds: [],
        automatic: scheduler,
      };
      const start = async (lease?: () => void) => {
        lease?.();
        // The last check runs inside the lease: unsaved text may have arrived since the preview.
        if (await deps.unsavedEditors?.(plan.path)) throw new Error(UNSAVED_EDITORS_MESSAGE);
        await deps.registry.saveOperation(op, null);
        return execute(op, false, scheduler, lease);
      };
      return !assertLease && deps.withRemovalLease
        ? deps.withRemovalLease(plan.path, start, async () => (await deps.location(w)).projectCwd)
        : start(assertLease);
    },
    async status({ workspaceId }) {
      const workspace = await get(workspaceId);
      const plan =
        workspace.directoryState === "removed"
          ? null
          : await service.plan({ workspaceId, expectedRevision: workspace.revision });
      return {
        // Status exposes the blocked directory state without silently consuming a caller revision.
        workspace:
          plan?.dirty || plan?.blockers.length
            ? { ...workspace, directoryState: "blocked" }
            : workspace,
        operations: await deps.registry.listOperations(workspaceId),
      };
    },
    storageStatus: deps.storageStatus,
    async detachDependencyLinks(request) {
      const operations = await deps.registry.listOperations(request.workspaceId);
      let op: RemovalJournal | undefined = operations.find(
        (candidate): candidate is WorkspaceRemovalOperation =>
          candidate.kind === "removal" &&
          candidate.reservationId === request.reservationId &&
          candidate.plan.token === request.planToken &&
          candidate.phase === "reserved",
      );
      if (!op) throw new Error("No reserved removal operation matches this plan.");
      const w = await get(request.workspaceId);
      requireRevision(w, op.workspaceRevision ?? op.expectedRevision);
      const reservation = await deps.reservations.reserve({
        workspaceId: w.id,
        operationId: op.id,
        purpose: "removal",
        expectedRevision: w.revision,
      });
      if (reservation.id !== request.reservationId) throw new Error("Removal reservation changed.");
      const location = await deps.location(w);
      await validateWorkspaceCleanupPaths(location.managedRoot, w.path);
      const priorTracked = await restoreMissingTrackedLinks(w.path, op.detachedTrackedLinks);
      if ((await sourceState(w.path, priorTracked)).fingerprint !== op.plan.statusFingerprint)
        throw new Error("Cleanup fingerprint changed; preview again.");
      const links = await inventoryWorkspaceLinks(w.path);
      if (links.some((link) => link.kind === "unsafe"))
        throw new Error("Unsafe or unknown reparse point blocks cleanup.");
      const tracked = await captureTrackedLinks(w.path, links);
      if (Object.keys(tracked).length > 0) {
        const merged = { ...op.detachedTrackedLinks, ...tracked };
        if (JSON.stringify(merged) !== JSON.stringify(op.detachedTrackedLinks)) {
          const withLinks: RemovalJournal = {
            ...op,
            detachedTrackedLinks: merged,
            updatedAt: now(),
          };
          await deps.registry.saveOperation(withLinks, "reserved");
          op = withLinks;
        }
      }
      const detachedPaths = detachWorkspaceLinks(location.managedRoot, links);
      await deps.registry.saveOperation(
        { ...op, phase: "links-detached", updatedAt: now() },
        "reserved",
      );
      return { detachedPaths };
    },
    async recover(operationId) {
      const op = await deps.registry.getOperation(operationId);
      if (!op || op.kind !== "removal") throw new Error("Unknown removal operation.");
      if (op.phase !== "complete") {
        if (!deps.withRemovalLease)
          throw new Error("Recovery requires a fresh desktop removal lease. Reconnect and retry.");
        await deps.withRemovalLease(
          op.plan.path,
          async (assertLease) => {
            assertLease();
            await execute(op, true, undefined, assertLease);
          },
          async () => (await deps.location(await get(op.workspaceId))).projectCwd,
        );
      }
      return (await deps.registry.getOperation(operationId))!;
    },
  };
  async function execute(
    op: RemovalJournal,
    recovering: boolean,
    scheduler = op.automatic !== false,
    assertLease?: () => void,
  ) {
    let w = await get(op.workspaceId);
    const phase = op.phase === "blocked" ? op.resumePhase : op.phase;
    // Only a durable post-preservation journal permits recovery of partial Git deletions.
    const partial =
      recovering && ["evidence-preserved", "git-removed", "reconciled"].includes(phase ?? "");
    const save = async (next: WorkspaceRemovalOperation["phase"]) => {
      const previous = op.phase;
      const saved = {
        ...op,
        phase: next,
        updatedAt: now(),
        error: undefined,
        resumePhase: undefined,
      };
      await deps.registry.saveOperation(saved, previous);
      op = saved;
    };
    try {
      if (!op.reservationId) {
        const reservation = await deps.reservations.reserve({
          workspaceId: op.workspaceId,
          operationId: op.id,
          purpose: "removal",
          expectedRevision: w.revision,
        });
        op.reservationId = reservation.id;
      } else {
        // Reacquire the fence after process restart before any recovery I/O.
        const reservation = await deps.reservations.reserve({
          workspaceId: op.workspaceId,
          operationId: op.id,
          purpose: "removal",
          expectedRevision: w.revision,
        });
        op.reservationId = reservation.id;
      }
      // Do not roll the durable recovery phase backwards on restart.
      await save(partial ? phase! : "reserved");
      w = await get(op.workspaceId);
      if (scheduler && w.directoryState !== "removed" && !(await deps.retentionEligible(w)))
        throw new Error("Cleanup is no longer eligible.");
      if (w.state === "active" || w.path !== op.plan.path || w.branchRef !== op.plan.branchRef)
        throw new Error("Workspace changed since cleanup preview.");
      if (!partial) {
        // Recover a crash between the registry transition and its journal save.
        if (
          recovering &&
          op.workspaceRevision === undefined &&
          w.directoryState === "removing" &&
          w.revision === op.expectedRevision + 1
        )
          op.workspaceRevision = w.revision;
        requireRevision(w, op.workspaceRevision ?? op.expectedRevision);
        if (w.path !== op.plan.path || w.branchRef !== op.plan.branchRef)
          throw new Error("Workspace changed since cleanup preview.");
      }
      if (w.directoryState !== "removing" && w.directoryState !== "removed") {
        w = await deps.registry.update({
          workspaceId: w.id,
          expectedRevision: w.revision,
          idempotencyKey: `${op.id}:removing:${w.revision}`,
          reservationId: op.reservationId!,
          changes: { directoryState: "removing" },
        });
        op.workspaceRevision = w.revision;
        await save(partial ? phase! : "reserved");
      }
      const location = await deps.location(w);
      const archiveRoot = op.archiveRoot ?? join(location.archiveRoot, op.id);
      op.archiveRoot = archiveRoot;
      await save(op.phase);
      // Refuse before the primary is touched: a dirty sibling must not leave a half-removed workspace.
      for (const sibling of (await deps.siblings?.(w)) ?? []) {
        const blocker = await siblingBlocker(sibling);
        if (blocker) throw new Error(blocker);
      }
      await guardedRemoveWorkspace({
        assertAuthorized: async () => {
          await deps.assertAuthorized?.();
          assertLease?.();
        },
        ...location,
        archiveRoot,
        path: op.plan.path,
        branchRef: op.plan.branchRef,
        head: op.plan.head,
        operationId: op.id,
        allowDirty: op.plan.preservationRequired,
        fingerprint: op.plan.statusFingerprint,
        recovering: partial,
        detachedTrackedLinks: op.detachedTrackedLinks,
        beforeDetach: async (tracked) => {
          if (Object.keys(tracked).length === 0) return;
          const merged = { ...op.detachedTrackedLinks, ...tracked };
          if (JSON.stringify(merged) === JSON.stringify(op.detachedTrackedLinks)) return;
          const previous = op.phase;
          const saved = {
            ...op,
            detachedTrackedLinks: merged,
            updatedAt: now(),
            error: undefined,
            resumePhase: undefined,
          };
          await deps.registry.saveOperation(saved, previous);
          op = saved;
        },
        inUse: async () => (await deps.reservations.list(w.id)).length > 0,
        phase: async (next, ids, archives) => {
          op.recoveryIds = [...new Set([...op.recoveryIds, ...ids, ...archives])];
          if (partial && (next === "links-detached" || next === "evidence-preserved")) return;
          await save(next);
        },
      });
      // Retired with the primary; each keeps its branch like the primary does. Idempotent, so a
      // recovered removal repeats it safely.
      for (const sibling of (await deps.siblings?.(w)) ?? []) {
        await deps.assertAuthorized?.();
        assertLease?.();
        await removeSiblingWorktree(sibling);
      }
      w = await deps.registry.update({
        workspaceId: w.id,
        expectedRevision: op.workspaceRevision ?? w.revision,
        idempotencyKey: `${op.id}:removed`,
        reservationId: op.reservationId!,
        changes: { directoryState: "removed" },
      });
      op.receipt = {
        operationId: op.id,
        workspaceId: w.id,
        directoryState: "removed",
        workspaceRevision: w.revision,
        retainedBranchRef: op.plan.branchRef,
        recoveryIds: op.recoveryIds,
        evidenceArchivePath: archiveRoot,
      };
      await save("complete");
      await deps.reservations.release(op.reservationId!);
      return op.receipt!;
    } catch (error) {
      const preserveBlocked = async () => {
        const previous = op.phase;
        if (op.reservationId) {
          const fresh = await get(op.workspaceId);
          if (fresh.directoryState !== "removed" && fresh.directoryState !== "blocked") {
            const blocked = await deps.registry.update({
              workspaceId: fresh.id,
              expectedRevision: fresh.revision,
              idempotencyKey: `${op.id}:blocked:${fresh.revision}`,
              reservationId: op.reservationId,
              changes: { directoryState: "blocked" },
            });
            op.workspaceRevision = blocked.revision;
          }
        }
        op = {
          ...op,
          phase: "blocked",
          resumePhase: (previous === "blocked"
            ? op.resumePhase
            : previous) as WorkspaceRemovalOperation["resumePhase"],
          updatedAt: now(),
          error: {
            code: "CLEANUP_BLOCKED",
            message: error instanceof Error ? error.message : String(error),
          },
        };
        await deps.registry.saveOperation(op, previous);
      };
      try {
        if (deps.recoveryBookkeeping) await deps.recoveryBookkeeping(preserveBlocked);
        else await preserveBlocked();
      } catch (bookkeepingError) {
        if (error instanceof Error) {
          try {
            Object.defineProperty(error, "cleanupError", { value: bookkeepingError });
          } catch {
            /* Preserve original failure even for frozen errors. */
          }
        }
      }
      // Fence remains held. Startup adapters also consult unfinished durable operations.
      throw error;
    }
  }
  return service;
}
