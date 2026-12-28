import { formatDate, t } from "../../../shared/i18n";
import {
  SESSION_REMINDERS_CAPABILITY,
  type SessionRemindersListResult,
} from "../../../shared/model/host-contracts/session-reminders";
import {
  cachedRemoteCapabilities,
  loadRemoteCapabilities,
  remoteMachineFor,
  remoteRequest,
  remoteSessionFor,
} from "../../connections/public/connections";
import { parseRemotePath } from "../../connections/public/remoteProjects";
import { isBackgroundPollingSuspended } from "../../connections/public/remoteHealth";
import {
  localHostRequest,
  localHostSessionRow,
  whenLocalHostIndexed,
} from "../../connections/public/localHost";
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

export function supportsReminders({ cwd }: { cwd: string }): boolean {
  const owner = parseRemotePath(cwd);
  return (
    !owner ||
    (cachedRemoteCapabilities(owner.environmentId)?.includes(SESSION_REMINDERS_CAPABILITY) ?? true)
  );
}

export function reminderHostId(id: string): string {
  return id.startsWith("@") ? decodeURIComponent(id.slice(id.indexOf(":") + 1)) : id;
}

const unavailable = () => new Error(t("Connect this project’s machine to load its sessions."));

async function reminderMachine(environmentId: string) {
  if (isBackgroundPollingSuspended(environmentId)) throw unavailable();
  const machine = await remoteMachineFor(environmentId);
  if (!machine) throw unavailable();
  const capabilities = await loadRemoteCapabilities(environmentId);
  if (!capabilities) throw unavailable();
  return capabilities.includes(SESSION_REMINDERS_CAPABILITY) ? machine : undefined;
}

export async function listRemoteReminders(
  environmentId: string,
): Promise<SessionRemindersListResult | null> {
  const machine = await reminderMachine(environmentId);
  if (!machine) return null;
  return remoteRequest<SessionRemindersListResult>(
    machine.id,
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
  // Resolve every owner before sending any part of a mixed selection.
  const edits = await Promise.all(
    [...groups].map(async ([owner, group]) => {
      const params = { sessionIds: [...group], ...change };
      if (!owner) return () => localHostRequest(method, params, true);
      const machine = await reminderMachine(owner);
      if (!machine) throw unavailable();
      return () => remoteRequest(machine.id, method, params, false, true, owner);
    }),
  );
  const results = await Promise.allSettled(edits.map((edit) => edit()));
  for (const result of results) if (result.status === "rejected") throw result.reason;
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
