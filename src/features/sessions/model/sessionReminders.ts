import { useEffect, useSyncExternalStore } from "react";
import { formatDate, t } from "../../../shared/i18n";
import {
  SESSION_REMINDERS_CAPABILITY,
  type SessionRemindersListResult,
} from "../../../shared/model/host-contracts/session-reminders";
import {
  cachedRemoteCapabilities,
  classifyCommandFailure,
  loadRemoteCapabilities,
  remoteMachineFor,
  remoteRequest,
  remoteSessionFor,
  subscribeRemoteCapabilities,
} from "../../connections/public/connections";
import { parseRemotePath } from "../../connections/public/remoteProjects";
import {
  isBackgroundPollingSuspended,
  subscribeBackgroundPollingState,
  subscribeRemoteRecovered,
} from "../../connections/public/remoteHealth";
import {
  localHostRequest,
  localHostSessionRow,
  whenLocalHostIndexed,
} from "../../connections/public/localHost";
import type { RemoteMachine } from "../../connections/public/protocol";
import type { HarnessId } from "./session";

export type SessionReminder = {
  sessionId: string;
  dueAt: number;
  firedAt: number | null;
  title: string;
  harness: HarnessId;
  cwd: string;
};

export type ReminderTarget = Pick<SessionReminder, "sessionId" | "dueAt">;

export type ReminderSupport = "supported" | "pending" | "unsupported" | "disconnected";

export type ReminderOwnerOutcome = {
  /** Remote environment ID, or `undefined` for this computer's local Host. */
  owner?: string;
  /** Human-readable machine name when known. */
  ownerLabel?: string;
  sessionIds: string[];
  status: "confirmed" | "failed" | "uncertain";
  error?: unknown;
};

export class ReminderEditError extends Error {
  constructor(
    message: string,
    readonly outcomes: readonly ReminderOwnerOutcome[],
  ) {
    super(message);
    this.name = "ReminderEditError";
  }
}

export function reminderTime(preset: string, now = new Date()): number | null {
  if (preset === "reminder:1h") return now.getTime() + 60 * 60 * 1000;
  if (preset === "reminder:3h") return now.getTime() + 3 * 60 * 60 * 1000;
  const date = new Date(now);
  if (preset === "reminder:evening") {
    date.setHours(18, 0, 0, 0);
  } else if (preset === "reminder:tomorrow") {
    date.setDate(date.getDate() + 1);
    date.setHours(9, 0, 0, 0);
  } else if (preset === "reminder:next-week") {
    date.setDate(date.getDate() + ((8 - date.getDay()) % 7 || 7));
    date.setHours(9, 0, 0, 0);
  } else {
    return null;
  }
  return date.getTime() > now.getTime() ? date.getTime() : null;
}

export function formatReminderTime(dueAt: number): string {
  return formatReminderTimeWith(dueAt, formatDate);
}

export function formatReminderTimeWith(
  dueAt: number,
  formatDate: (value: number, options: Intl.DateTimeFormatOptions) => string,
): string {
  return formatDate(dueAt, {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

/** Local ids stay unchanged (including in old banners). A remote id travels with its
 * environment through selections, notices and native clicks, never a tab or a folder name. */
export function reminderSessionId(session: { cwd: string; id: string }): string {
  return reminderSessionIdWith(session, remoteSessionFor);
}

/** `reminderSessionId` for render, with the tab bindings from `useRemoteSessionBindings`. */
export function reminderSessionIdWith(
  { cwd, id }: { cwd: string; id: string },
  sessionFor: (shellId: string) => string | undefined,
): string {
  const owner = parseRemotePath(cwd);
  return owner ? remoteReminderId(owner.environmentId, sessionFor(id) ?? id) : id;
}

// Wire ids always begin with an alphanumeric character. macOS ends the native
// notification target at the first slash, so escape both wire ids.
export function remoteReminderId(owner: string, id: string) {
  return `@${encodeURIComponent(owner)}:${encodeURIComponent(id)}`;
}

export function reminderOwner(id: string) {
  return id.startsWith("@") ? decodeURIComponent(id.slice(1, id.indexOf(":"))) : undefined;
}

const failedCapabilityEnvironments = new Set<string>();
const failedCapabilityListeners = new Set<() => void>();

function notifyFailedCapabilities() {
  for (const listener of failedCapabilityListeners) listener();
}

function subscribeFailedCapabilities(listener: () => void) {
  failedCapabilityListeners.add(listener);
  return () => {
    failedCapabilityListeners.delete(listener);
  };
}

function markCapabilityProbeFailed(environmentId: string) {
  if (failedCapabilityEnvironments.has(environmentId)) return;
  failedCapabilityEnvironments.add(environmentId);
  notifyFailedCapabilities();
}

function clearCapabilityProbeFailed(environmentId: string) {
  if (!failedCapabilityEnvironments.delete(environmentId)) return;
  notifyFailedCapabilities();
}

export function reminderSupport({ cwd }: { cwd: string }): ReminderSupport {
  const owner = parseRemotePath(cwd);
  if (!owner) return "supported";
  if (isBackgroundPollingSuspended(owner.environmentId)) return "disconnected";
  const capabilities = cachedRemoteCapabilities(owner.environmentId);
  if (capabilities) {
    return capabilities.includes(SESSION_REMINDERS_CAPABILITY) ? "supported" : "unsupported";
  }
  if (failedCapabilityEnvironments.has(owner.environmentId)) return "disconnected";
  return "pending";
}

export function supportsReminders(row: { cwd: string }): boolean {
  return reminderSupport(row) === "supported";
}

export function combinedReminderSupport(rows: readonly { cwd: string }[]): ReminderSupport | null {
  if (!rows.length) return null;
  let state: ReminderSupport = "supported";
  for (const row of rows) {
    const next = reminderSupport(row);
    if (next === "unsupported") return "unsupported";
    if (next === "disconnected") state = "disconnected";
    else if (next === "pending" && state === "supported") state = "pending";
  }
  return state;
}

/**
 * Reactively resolves reminder support for one or more rows (including mixed local/remote
 * selections). Loads uncached remote capabilities when `active` is true so menus enable as
 * soon as capabilities arrive, and stays disabled while pending, unsupported or disconnected.
 */
export function useRemindersSupport(
  rows: readonly { cwd: string }[],
  active: boolean,
): ReminderSupport | null {
  const environments = [
    ...new Set(
      rows
        .map((row) => parseRemotePath(row.cwd)?.environmentId)
        .filter((id): id is string => Boolean(id)),
    ),
  ].sort();
  const scope = environments.join("\n");
  const subscribe = (listener: () => void) => {
    const stopCapabilities = subscribeRemoteCapabilities(listener);
    const stopPolling = subscribeBackgroundPollingState(listener);
    const stopFailed = subscribeFailedCapabilities(listener);
    return () => {
      stopCapabilities();
      stopPolling();
      stopFailed();
    };
  };
  const snapshot = () => combinedReminderSupport(rows);
  const state = useSyncExternalStore(subscribe, snapshot, snapshot);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Load uncached remote reminder capabilities while the reminder menu is open and on reconnect.
  useEffect(() => {
    if (!active || !scope) return;
    let cancelled = false;
    const ids = scope.split("\n");
    const wasSuspended = new Map(ids.map((id) => [id, isBackgroundPollingSuspended(id)]));
    const probeMissing = (onlyEnv?: string, clearFailure = false) => {
      for (const environmentId of ids) {
        if (onlyEnv && onlyEnv !== environmentId) continue;
        if (clearFailure) clearCapabilityProbeFailed(environmentId);
        if (isBackgroundPollingSuspended(environmentId)) continue;
        if (cachedRemoteCapabilities(environmentId)) {
          clearCapabilityProbeFailed(environmentId);
          continue;
        }
        void loadRemoteCapabilities(environmentId).then(
          (capabilities) => {
            if (cancelled) return;
            if (capabilities) clearCapabilityProbeFailed(environmentId);
            else markCapabilityProbeFailed(environmentId);
          },
          () => {
            if (cancelled) return;
            markCapabilityProbeFailed(environmentId);
          },
        );
      }
    };
    probeMissing(undefined, true);
    const stopRecovered = subscribeRemoteRecovered((recoveredEnv) => {
      probeMissing(recoveredEnv, true);
    });
    const stopCapabilities = subscribeRemoteCapabilities(() => {
      for (const environmentId of ids) {
        if (cachedRemoteCapabilities(environmentId)) clearCapabilityProbeFailed(environmentId);
      }
    });
    const stopPolling = subscribeBackgroundPollingState(() => {
      for (const environmentId of ids) {
        const suspended = isBackgroundPollingSuspended(environmentId);
        const resumed = wasSuspended.get(environmentId) === true && !suspended;
        wasSuspended.set(environmentId, suspended);
        if (resumed) probeMissing(environmentId, true);
      }
    });
    return () => {
      cancelled = true;
      stopRecovered();
      stopCapabilities();
      stopPolling();
    };
  }, [active, scope]);

  return state;
}

export function reminderHostId(id: string): string {
  return id.startsWith("@") ? decodeURIComponent(id.slice(id.indexOf(":") + 1)) : id;
}

const unavailable = () => new Error(t("Connect this project’s machine to load its sessions."));
const unsupported = () =>
  new Error(
    t(
      "Update bycoda Host in Settings → Devices & sharing to use this on projects on another machine.",
    ),
  );

type ReminderMachineResolution =
  | { status: "supported"; machine: RemoteMachine }
  | { status: "unsupported" }
  | { status: "disconnected" };

async function reminderMachine(environmentId: string): Promise<ReminderMachineResolution> {
  if (isBackgroundPollingSuspended(environmentId)) return { status: "disconnected" };
  const machine = await remoteMachineFor(environmentId);
  if (!machine) return { status: "disconnected" };
  const capabilities = await loadRemoteCapabilities(environmentId);
  if (!capabilities) {
    markCapabilityProbeFailed(environmentId);
    return { status: "disconnected" };
  }
  clearCapabilityProbeFailed(environmentId);
  return capabilities.includes(SESSION_REMINDERS_CAPABILITY)
    ? { status: "supported", machine }
    : { status: "unsupported" };
}

export async function listRemoteReminders(
  environmentId: string,
): Promise<SessionRemindersListResult | null> {
  const resolved = await reminderMachine(environmentId);
  if (resolved.status === "unsupported") return null;
  if (resolved.status === "disconnected") throw unavailable();
  return remoteRequest<SessionRemindersListResult>(
    resolved.machine.id,
    "sessionReminders.list",
    {},
    false,
    false,
    environmentId,
  );
}

/** The Host's reminders, labelled from its session index; a reminder whose conversation is gone is dropped. */
export async function listReminders(): Promise<SessionReminder[]> {
  const { reminders } = await localHostRequest<SessionRemindersListResult>("sessionReminders.list");
  // The first heartbeat can arrive before the local session index is ready.
  if (reminders.length) await whenLocalHostIndexed();
  return reminders.flatMap((reminder) => {
    const row = localHostSessionRow(reminder.sessionId);
    if (!row) return [];
    return [
      {
        sessionId: reminder.sessionId,
        dueAt: reminder.dueAt,
        firedAt: reminder.firedAt ?? null,
        title: row.summary.title,
        harness: row.summary.harness as HarnessId,
        cwd: row.cwd,
      },
    ];
  });
}

async function editReminders(
  ids: readonly string[],
  method: "sessionReminders.set" | "sessionReminders.clear",
  change: { dueAt: number } | { expectedDueAt?: number },
): Promise<void> {
  const groups = new Map<string | undefined, Set<string>>();
  for (const id of ids) {
    const owner = reminderOwner(id);
    const group = groups.get(owner) ?? new Set<string>();
    group.add(reminderHostId(id));
    groups.set(owner, group);
  }
  // Resolve every owner before sending any part of a mixed selection so a failed
  // preflight never performs partial writes or falls back to this computer.
  const edits = await Promise.all(
    [...groups].map(async ([owner, group]) => {
      const sessionIds = [...group];
      const params = { sessionIds, ...change };
      if (!owner) {
        return {
          owner: undefined as string | undefined,
          ownerLabel: undefined as string | undefined,
          sessionIds,
          run: () => localHostRequest(method, params, true),
        };
      }
      const resolved = await reminderMachine(owner);
      if (resolved.status === "unsupported") throw unsupported();
      if (resolved.status === "disconnected") throw unavailable();
      return {
        owner,
        ownerLabel: resolved.machine.name?.trim() || owner,
        sessionIds,
        run: () => remoteRequest(resolved.machine.id, method, params, false, true, owner),
      };
    }),
  );
  const settled = await Promise.allSettled(edits.map((edit) => edit.run()));
  const outcomes: ReminderOwnerOutcome[] = settled.map((result, index) => {
    const edit = edits[index]!;
    if (result.status === "fulfilled") {
      return {
        owner: edit.owner,
        ownerLabel: edit.ownerLabel,
        sessionIds: edit.sessionIds,
        status: "confirmed",
      };
    }
    const failureClass = classifyCommandFailure(result.reason);
    return {
      owner: edit.owner,
      ownerLabel: edit.ownerLabel,
      sessionIds: edit.sessionIds,
      status: failureClass === "uncertain" ? "uncertain" : "failed",
      error: result.reason,
    };
  });
  const firstProblem = outcomes.find((entry) => entry.status !== "confirmed");
  if (!firstProblem) return;
  const detail =
    firstProblem.error instanceof Error
      ? firstProblem.error.message
      : String(firstProblem.error ?? t("Could not update this reminder."));
  throw new ReminderEditError(detail, outcomes);
}

export async function setReminders(sessionIds: readonly string[], dueAt: number): Promise<void> {
  await editReminders(sessionIds, "sessionReminders.set", { dueAt });
}

export async function clearReminders(
  sessionIds: readonly string[],
  expectedDueAt?: number,
): Promise<void> {
  await editReminders(
    sessionIds,
    "sessionReminders.clear",
    expectedDueAt === undefined ? {} : { expectedDueAt },
  );
}
