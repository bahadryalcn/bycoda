import { LiveText } from "../../../shared/ui/LiveText";
import { Text } from "../../../shared/ui/Text";
import type { ReactNode } from "react";
import { t, useLocale } from "../../../shared/i18n/technical";
import { Button } from "../../../shared/ui/Button";
import { CollectionRow } from "../../../shared/ui/CollectionRow";
import { InfoTooltip } from "../../../shared/ui/InfoPopover";
import { Skeleton, SkeletonBar } from "../../../shared/ui/Skeleton";
import { SkeletonList } from "../../../shared/ui/SkeletonList";
import { StateIllustration } from "../../../shared/ui/StateIllustration";
import type { DeviceSummary } from "../types";
import { DevicePlatformIcon } from "./DevicePlatformIcon";

/** The one "how to connect a device" help, shared by the connect and no-device states. */
function HowToConnect() {
  useLocale();
  return (
    <InfoTooltip label={t("How to connect")}>
      <Text as="p" size="caption" tone="secondary" leading="relaxed">
        {t(
          "Connect an Android phone with USB debugging, or use an emulator. iOS simulators require a Mac with Xcode.",
        )}
      </Text>
    </InfoTooltip>
  );
}

/** The ghost action that opens the setup sheet, anchored to itself. */
function SetupAccessButton({
  onSetup,
  expanded,
}: {
  onSetup: (anchor: HTMLElement) => void;
  expanded?: boolean;
}) {
  useLocale();
  return (
    <Button
      variant="ghost"
      aria-haspopup="dialog"
      aria-expanded={expanded}
      onClick={(event) => onSetup(event.currentTarget)}
    >
      {t("Setup and access")}
    </Button>
  );
}

/** Device host is not running: one explanation and the start action, centered in the pane. */
export function DeviceConnectState({
  installed,
  connecting,
  connectDisabled,
  setupOpen,
  onConnect,
  onSetup,
}: {
  installed: boolean;
  connecting: boolean;
  connectDisabled: boolean;
  setupOpen: boolean;
  onConnect: () => void;
  onSetup: (anchor: HTMLElement) => void;
}) {
  useLocale();
  return (
    <Text
      as="div"
      size="caption"
      tone="inherit"
      leading="inherit"
      className="device-panel-state device-panel-connect"
    >
      <StateIllustration name="connect-computer" size="panel" />
      <div className="flex items-center gap-1">
        <Text
          as="p"
          size="body"
          tone="primary"
          weight="medium"
          leading="inherit"
          className="device-panel-state-title"
        >
          {t("Connect a device")}
        </Text>
        <HowToConnect />
      </div>
      <div className="device-panel-state-actions">
        <Button
          variant="primary"
          loading={connecting}
          disabled={connectDisabled}
          disabledReason={t(
            "Wait for the current device action to finish, or set up the device first.",
          )}
          onClick={onConnect}
        >
          {installed ? t("Connect devices") : t("Set up and connect")}
        </Button>
        <SetupAccessButton onSetup={onSetup} expanded={setupOpen} />
      </div>
    </Text>
  );
}

/** The chosen device that shows no screen yet: platform glyph, name, facts line and its one action. */
function DeviceRow({
  item,
  facts,
  action,
}: {
  item: DeviceSummary;
  facts: string;
  action: ReactNode;
}) {
  return (
    <div className="device-panel-device-row" data-booted={item.booted}>
      <DevicePlatformIcon platform={item.platform} active={item.booted} />
      <span className="device-panel-device-text">
        <Text
          truncate
          size="secondary"
          tone="primary"
          weight="medium"
          leading="inherit"
          className="device-panel-device-name"
        >
          {item.name}
        </Text>
        <Text
          truncate
          size="caption"
          tone="secondary"
          leading="inherit"
          className="device-panel-device-facts"
        >
          {facts}
        </Text>
      </span>
      {action}
    </div>
  );
}

/** Device host is running but lists no device: how to connect one, then refresh or set up. */
function DeviceNoDevicesState({
  refreshing,
  refreshDisabled,
  onRefresh,
  onSetup,
}: {
  refreshing: boolean;
  refreshDisabled: boolean;
  onRefresh: () => void;
  onSetup: (anchor: HTMLElement) => void;
}) {
  useLocale();
  return (
    <Text
      as="div"
      size="caption"
      tone="inherit"
      leading="inherit"
      className="device-panel-state device-panel-connect"
    >
      <StateIllustration name="no-sessions" size="panel" />
      <div className="flex items-center gap-1">
        <Text
          as="p"
          size="body"
          tone="primary"
          weight="medium"
          leading="inherit"
          className="device-panel-state-title"
        >
          <LiveText text={t("No devices found")} />
        </Text>
        <HowToConnect />
      </div>
      <div className="device-panel-state-actions">
        <Button
          loading={refreshing}
          disabled={refreshDisabled}
          disabledReason={t(
            "Wait for the current device action to finish, or set up the device first.",
          )}
          onClick={onRefresh}
        >
          {t("Refresh devices")}
        </Button>
        <SetupAccessButton onSetup={onSetup} />
      </div>
    </Text>
  );
}

/**
 * Stage content while no screen is shown: loading, a stopped or unavailable device with
 * its start action, a booted device waiting for its first frame, or the device list.
 */
export function DeviceWaitingState({
  devices,
  device,
  selected,
  loadingDevices,
  error,
  live,
  facts,
  booting,
  bootDisabled,
  refreshing,
  refreshDisabled,
  onBoot,
  onRefresh,
  onSetup,
  onSelect,
}: {
  devices: DeviceSummary[];
  device?: DeviceSummary;
  selected: string;
  loadingDevices: boolean;
  error: boolean;
  live: boolean;
  facts: (item: DeviceSummary) => string;
  booting: boolean;
  bootDisabled: boolean;
  refreshing: boolean;
  refreshDisabled: boolean;
  onBoot: () => void;
  onRefresh: () => void;
  onSetup: (anchor: HTMLElement) => void;
  onSelect: (id: string, booted: boolean) => void;
}) {
  useLocale();
  // While the header Refresh button owns the spinner, avoid a second loader; initial load shows a list skeleton.
  if (loadingDevices)
    return !refreshing ? (
      <Text
        as="div"
        size="caption"
        tone="secondary"
        leading="inherit"
        className="device-panel-waiting"
      >
        <SkeletonList
          rows={3}
          leading="icon"
          lines={2}
          seed={2}
          label={t("Loading devices…")}
          className="device-panel-device-list"
        />
      </Text>
    ) : null;
  if (device && !device.booted)
    return (
      <Text
        as="div"
        size="caption"
        tone="secondary"
        leading="inherit"
        className="device-panel-waiting"
      >
        <DeviceRow
          item={device}
          facts={facts(device)}
          action={
            device.physical ? (
              <Button
                loading={refreshing}
                disabled={refreshDisabled}
                disabledReason={t(
                  "Wait for the current device action to finish, or set up the device first.",
                )}
                onClick={onRefresh}
              >
                {t("Refresh devices")}
              </Button>
            ) : (
              <Button
                variant="primary"
                loading={booting}
                disabled={bootDisabled}
                disabledReason={t(
                  "Wait for the current device action to finish, or set up the device first.",
                )}
                onClick={onBoot}
              >
                {device.platform === "ios" ? t("Start simulator") : t("Start emulator")}
              </Button>
            )
          }
        />
        {device.physical ? (
          <div className="device-panel-waiting-actions">
            <InfoTooltip label={t("How to connect")}>
              <Text as="p" size="caption" tone="secondary" leading="relaxed">
                {t(
                  "This phone is not available. Connect it with USB debugging enabled and unlocked, then refresh devices.",
                )}
              </Text>
            </InfoTooltip>
            <SetupAccessButton onSetup={onSetup} />
          </div>
        ) : null}
      </Text>
    );
  if (device?.booted && !error)
    return (
      <Text
        as="div"
        size="caption"
        tone="secondary"
        leading="inherit"
        className="device-panel-waiting"
      >
        {live ? (
          <Skeleton
            label={t("Loading device screen…")}
            className="w-full max-w-52"
            placeholder={
              <div className="flex flex-col items-center gap-3" aria-hidden="true">
                <SkeletonBar width="12rem" height="20rem" />
                <SkeletonBar width="7rem" height="0.625rem" />
              </div>
            }
          />
        ) : (
          <p className="device-panel-waiting-text">
            <LiveText text={t("Resume live view to follow the device screen.")} />
          </p>
        )}
      </Text>
    );
  // An error means discovery failed, so the alert above explains it instead of "no devices".
  if (!devices.length && !error)
    return (
      <DeviceNoDevicesState
        refreshing={refreshing}
        refreshDisabled={refreshDisabled}
        onRefresh={onRefresh}
        onSetup={onSetup}
      />
    );
  if (!devices.length || selected)
    return (
      <Text
        as="div"
        size="caption"
        tone="secondary"
        leading="inherit"
        className="device-panel-waiting"
      />
    );
  return (
    <Text
      as="div"
      size="caption"
      tone="secondary"
      leading="inherit"
      className="device-panel-waiting"
    >
      <div className="device-panel-device-list">
        {devices.map((item) => (
          <CollectionRow
            key={item.id}
            data-booted={item.booted}
            leading={<DevicePlatformIcon platform={item.platform} active={item.booted} />}
            title={item.name}
            secondary={facts(item)}
            onOpen={() => onSelect(item.id, item.booted)}
            primary={{
              "aria-label": item.booted
                ? t("Open {p0}", { p0: item.name })
                : t("Select {p0}", { p0: item.name }),
            }}
          />
        ))}
      </div>
    </Text>
  );
}
