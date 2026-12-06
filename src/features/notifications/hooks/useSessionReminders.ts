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
import { isProjectLocked } from "../../group-lock/public/projectLock";
import { logNotification } from "../model/notificationLog";
import {
  sessionNotificationProject,
  subscribeNotificationProjects,
} from "../model/notificationProjects";
import {
  clearReminders,
  listReminders,
  setReminders,
  type ReminderTarget,
  type SessionReminder,
} from "../../sessions/model/sessionReminders";

export function useSessionReminders(
  onOpenSession: (sessionId: string) => Promise<void>,
  ensureSaved: (sessionIds: readonly string[]) => Promise<void>,
  _openSessionIds: readonly string[],
) {
  const [reminders, setItems] = useState<SessionReminder[]>([]);
  const [now, setNow] = useState(Date.now);
  const [error, setError] = useState<string | null>(null);
  const [policyRevision, refreshPolicy] = useReducer((revision: number) => revision + 1, 0);
  const revision = useRef(0);
  const remindersRef = useRef(reminders);
  remindersRef.current = reminders;
  const callbacks = useRef({ onOpenSession, ensureSaved });
  callbacks.current = { onOpenSession, ensureSaved };

  // oxlint-disable-next-line bycoda/compiler-owns-memo -- this hook is uncompiled (it writes refs during render), so its effect dependencies need stable callbacks
  const refresh = useCallback(async () => {
    const request = ++revision.current;
    try {
      const listed = await listReminders();
      if (request !== revision.current) return;
      // A refresh often finds nothing new: keep the same array and clock so the workspace
      // does not re-render.
      const changed = !sameReminders(remindersRef.current, listed);
      const items = changed ? listed : remindersRef.current;
      remindersRef.current = items;
      setItems(items);
      const current = Date.now();
      setNow((previous) =>
        items.some((item) => item.dueAt > previous && item.dueAt <= current) ? current : previous,
      );
      setError(null);
    } catch (error) {
      if (request === revision.current) setError(localError(error));
    }
  }, []);

  const report = (error: unknown) => {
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
        await callbacks.current.ensureSaved(ids);
        await setReminders(ids, dueAt);
        await refresh();
      } catch (error) {
        report(error);
      }
    },
    [refresh],
  );

  // oxlint-disable-next-line bycoda/compiler-owns-memo -- this hook is uncompiled (it writes refs during render), so its effect dependencies need stable callbacks
  const cancel = useCallback(
    async (ids: readonly string[], expectedDueAt?: number) => {
      try {
        await clearReminders(ids, expectedDueAt);
        await refresh();
      } catch (error) {
        report(error);
      }
    },
    [refresh],
  );

  // oxlint-disable-next-line bycoda/compiler-owns-memo -- this hook is uncompiled (it writes refs during render), so its effect dependencies need stable callbacks
  const dismissDue = useCallback(
    async (sessionId: string) => {
      const reminder = remindersRef.current.find(
        (item) => item.sessionId === sessionId && item.dueAt <= Date.now(),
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
        await callbacks.current.onOpenSession(reminder.sessionId);
        // An old notification must never clear a newer reminder for this session.
        await clearReminders([reminder.sessionId], reminder.dueAt);
        await refresh();
      } catch (error) {
        report(error);
      }
    },
    [refresh],
  );

  // The Host stores the reminders and delivers them when due: this window reads them on start and
  // whenever the Host heartbeat reports that its reminder list moved (set, cleared or fell due).
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- reads the Host's reminders and listens for reminder, project and notification setting changes while mounted
  useEffect(() => {
    void refresh();
    const policy = () => refreshPolicy();
    const releases = [
      subscribeRemindersChanged(() => void refresh()),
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
  }, [refresh]);

  // oxlint-disable-next-line bycoda/compiler-owns-memo -- this hook is uncompiled (it writes refs during render), so its effect dependencies need stable values
  const due = useMemo(
    () =>
      reminders.filter((reminder) => {
        const project = sessionNotificationProject(reminder.cwd);
        if (!project || reminder.dueAt > now) return false;
        const rule = getProjectNotificationRule(project.id, "reminders");
        return rule.enabled && reminder.dueAt > rule.after;
      }),
    // policyRevision: notification rules live outside React state.
    [reminders, now, policyRevision],
  );

  // The log keeps every due reminder, also when the banner was suppressed. Windows record
  // the same key and time, which the log stores once.
  const logged = useRef(new Set<string>());
  const bannered = useRef(new Set<string>());
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- keeps the notification log, which lives outside React, in step with the due reminders
  useEffect(() => {
    for (const reminder of due) {
      const key = reminderKey(reminder);
      // One window speaks for all of them; the Host fired the reminder exactly once.
      if (!bannered.current.has(key) && reminderJustFired(reminder, Date.now())) {
        bannered.current.add(key);
        void isLeadWindow()
          .then((lead) => lead && notifyReminder(reminder))
          .catch((error) => console.warn("Reminder banner failed", error));
      }
      if (logged.current.has(key)) continue;
      logged.current.add(key);
      logNotification({
        kind: "reminder",
        key,
        title: reminder.title,
        label: "",
        session: { id: reminder.sessionId, cwd: reminder.cwd, harness: reminder.harness },
        occurredAt: reminder.dueAt,
        locked: isProjectLocked(reminder.cwd),
      });
    }
  }, [due]);

  return {
    reminders,
    due,
    error,
    refresh,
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
