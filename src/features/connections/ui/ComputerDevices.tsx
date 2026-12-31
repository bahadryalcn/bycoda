import { t, useFormat } from "../../../shared/i18n";
import { ConfirmMorph } from "../../../shared/ui/ConfirmMorph";
import { InlineError, InlineMessage } from "../../../shared/ui/InlineError";
import { LoadingText } from "../../../shared/ui/LoadingText";
import { StatusText } from "../../../shared/ui/StatusText";
import { Group, Row, SettingsFeedback, useConfirmedPreferences } from "../../../shared/ui/settings";
import { Switch } from "../../../shared/ui/Switch";
import { Text } from "../../../shared/ui/Text";
import { KeyRound, Laptop, Smartphone } from "../../../shared/ui/icons";
import { wallClockNow } from "../../../shared/lib/time/wallClock";
import { isLocalSyncMachine, LOCAL_SYNC_MACHINE_NAME } from "../model/localSync";
import {
  revokePairedDevice,
  setPairedDeviceFileAccess,
  setPairedDeviceManagement,
  type PairedDevice,
} from "../model/pairedDevices";
import type { RemoteMachine } from "../model/protocol";
import type { PairedDevicesEntry } from "./usePairedDevices";

function DeviceIcon({ device }: { device: PairedDevice }) {
  const Icon = device.kind === "phone" ? Smartphone : device.kind === "desktop" ? Laptop : KeyRound;
  return <Icon aria-hidden className="icon-sm shrink-0" tone="muted" />;
}

function hasLocalSyncName(device: PairedDevice) {
  return device.kind !== "phone" && device.name === LOCAL_SYNC_MACHINE_NAME;
}

/** The settings id of one device's row, so its details elsewhere can lead to it. */
export const deviceSettingId = (machineId: string, deviceId: string) =>
  `device-access-${machineId}-${deviceId}`;

function DeviceRow({
  machine,
  device,
  canRevoke,
  onRevoked,
}: {
  machine: RemoteMachine;
  device: PairedDevice;
  canRevoke: boolean;
  onRevoked: () => void;
}) {
  const format = useFormat();
  const settings = useConfirmedPreferences();
  const canEdit = !device.isCurrent && canRevoke;
  const permission = device.canManageDevices;
  const fileAccess = device.canReadAllFiles;
  const fileAccessKey = `${device.id}:files`;
  const now = wallClockNow();
  const activity =
    device.lastSeenAt !== undefined
      ? t("Active {p0}", { p0: format.formatRelativeTime(device.lastSeenAt, { now }) })
      : device.pairedAt !== undefined
        ? t("Paired {p0}", { p0: format.formatDate(device.pairedAt, { dateStyle: "medium" }) })
        : undefined;
  return (
    <Row
      id={deviceSettingId(machine.id, device.id)}
      controlWidth="wide"
      label={
        <span className="flex min-w-0 items-center gap-2">
          <DeviceIcon device={device} />
          <Text truncate size="inherit" tone="inherit" className="min-w-0">
            {hasLocalSyncName(device) ? t("Local sync") : device.name}
          </Text>
          {device.isCurrent ? <StatusText tone="done">{t("This desktop")}</StatusText> : null}
        </span>
      }
      description={activity}
      descriptionVisible={Boolean(activity)}
      descriptionTone="muted"
      feedback={settings.feedback(device.id) ?? settings.feedback(fileAccessKey)}
    >
      {canEdit && fileAccess !== undefined ? (
        <Switch
          label={t("Read all files")}
          labelPosition="start"
          checked={fileAccess}
          disabled={settings.pending(fileAccessKey)}
          onCheckedChange={(enabled) =>
            settings.commit(fileAccessKey, {
              write: async () => {
                const updated = await setPairedDeviceFileAccess(machine, device, enabled);
                onRevoked();
                return updated;
              },
            })
          }
        />
      ) : null}
      {canEdit && permission !== undefined ? (
        <Switch
          label={t("Manage devices")}
          labelPosition="start"
          checked={permission}
          disabled={settings.pending(device.id)}
          onCheckedChange={(enabled) =>
            settings.commit(device.id, {
              write: async () => {
                const updated = await setPairedDeviceManagement(machine, device, enabled);
                onRevoked();
                return updated;
              },
            })
          }
        />
      ) : null}
      {!device.isCurrent ? (
        <ConfirmMorph
          label={t("Revoke")}
          tone="danger"
          disabled={!canRevoke}
          confirmLabel={t("Revoke access")}
          pendingLabel={t("Revoking…")}
          doneLabel={t("Revoked")}
          errorLabel={t("Revoke failed")}
          onConfirm={async () => {
            await revokePairedDevice(machine, device);
            onRevoked();
          }}
        />
      ) : null}
    </Row>
  );
}

/** Every credential one connected computer accepts, with its permissions and revoke. */
export function ComputerDevices({
  machine,
  entry,
  onChanged,
  onRetry,
}: {
  machine: RemoteMachine;
  entry: PairedDevicesEntry | undefined;
  onChanged: () => void;
  onRetry: () => void;
}) {
  const format = useFormat();
  const isLocal = isLocalSyncMachine(machine);
  const title = isLocal ? t("This computer") : machine.name;
  const list = entry?.phase === "ready" ? entry.list : undefined;
  const devices = list?.state === "ready" ? list.devices : [];
  const visibleDevices = devices.filter(
    (device) =>
      !device.isLocalDesktop && !(isLocal && device.isCurrent && hasLocalSyncName(device)),
  );
  // Several computers can fail at once; the name tells their retry links apart.
  const retry = { onRetry, ariaLabel: `${t("Try again")}: ${title}` };
  const feedback =
    !entry || entry.phase === "loading" ? (
      <LoadingText>{t("Loading devices…")}</LoadingText>
    ) : entry.phase === "error" ? (
      <InlineError retry={retry}>
        {isLocal
          ? t("Could not read the devices of this computer.")
          : t("Could not read the devices of {p0}.", { p0: title })}
      </InlineError>
    ) : entry.stale ? (
      // The last good list stays (and stays revocable); it just must not pass for current.
      <InlineMessage tone="warning" retry={retry}>
        {t("Could not refresh. Showing the list from {p0}.", {
          p0: format.formatRelativeTime(entry.updatedAt, { now: wallClockNow() }),
        })}
      </InlineMessage>
    ) : list?.state === "unsupported" ? (
      <InlineMessage tone="neutral">
        {isLocal
          ? t("Update the host on this computer to see its devices.")
          : t("Update the host on {p0} to see its devices.", { p0: title })}
      </InlineMessage>
    ) : list?.state === "ready" && list.truncated ? (
      // The Host lists at most 256; the rest stay reachable from its CLI.
      <InlineMessage tone="warning">
        {isLocal
          ? t(
              "This computer has more devices than this list shows. Run bycoda-host devices on it to see them all.",
            )
          : t(
              "{p0} has more devices than this list shows. Run bycoda-host devices on it to see them all.",
              { p0: title },
            )}
      </InlineMessage>
    ) : entry.canRevoke ? undefined : (
      <InlineMessage tone="neutral">
        {devices.some((device) => device.isCurrent && device.canManageDevices === false)
          ? isLocal
            ? t("This desktop cannot manage devices on this computer.")
            : t("This desktop cannot manage devices on {p0}.", { p0: title })
          : isLocal
            ? t("Update the host on this computer to revoke devices from here.")
            : t("Update the host on {p0} to revoke devices from here.", { p0: title })}
      </InlineMessage>
    );
  return (
    <Group
      title={isLocal ? t("Devices with access") : t("Devices with access to {p0}", { p0: title })}
      feedback={feedback}
    >
      {visibleDevices.map((device) => (
        <DeviceRow
          key={device.id}
          machine={machine}
          device={device}
          canRevoke={entry?.phase === "ready" && entry.canRevoke}
          onRevoked={onChanged}
        />
      ))}
      {list?.state === "ready" && !visibleDevices.some((device) => !device.isCurrent) ? (
        <SettingsFeedback state="empty">{t("No other devices")}</SettingsFeedback>
      ) : null}
    </Group>
  );
}
