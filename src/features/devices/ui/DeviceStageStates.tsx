import { LiveText } from "../../../shared/ui/LiveText";
import { Text } from "../../../shared/ui/Text";
import type { ReactNode } from "react";
import { t, useLocale } from "../../../shared/i18n/technical";
import { Button } from "../../../shared/ui/Button";
import { CollectionRow } from "../../../shared/ui/CollectionRow";
import { InfoTooltip } from "../../../shared/ui/InfoPopover";
import { LoadingText } from "../../../shared/ui/LoadingText";
import { Skeleton, SkeletonBar } from "../../../shared/ui/Skeleton";
import { SkeletonList } from "../../../shared/ui/SkeletonList";
import { StateIllustration } from "../../../shared/ui/StateIllustration";
import type { DeviceSummary } from "../types";
import { platformVersionLabel } from "../model/deviceLabels";
import { phoneNotReady, type DeviceProblem } from "../model/deviceProblems";
import { openExternal } from "../../../platform/tauri/openExternal";
import { DevicePlatformIcon } from "./DevicePlatformIcon";

const ANDROID_TOOLS_URL = "https://developer.android.com/tools/releases/platform-tools";

/** The one "how to connect a device" help, shared by the connect and no-device states. */
function HowToConnect() {
  useLocale();
  return (
    <InfoTooltip label={t("How to connect")}>
      <Text as="p" size="caption" tone="secondary" leading="relaxed">
        {t(
          "Connect an Android phone with USB debugging, or use an emulator. iOS simulators require a Mac with Xcode.",
        )}{" "}
        {t(
          "If a phone does not appear, use a cable that carries data and, on Windows, install the phone maker's USB driver.",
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
  toolsMissing,
  checking,
  connecting,
  connectDisabled,
  setupOpen,
  onConnect,
  onCheckAgain,
  onSetup,
}: {
  installed: boolean;
  /** This computer has neither Android tools nor Xcode, so there is nothing to connect with. */
  toolsMissing: boolean;
  checking: boolean;
  connecting: boolean;
  connectDisabled: boolean;
  setupOpen: boolean;
  onConnect: () => void;
  onCheckAgain: () => void;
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
          {toolsMissing ? t("Android tools are missing") : t("Connect a device")}
        </Text>
        {toolsMissing ? null : <HowToConnect />}
      </div>
      {toolsMissing ? (
        <Text as="p" size="caption" tone="secondary" leading="relaxed" className="max-w-md">
          {t(
            "For a phone, install Google's Android SDK Platform-Tools. For emulators, install Android Studio. iOS simulators need a Mac with Xcode.",
          )}
        </Text>
      ) : null}
      <div className="device-panel-state-actions">
        {toolsMissing ? (
          <>
            <Button
              variant="primary"
              onClick={() => void openExternal(ANDROID_TOOLS_URL).catch(() => undefined)}
            >
              {t("Get Android tools")}
            </Button>
            <Button variant="ghost" loading={checking} onClick={onCheckAgain}>
              {t("Check again")}
            </Button>
          </>
        ) : (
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
        )}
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

/**
 * A connected phone that cannot be used yet: which phone, what to do on it, and that the panel is
 * watching for it. The list is read again on its own, so Refresh is only a shortcut.
 */
function PhoneNotReadyState({
  device,
  problem,
  refreshing,
  refreshDisabled,
  onRefresh,
  onSetup,
}: {
  device: DeviceSummary;
  problem?: DeviceProblem;
  refreshing: boolean;
  refreshDisabled: boolean;
  onRefresh: () => void;
  onSetup: (anchor: HTMLElement) => void;
}) {
  useLocale();
  const { title, message, help, scene, permanent } = problem ?? phoneNotReady();
  return (
    <Text
      as="div"
      size="caption"
      tone="inherit"
      leading="inherit"
      className="device-panel-state device-panel-connect"
    >
      <StateIllustration name={scene ?? "unreachable"} size="panel" />
      <div className="flex max-w-full min-w-0 items-center gap-1.5">
        <DevicePlatformIcon platform={device.platform} active={false} />
        <Text truncate size="caption" tone="secondary">
          {`${device.name}, ${platformVersionLabel(device)}`}
        </Text>
      </div>
      <div className="flex items-center gap-1">
        <Text
          as="p"
          size="body"
          tone="primary"
          weight="medium"
          leading="inherit"
          className="device-panel-state-title"
        >
          <LiveText text={title} />
        </Text>
        {help ? (
          <InfoTooltip label={help.label}>
            <Text as="p" size="caption" tone="secondary" leading="relaxed">
              {help.text}
            </Text>
          </InfoTooltip>
        ) : null}
      </div>
      {message ? (
        <Text as="p" size="caption" tone="secondary" leading="relaxed" className="max-w-md">
          {message}
        </Text>
      ) : null}
      {permanent ? null : <LoadingText delay={false}>{t("Waiting for the phone…")}</LoadingText>}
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
  problem,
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
  /** Why the chosen device cannot be used yet. */
  problem?: DeviceProblem;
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
  if (device?.physical && !device.booted)
    return (
      <PhoneNotReadyState
        device={device}
        problem={problem}
        refreshing={refreshing}
        refreshDisabled={refreshDisabled}
        onRefresh={onRefresh}
        onSetup={onSetup}
      />
    );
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
          }
        />
      </Text>
    );
  if (device?.booted && !error) {
    if (live)
      return (
        <Skeleton
          label={t("Loading device screen…")}
          className="max-w-full"
          placeholder={
            <SkeletonBar
              width="min(100cqw, calc(100cqh * 0.46))"
              height="min(100cqh, calc(100cqw / 0.46))"
            />
          }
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
        <p className="device-panel-waiting-text">
          <LiveText text={t("Resume live view to follow the device screen.")} />
        </p>
      </Text>
    );
  }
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
