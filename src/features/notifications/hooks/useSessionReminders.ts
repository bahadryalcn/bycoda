import { t } from "../../../shared/i18n";
import { toast } from "../../../shared/ui/ToastRegion";
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { subscribeRemindersChanged } from "../../../shared/lib/remindersChanged";
import { subscribeNotificationEvents } from "../model/notificationEvents";
import { isLeadWindow } from "../../../platform/tauri/workspaceWindows";
import { notifyReminder, subscribeNotificationsEnabled } from "../model/notifications";
import { reminderJustFired, reminderKey } from "../model/reminderNotification";
import { subscribeSoundsEnabled } from "../../settings/model/sounds";
import {
  getProjectNotificationRule,
  subscribeNotificationPreferences,
} from "../model/notificationPreferences";
import { describeLocalError } from "../../connections/public/remoteFailure";
import { isProjectLocked, subscribeGroupLock } from "../../group-lock/public/projectLock";
import {
  combineReminders,
  remoteReminderIndex,
  useRemoteReminderLists,
  type ReminderRow,
} from "./useRemoteReminderLists";
import { readNotificationHistory } from "../model/notificationHistory";
import { logNotification } from "../model/notificationLog";
import {
  sessionNotificationProject,
  subscribeNotificationProjects,
} from "../model/notificationProjects";
import {
  clearReminders,
  listReminders,
  ReminderEditError,
  reminderHostId,
  reminderOwner,
  setReminders,
  type ReminderOwnerOutcome,
  type ReminderTarget,
  type SessionReminder,
} from "../../sessions/public/sessionReminders";

export function useSessionReminders(
  onOpenSession: (sessionId: string, remoteProject?: string) => Promise<void>,
  ensureSaved: (sessionIds: readonly string[]) => Promise<void>,
  remoteRows: readonly ReminderRow[],
) {
  const [local, setItems] = useState<SessionReminder[]>([]);
  // oxlint-disable-next-line bycoda/compiler-owns-memo -- This uncompiled hook must not reindex the entire rail on every workspace render.
  const { scope, byId } = useMemo(() => remoteReminderIndex(remoteRows), [remoteRows]);
  const { lists, refresh: refreshRemote } = useRemoteReminderLists(scope);
  // oxlint-disable-next-line bycoda/compiler-owns-memo -- Keep the notice and sidebar inputs stable while the Host snapshots are unchanged.
  const reminders = useMemo(() => combineReminders(local, lists, byId), [local, lists, byId]);
  const [error, setError] = useState<string | null>(null);
  const [policyRevision, refreshPolicy] = useReducer((revision: number) => revision + 1, 0);
  const revision = useRef(0);
  const remindersRef = useRef(reminders);
  remindersRef.current = reminders;
  const callbacks = useRef({ onOpenSession, ensureSaved, byId });
  callbacks.current = { onOpenSession, ensureSaved, byId };

  // oxlint-disable-next-line bycoda/compiler-owns-memo -- this hook is uncompiled (it writes refs during render), so its effect dependencies need stable callbacks
  const refreshLocal = useCallback(async () => {
    const request = ++revision.current;
    try {
      const listed = await listReminders();
      if (request !== revision.current) return;
      setItems((items) => (sameReminders(items, listed) ? items : listed));
      setError(null);
    } catch (error) {
      if (request === revision.current) setError(localError(error));
    }
  }, []);

  // oxlint-disable-next-line bycoda/compiler-owns-memo -- Keep edit callbacks stable across rail updates.
  const refresh = useCallback(
    async (ids?: readonly string[]) => {
      if (!ids) {
        await Promise.all([refreshLocal(), refreshRemote.current()]);
        return;
      }
      const owners = new Set(ids.map(reminderOwner));
      await Promise.all(
        [...owners].map((owner) => (owner ? refreshRemote.current(owner) : refreshLocal())),
      );
    },
    [refreshLocal, refreshRemote],
  );

  const report = (error: unknown) => {
    if (error instanceof ReminderEditError) {
      const labelOf = (entry: ReminderOwnerOutcome) =>
        entry.owner ? (entry.ownerLabel ?? entry.owner) : t("This computer");
      const confirmed = error.outcomes.filter((entry) => entry.status === "confirmed");
      const failed = error.outcomes.filter((entry) => entry.status === "failed");
      const uncertain = error.outcomes.filter((entry) => entry.status === "uncertain");
      const firstProblem = failed[0] ?? uncertain[0];
      if (confirmed.length > 0) {
        const confirmedNames = confirmed.map(labelOf).join(", ");
        const parts: string[] = [];
        if (failed.length) {
          parts.push(
            t("Updated reminders on {p0}, but failed on {p1}.", {
              p0: confirmedNames,
              p1: failed.map(labelOf).join(", "),
            }),
          );
        }
        if (uncertain.length) {
          parts.push(
            t("Updated reminders on {p0}, but could not confirm {p1}.", {
              p0: confirmedNames,
              p1: uncertain.map(labelOf).join(", "),
            }),
          );
        }
        const summary = parts.join(" ");
        toast.show({
          tone: "warning",
          title: t("Reminder"),
          message: firstProblem?.error ? describeLocalError(firstProblem.error, summary) : summary,
        });
        return;
      }
      if (uncertain.length > 0 && failed.length === 0) {
        const summary = t("Could not confirm reminder update on {p0}.", {
          p0: uncertain.map(labelOf).join(", "),
        });
        toast.show({
          tone: "danger",
          title: t("Reminder"),
          message: firstProblem?.error ? describeLocalError(firstProblem.error, summary) : summary,
        });
        return;
      }
      if (failed.length > 0 && uncertain.length > 0) {
        const summary = t("Could not update reminders on {p0}, and could not confirm {p1}.", {
          p0: failed.map(labelOf).join(", "),
          p1: uncertain.map(labelOf).join(", "),
        });
        toast.show({
          tone: "danger",
          title: t("Reminder"),
          message: firstProblem?.error ? describeLocalError(firstProblem.error, summary) : summary,
        });
        return;
      }
      toast.show({
        tone: "danger",
        title: t("Reminder"),
        message: describeLocalError(
          firstProblem?.error ?? error,
          t("Could not update this reminder."),
        ),
      });
      return;
    }
    toast.show({
      tone: "danger",
      title: t("Reminder"),
      message: describeLocalError(error, t("Could not update this reminder.")),
    });
  };

  // oxlint-disable-next-line bycoda/compiler-owns-memo -- this hook is uncompiled (it writes refs during render), so its effect dependencies need stable callbacks
  const schedule = useCallback(
    async (ids: readonly string[], dueAt: number) => {
      try {
        const localIds = ids.filter((id) => !reminderOwner(id));
        if (localIds.length) await callbacks.current.ensureSaved(localIds);
        for (const id of ids) requireRemoteRow(id, callbacks.current.byId);
        await setReminders(ids, dueAt);
      } catch (error) {
        report(error);
      } finally {
        await refresh(ids);
      }
    },
    [refresh],
  );

  // oxlint-disable-next-line bycoda/compiler-owns-memo -- this hook is uncompiled (it writes refs during render), so its effect dependencies need stable callbacks
  const cancel = useCallback(
    async (ids: readonly string[], expectedDueAt?: number) => {
      try {
        for (const id of ids) requireRemoteRow(id, callbacks.current.byId);
        await clearReminders(ids, expectedDueAt);
      } catch (error) {
        report(error);
      } finally {
        await refresh(ids);
      }
    },
    [refresh],
  );

  // oxlint-disable-next-line bycoda/compiler-owns-memo -- this hook is uncompiled (it writes refs during render), so its effect dependencies need stable callbacks
  const dismissDue = useCallback(
    async (sessionId: string) => {
      const reminder = remindersRef.current.find(
        (item) => item.sessionId === sessionId && item.firedAt !== null,
      );
      if (!reminder) return;
      await cancel([sessionId], reminder.dueAt);
    },
    [cancel],
  );

  // oxlint-disable-next-line bycoda/compiler-owns-memo -- this hook is uncompiled (it writes refs during render), so its effect dependencies need stable callbacks
  const open = useCallback(
    async (reminder: ReminderTarget) => {
      try {
        const row = requireRemoteRow(reminder.sessionId, callbacks.current.byId);
        await callbacks.current.onOpenSession(reminderHostId(reminder.sessionId), row?.project);
        // An old notification must never clear a newer reminder for this session.
        await cancel([reminder.sessionId], reminder.dueAt);
      } catch (error) {
        report(error);
      }
    },
    [cancel],
  );

  // The Host stores the reminders and delivers them when due: this window reads them on start and
  // whenever the Host heartbeat reports that its reminder list moved (set, cleared or fell due).
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- reads the Host's reminders and listens for reminder, project and notification setting changes while mounted
  useEffect(() => {
    void refreshLocal();
    const policy = () => refreshPolicy();
    const releases = [
      subscribeRemindersChanged(() => void refreshLocal()),
      subscribeGroupLock(policy),
      subscribeNotificationsEnabled(policy),
      subscribeNotificationEvents(policy),
      subscribeSoundsEnabled(policy),
      subscribeNotificationPreferences(policy),
      // Catalog changes move which paths belong to a muted project.
      subscribeNotificationProjects(policy),
    ];
    return () => {
      revision.current++;
      for (const release of releases) release();
    };
  }, [refreshLocal]);

  // oxlint-disable-next-line bycoda/compiler-owns-memo -- this hook is uncompiled (it writes refs during render), so its effect dependencies need stable values
  const due = useMemo(
    () =>
      reminders.filter((reminder) => {
        const project = sessionNotificationProject(reminder.cwd);
        if (!project || reminder.firedAt === null || byId.get(reminder.sessionId)?.fresh === false)
          return false;
        const rule = getProjectNotificationRule(project.id, "reminders");
        return rule.enabled && reminder.dueAt > rule.after;
      }),
    // policyRevision: notification rules live outside React state.
    [reminders, byId, policyRevision],
  );

  // The log keeps every due reminder, also when the banner was suppressed. Windows record
  // the same key and time, which the log stores once.
  const logged = useRef<Set<string> | null>(null);
  const previousLists = useRef(lists);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- keeps the notification log, which lives outside React, in step with the due reminders
  useEffect(() => {
    const previous = previousLists.current;
    previousLists.current = lists;
    // Reopening the app during the fresh-banner window must not announce it twice.
    logged.current ??= new Set(
      readNotificationHistory()
        .filter((entry) => entry.kind === "reminder")
        .map((entry) => entry.key),
    );
    for (const reminder of due) {
      const key = reminderKey(reminder);
      if (logged.current.has(key)) continue;
      logged.current.add(key);
      // One window speaks for all of them; the Host fired the reminder exactly once.
      const owner = reminderOwner(reminder.sessionId);
      const hostId = reminderHostId(reminder.sessionId);
      const prior = owner ? previous.get(owner) : undefined;
      // Only the initial remote snapshot needs a clock estimate. Once connected,
      // the transition of this exact deadline is authoritative, even with clock skew.
      const justFired = prior
        ? prior.reminders.some(
            (item) =>
              item.sessionId === hostId && item.dueAt === reminder.dueAt && item.firedAt == null,
          )
        : reminderJustFired(reminder, Date.now());
      if (justFired) {
        void isLeadWindow()
          .then((lead) => lead && notifyReminder(reminder))
          .catch((error) => console.warn("Reminder banner failed", error));
      }
      logNotification({
        kind: "reminder",
        key,
        title: reminder.title,
        label: "",
        session: {
          id: hostId,
          cwd: reminder.cwd,
          harness: reminder.harness,
        },
        occurredAt: reminder.dueAt,
        locked: isProjectLocked(reminder.cwd),
      });
    }
  }, [due, lists]);

  return {
    reminders,
    due: due.filter((reminder) => !isProjectLocked(reminder.cwd)),
    error,
    refresh: () => refresh(),
    /** Hides the failed load; the next one that fails shows it again. */
    dismissError: () => setError(null),
    schedule,
    cancel,
    dismissDue,
    open,
  };
}

/** A failed load or listener, as the inline reminder state shows it. */
const localError = (error: unknown) => describeLocalError(error, t("Couldn’t load reminders."));

function requireRemoteRow(id: string, rows: ReadonlyMap<string, ReminderRow>) {
  if (!reminderOwner(id)) return;
  const row = rows.get(id);
  if (!row || row.fresh === false || isProjectLocked(row.project))
    throw new Error(t("Connect this project’s machine to load its sessions."));
  return row;
}

function sameReminders(a: readonly SessionReminder[], b: readonly SessionReminder[]): boolean {
  return (
    a.length === b.length &&
    a.every((item, index) => {
      const other = b[index];
      return (
        item.sessionId === other.sessionId &&
        item.dueAt === other.dueAt &&
        item.firedAt === other.firedAt &&
        item.title === other.title &&
        item.harness === other.harness &&
        item.cwd === other.cwd
      );
    })
  );
}
