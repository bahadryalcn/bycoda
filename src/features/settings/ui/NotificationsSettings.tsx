import { PermissionRow, usePermissionStatus } from "../../permissions";
import { useStoredPreferenceState } from "../../../shared/hooks/useStoredPreferenceState";
import { useEffect, useRef, useState } from "react";
import { IS_WIN } from "../../../platform/tauri/platform";
import { t, useLocale } from "../../../shared/i18n";
import { PRODUCT_IDENTITY } from "../../../shared/lib/productIdentity";
import {
  loadNotificationEvents,
  subscribeNotificationEvents,
  saveNotificationEvent,
} from "../../notifications/model/notificationEvents";
import {
  NOTIFICATIONS_DEFAULT,
  cachedNotificationPermission,
  loadNotificationsEnabled,
  subscribeNotificationsEnabled,
  probeNotificationPermission,
  requestNotificationPermission,
  saveNotificationsEnabled,
} from "../../notifications/model/notifications";
import {
  SOUNDS_DEFAULT,
  loadSoundsEnabled,
  saveSoundsEnabled,
  subscribeSoundsEnabled,
} from "../model/sounds";
import { Group, Row, Toggle, useConfirmedPreferences } from "../../../shared/ui/settings";
import "./NotificationsSettings.css";

export function NotificationAlerts() {
  useLocale();
  const [soundsEnabled, setSoundsEnabled] = useStoredPreferenceState(
    loadSoundsEnabled,
    subscribeSoundsEnabled,
  );
  const [notificationsEnabled, setNotificationsEnabled] = useStoredPreferenceState(
    loadNotificationsEnabled,
    subscribeNotificationsEnabled,
  );
  const [notificationEvents, setNotificationEvents] = useStoredPreferenceState(
    loadNotificationEvents,
    subscribeNotificationEvents,
  );
  const [permissionPending, setPermissionPending] = useState(false);
  const { commit, pending, feedback: saveFeedback } = useConfirmedPreferences();
  const permissionInFlight = useRef(false);
  const {
    entries: [permission],
    refresh,
  } = usePermissionStatus(["notifications"]);
  const osPermission =
    permission.state === "granted" || permission.state === "denied"
      ? permission.state
      : permission.state === "not-determined"
        ? "prompt"
        : permission.state === "not-required"
          ? "unsupported"
          : undefined;
  async function requestPermission() {
    if (permissionInFlight.current) return;
    permissionInFlight.current = true;
    setPermissionPending(true);
    try {
      await requestNotificationPermission();
    } finally {
      await refresh();
      permissionInFlight.current = false;
      setPermissionPending(false);
    }
  }
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Reconciles the desktop delivery cache when the shared OS report detects a change.
  useEffect(() => {
    if (
      osPermission &&
      !permissionInFlight.current &&
      osPermission !== cachedNotificationPermission()
    ) {
      void probeNotificationPermission();
    }
  }, [osPermission]);
  const commitPreference = (id: string, write: () => boolean | void, onConfirmed: () => void) => {
    commit(id, { write, onConfirmed });
  };
  const onSoundsEnabled = (next: boolean) => {
    commitPreference(
      "sounds",
      () => saveSoundsEnabled(next),
      () => setSoundsEnabled(next),
    );
  };
  const onNotificationsEnabled = (next: boolean) => {
    if (permissionInFlight.current) return;
    commitPreference(
      "notifications",
      () => saveNotificationsEnabled(next),
      () => {
        setNotificationsEnabled(next);
        if (next) void requestPermission();
      },
    );
  };
  const onTaskbar = (on: boolean) =>
    commitPreference(
      "taskbar",
      () => saveNotificationEvent("taskbar", on),
      () => setNotificationEvents(loadNotificationEvents()),
    );
  return (
    <div className="notification-alert-settings settings-topics">
      <Group title={t("This computer")}>
        <Row
          id="notifications"
          label={t("Desktop notifications")}
          description={t("Show desktop alerts while {p0} is in the background.", {
            p0: PRODUCT_IDENTITY.displayName,
          })}
          feedback={saveFeedback("notifications")}
          modified={
            notificationsEnabled !== NOTIFICATIONS_DEFAULT &&
            !permissionPending &&
            !pending("notifications")
          }
          onReset={() => onNotificationsEnabled(NOTIFICATIONS_DEFAULT)}
        >
          <Toggle
            label={t("Desktop notifications")}
            on={notificationsEnabled}
            onChange={onNotificationsEnabled}
            disabled={permissionPending || pending("notifications")}
          />
        </Row>
        <PermissionRow id="notifications" />
        <Row
          id="sounds"
          label={t("Sounds")}
          feedback={saveFeedback("sounds")}
          modified={soundsEnabled !== SOUNDS_DEFAULT && !pending("sounds")}
          onReset={() => onSoundsEnabled(SOUNDS_DEFAULT)}
        >
          <Toggle
            label={t("Sounds")}
            on={soundsEnabled}
            disabled={pending("sounds")}
            onChange={onSoundsEnabled}
          />
        </Row>
        <Row
          id="notification-event-taskbar"
          label={t("Taskbar badge and flash")}
          dependsOn={notificationsEnabled}
          disabled={!IS_WIN}
          disabledReason={
            !IS_WIN
              ? t(
                  "Taskbar badges and flashing are available only on Windows. Your choice is preserved.",
                )
              : t("Enable Desktop notifications first")
          }
          feedback={saveFeedback("taskbar")}
          modified={
            notificationsEnabled && !notificationEvents.taskbar && IS_WIN && !pending("taskbar")
          }
          onReset={() => onTaskbar(true)}
        >
          <Toggle
            label={t("Taskbar badge and flash")}
            on={notificationEvents.taskbar}
            disabled={!notificationsEnabled || !IS_WIN || pending("taskbar")}
            onChange={onTaskbar}
          />
        </Row>
      </Group>
    </div>
  );
}
