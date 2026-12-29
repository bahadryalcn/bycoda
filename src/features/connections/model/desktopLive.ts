import { invoke } from "@tauri-apps/api/core";
import type { DesktopProjectDirectory } from "./protocol";
import type {
  RemoteGroupLockJob,
  RemoteGroupLockReply,
} from "../../group-lock/public/remoteGroupLock";
import {
  REMOTE_INBOX_VERSION,
  isMessageOperation,
  safeInboxError,
  type DesktopInboxJob,
  type DesktopInboxPayload,
} from "../../inbox/public/remoteInbox";
import { notifyRemindersChanged } from "../../../shared/lib/remindersChanged";
import { executeDesktopInboxOperation, type DesktopInboxRunner } from "./desktopInboxOperation";

export { executeDesktopInboxOperation, type DesktopInboxRunner };

export const DESKTOP_LIVE_CAPABILITY = "sessions.desktopLive";
export const DESKTOP_LIVE_MS = 600;
/** While nothing is waiting to be answered, an empty heartbeat is repeated this rarely. It must
 * stay well under the Host's stale threshold (DESKTOP_BEAT_STALE_MS). */
export const DESKTOP_LIVE_IDLE_MS = 5_000;
/** After inbox work from a phone arrives or is answered, a phone is browsing: its next request
 * (a filter, a detail, a board) is picked up within DESKTOP_LIVE_MS instead of the idle gap. */
export const DESKTOP_INBOX_ACTIVE_MS = 60_000;

export function supportsDesktopLive(capabilities: string[] | undefined): boolean {
  return !!capabilities?.includes(DESKTOP_LIVE_CAPABILITY);
}

/**
 * What this desktop app tells the Host it is doing: it is alive, someone is present, which
 * folders it has open (the project directory), and the answers to the jobs only this window can
 * run (phone unlocks, inbox reads, worktree removal checks). Sessions are not part of it: the
 * Host owns every session.
 */
export type DesktopLivePayload = {
  removalLeaseReplies?: DesktopRemovalLeaseReply[];
  projectDirectory?: DesktopProjectDirectory;
  /** Omit directory contents only after the host acknowledges this revision. */
  projectDirectoryRevision?: string;
  /** Phone unlock verdicts, and the epoch/lifetime whose change ends every phone's unlock. */
  groupLock?: {
    version: 1;
    epoch: string;
    lifetimeId?: string;
    replies: RemoteGroupLockReply[];
  };
  clientId?: string;
  inbox?: DesktopInboxPayload;
  /** Someone is using this window now; the Host holds phone pushes meanwhile. */
  userActive?: true;
  /** Age of the owner's last accepted voice speech; the Host counts it as presence for 2 minutes. */
  voiceActiveAgeMs?: number;
};

export type DesktopLiveResult = {
  removalLease?: { jobs: { id: string; clientId: string; path?: string }[]; acked: string[] };
  projectDirectoryRevision?: string;
  inbox?: { jobs?: DesktopInboxJob[]; acked?: string[] };
  groupLock?: { jobs?: RemoteGroupLockJob[]; acked?: string[] };
  notesRevision?: number;
  /** Moves when a session reminder is set, cleared or falls due (the Host delivers them). */
  remindersRevision?: number;
  /** Event kinds this Host pushes to phones itself; absent from older Hosts. */
  hostPush?: string[];
  /** The computer the owner uses now, in any app; absent while they are away. */
  ownerAt?: string;
};

type DesktopRemovalLeaseReply = {
  id: string;
  granted: boolean;
  release: boolean;
  /** `editors`: pending editor text could not be handed to the Host. */
  reason?: string;
};
const removalLeaseReplies = new Map<string, DesktopRemovalLeaseReply>();

/** Drops functions/undefined so the value survives the JSON bridge. */
function jsonSafe<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** When the last heartbeat was sent and whether it reported nothing. */
export type DesktopLiveBeat = {
  idleAt?: number;
  /** Until when a phone is treated as browsing the inbox (see DESKTOP_INBOX_ACTIVE_MS). */
  inboxActiveUntil?: number;
  notesRevision?: number;
  remindersRevision?: number;
  directoryFingerprint?: string;
  directorySequence?: number;
  directoryAck?: string;
  directoryResend?: boolean;
  /** The last directory serialized, so an unchanged object is not stringified again. */
  serialized?: {
    directory: DesktopProjectDirectory;
    json: string;
    revision?: string;
  };
};

/** One exchange with the Host: report presence, the project directory and finished jobs, then
 * start the jobs it returns. With a `beat`, an empty heartbeat is not repeated before
 * DESKTOP_LIVE_IDLE_MS. */
export async function runDesktopLiveTick(deps: {
  beat?: DesktopLiveBeat;
  now?: () => number;
  clientId?: string;
  userActive?: () => boolean;
  /** Age of fresh accepted speech to report (throttled by the source), else undefined. */
  voiceActiveAge?: () => number | undefined;
  /** Receives the event kinds the Host pushes to phones itself; empty when none, unreachable or failed. */
  hostPush?: (kinds: readonly string[]) => void;
  /** Receives where the owner is; undefined when away, unreachable or failed. */
  ownerAt?: (value: string | undefined) => void;
  request: (payload: DesktopLivePayload) => Promise<DesktopLiveResult | undefined>;
  /**
   * Writes pending editor edits to the Host; a removal lease for `path` is refused when it
   * rejects for a file open inside that folder.
   */
  flushEditors?: (path: string) => Promise<void>;
  projectDirectory?: () => DesktopProjectDirectory;
  inbox?: DesktopInboxRunner;
  /** Invoked when an inbox job finishes so callers can flush replies without waiting for an interval. */
  onInboxResult?: () => void;
  /** Phones' unlock requests, run with this window's password check; absent on older hosts. */
  groupLock?: {
    results: Map<string, RemoteGroupLockReply>;
    running: Set<string>;
    epoch: () => string;
    lifetimeId?: () => string | undefined;
    run: (job: RemoteGroupLockJob) => Promise<RemoteGroupLockReply>;
  };
}): Promise<void> {
  const now = deps.now ?? Date.now;
  const projectDirectory = deps.projectDirectory?.();
  let directoryFingerprint: string | undefined;
  let directoryRevision: string | undefined;
  if (projectDirectory) {
    // Directory builders return the same object while their inputs are unchanged;
    // logo previews make the JSON large, so only a new object is serialized.
    const serialized = deps.beat?.serialized;
    directoryFingerprint =
      serialized?.directory === projectDirectory
        ? serialized.json
        : JSON.stringify(projectDirectory);
    if (deps.beat) {
      directoryRevision =
        serialized?.json === directoryFingerprint ? serialized.revision : undefined;
      if (!directoryRevision) {
        deps.beat.directorySequence = (deps.beat.directorySequence ?? 0) + 1;
        directoryRevision = String(deps.beat.directorySequence);
      }
      deps.beat.serialized = {
        directory: projectDirectory,
        json: directoryFingerprint,
        revision: directoryRevision,
      };
    }
  }
  const directoryChanged =
    directoryFingerprint !== deps.beat?.directoryFingerprint || deps.beat?.directoryResend === true;
  const inboxReplies = [...(deps.inbox?.results.values() ?? [])].slice(0, 6);
  const voiceActiveAgeMs = deps.voiceActiveAge?.();
  const idle =
    voiceActiveAgeMs === undefined &&
    removalLeaseReplies.size === 0 &&
    inboxReplies.length === 0 &&
    !deps.groupLock?.results.size &&
    !deps.groupLock?.running.size &&
    !deps.inbox?.running.size;
  const inboxActive =
    deps.beat?.inboxActiveUntil !== undefined && now() < deps.beat.inboxActiveUntil;
  if (
    idle &&
    !inboxActive &&
    !directoryChanged &&
    deps.beat?.idleAt !== undefined &&
    now() - deps.beat.idleAt < DESKTOP_LIVE_IDLE_MS
  )
    return;
  const payload: DesktopLivePayload = {
    ...(projectDirectory && (!directoryRevision || deps.beat?.directoryAck !== directoryRevision)
      ? { projectDirectory }
      : {}),
    ...(directoryRevision ? { projectDirectoryRevision: directoryRevision } : {}),
    ...(deps.groupLock
      ? {
          groupLock: {
            version: 1 as const,
            epoch: deps.groupLock.epoch(),
            ...(deps.groupLock.lifetimeId?.() ? { lifetimeId: deps.groupLock.lifetimeId() } : {}),
            replies: [...deps.groupLock.results.values()].slice(0, 20),
          },
        }
      : {}),
    ...(deps.clientId ? { clientId: deps.clientId } : {}),
    ...(removalLeaseReplies.size ? { removalLeaseReplies: [...removalLeaseReplies.values()] } : {}),
    ...(deps.userActive?.() ? { userActive: true as const } : {}),
    ...(voiceActiveAgeMs !== undefined ? { voiceActiveAgeMs } : {}),
    ...(deps.inbox
      ? {
          inbox: {
            version: REMOTE_INBOX_VERSION,
            messaging: true,
            ...(inboxReplies.length ? { replies: inboxReplies } : {}),
          },
        }
      : {}),
  };
  let result: DesktopLiveResult | undefined;
  try {
    result = await deps.request(payload);
  } catch (error) {
    // The Host may no longer push these kinds: report them to the account again.
    deps.hostPush?.([]);
    deps.ownerAt?.(undefined);
    throw error;
  }
  if (deps.beat) {
    deps.beat.directoryFingerprint = directoryFingerprint;
    deps.beat.directoryAck =
      directoryRevision && result?.projectDirectoryRevision === directoryRevision
        ? directoryRevision
        : undefined;
    // A restarted host cannot acknowledge an omitted projection. Retry the
    // full privacy snapshot next beat; old hosts keep the legacy full cadence.
    deps.beat.directoryResend =
      !!projectDirectory && !payload.projectDirectory && !deps.beat.directoryAck;
  }
  deps.hostPush?.(result?.hostPush ?? []);
  deps.ownerAt?.(result?.ownerAt);
  for (const id of result?.removalLease?.acked ?? []) removalLeaseReplies.delete(id);
  for (const job of result?.removalLease?.jobs ?? []) {
    if (!deps.clientId || job.clientId !== deps.clientId || typeof job.id !== "string") continue;
    const release = job.path === undefined;
    if (!release && typeof job.path !== "string") continue;
    // The Host checks unsaved editor text against its own draft store, which lags the editors by
    // a debounce: hand the pending edits over first, and refuse the grant (reason "editors")
    // when that fails. The native command then covers terminals only.
    if (typeof job.path === "string" && deps.flushEditors) {
      const flushed = await deps.flushEditors(job.path).then(
        () => true,
        () => false,
      );
      if (!flushed) {
        removalLeaseReplies.set(job.id, { id: job.id, granted: false, release, reason: "editors" });
        continue;
      }
    }
    const granted = await invoke<void>("desktop_worktree_removal_lease", {
      clientId: deps.clientId,
      leaseId: job.id,
      path: job.path ?? null,
    }).then(
      () => true,
      () => false,
    );
    removalLeaseReplies.set(job.id, { id: job.id, granted, release });
  }
  if (deps.groupLock) {
    const runner = deps.groupLock;
    for (const id of result?.groupLock?.acked ?? []) runner.results.delete(id);
    for (const job of result?.groupLock?.jobs ?? []) {
      if (!job || typeof job.id !== "string" || runner.running.has(job.id)) continue;
      if (runner.results.has(job.id)) continue;
      runner.running.add(job.id);
      // Hashing is slow by design; keep beating while it runs. Never run a job twice.
      void Promise.resolve()
        .then(() => runner.run(job))
        .then((reply) => runner.results.set(job.id, reply))
        .catch(() => runner.results.set(job.id, { id: job.id, error: "failed" }))
        .finally(() => runner.running.delete(job.id));
    }
  }
  if (deps.inbox) {
    if ((result?.inbox?.jobs?.length ?? 0) > 0 || inboxReplies.length > 0)
      if (deps.beat) deps.beat.inboxActiveUntil = now() + DESKTOP_INBOX_ACTIVE_MS;
    for (const id of result?.inbox?.acked ?? []) deps.inbox.results.delete(id);
    if (deps.inbox.results.size > 0 && deps.beat)
      deps.beat.inboxActiveUntil = Math.max(
        deps.beat.inboxActiveUntil ?? 0,
        now() + DESKTOP_INBOX_ACTIVE_MS,
      );
    for (const job of result?.inbox?.jobs ?? []) {
      if (
        !job ||
        typeof job.id !== "string" ||
        deps.inbox.running.has(job.id) ||
        deps.inbox.results.has(job.id)
      )
        continue;
      const runner = deps.inbox;
      runner.running.add(job.id);
      // Provider HTTP may be slow. Keep heartbeating while native inbox work runs;
      // never repeat a claimed send.
      void Promise.resolve()
        .then(async () => {
          if (isMessageOperation(job.operation)) {
            const { runMobileMessage } = await import("../../messaging/public/mobileMessages");
            return runMobileMessage(job.operation, job.id, runner.invoke, job.deadline);
          }
          return executeDesktopInboxOperation(job.operation, runner, job.deadline);
        })
        .then((value) => {
          runner.results.set(job.id, { id: job.id, result: jsonSafe(value ?? null) });
        })
        .catch((error) => {
          runner.results.set(job.id, { id: job.id, error: safeInboxError(error) });
        })
        .finally(() => {
          runner.running.delete(job.id);
          while (runner.results.size > 64)
            runner.results.delete(runner.results.keys().next().value!);
          if (runner.results.size > 0) {
            if (deps.beat)
              deps.beat.inboxActiveUntil = Math.max(
                deps.beat.inboxActiveUntil ?? 0,
                now() + DESKTOP_INBOX_ACTIVE_MS,
              );
            deps.onInboxResult?.();
          }
        });
    }
    if (
      typeof result?.notesRevision === "number" &&
      Number.isSafeInteger(result.notesRevision) &&
      deps.beat
    ) {
      if (deps.beat.notesRevision !== result.notesRevision && result.notesRevision > 0)
        await deps.inbox.onNotesChanged?.();
      deps.beat.notesRevision = result.notesRevision;
    }
  }
  const reminders = result?.remindersRevision;
  if (typeof reminders === "number" && Number.isSafeInteger(reminders) && deps.beat) {
    if (deps.beat.remindersRevision !== reminders) notifyRemindersChanged();
    deps.beat.remindersRevision = reminders;
  }
  if (deps.beat) deps.beat.idleAt = idle ? now() : undefined;
}
