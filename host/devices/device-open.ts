import { randomUUID } from "node:crypto";
import type {
  DevicePlatform,
  DeviceSummary,
} from "../../src/shared/model/host-contracts/native-devices";

const MAX_LISTED_DEVICES = 10;

export type DeviceOpenInput = {
  deviceId?: string;
  platform?: DevicePlatform;
  claim?: boolean;
  show?: boolean;
  requestId?: string;
};

export type DeviceOpenInventoryError = string | { message: string };

export type DeviceOpenPanel = {
  id: string;
  tab: string;
  machine: string;
  mounted: boolean;
  visible?: boolean;
};

export type DeviceOpenPresentation =
  | { state: "mounted"; panelId: string }
  | { state: "not-requested" }
  | { state: "unavailable"; error?: string };

export type DeviceOpenPorts = {
  start: () => Promise<unknown>;
  list: () => Promise<{
    devices: DeviceSummary[];
    errors?: ReadonlyArray<DeviceOpenInventoryError>;
  }>;
  boot: (deviceId: string) => Promise<DeviceSummary>;
  claim?: (
    deviceId: string,
    requestId: string,
  ) => Promise<{ deviceId: string; leaseId: string; expiresAt: number }>;
  present?: (deviceId: string) => Promise<{
    open: boolean;
    panels?: ReadonlyArray<DeviceOpenPanel>;
  }>;
  makeRequestId?: () => string;
};

export type DeviceOpenResult = {
  device: DeviceSummary;
  booted: boolean;
  alreadyBooted: boolean;
  leaseId?: string;
  leaseExpiresAt?: number;
  leaseError?: string;
  presentation: DeviceOpenPresentation;
  next: string;
};

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function formatInventoryErrors(errors?: ReadonlyArray<DeviceOpenInventoryError>): string {
  if (!errors?.length) return "";
  const messages = errors
    .map((entry) => (typeof entry === "string" ? entry : entry.message).trim())
    .filter(Boolean);
  return messages.length ? ` Discovery errors: ${messages.join("; ")}.` : "";
}

function formatKnownDevices(devices: ReadonlyArray<DeviceSummary>): string {
  if (!devices.length) return " No devices were discovered.";
  const listed = devices
    .slice(0, MAX_LISTED_DEVICES)
    .map(
      (device) =>
        `${device.id} (name=${device.name}, platform=${device.platform}, booted=${device.booted})`,
    );
  const remainder =
    devices.length > MAX_LISTED_DEVICES ? ` (+${devices.length - MAX_LISTED_DEVICES} more)` : "";
  return ` Known devices: ${listed.join(", ")}${remainder}.`;
}

function pickBestCandidate(candidates: ReadonlyArray<DeviceSummary>): DeviceSummary {
  return (
    candidates.find((device) => device.booted && !device.physical) ??
    candidates.find((device) => device.booted) ??
    candidates.find((device) => !device.physical) ??
    candidates[0]!
  );
}

function selectTargetDevice(
  input: DeviceOpenInput,
  devices: ReadonlyArray<DeviceSummary>,
  errors?: ReadonlyArray<DeviceOpenInventoryError>,
): DeviceSummary {
  const requestedId = input.deviceId?.trim();
  if (requestedId) {
    const exactId = devices.find((device) => device.id === requestedId);
    if (exactId) return exactId;
    const exactName = devices.filter((device) => device.name === requestedId);
    if (exactName.length === 1) return exactName[0]!;
    const reason =
      exactName.length > 1
        ? `Multiple devices match "${requestedId}"; pass an exact deviceId.`
        : `Device "${requestedId}" not found.`;
    throw new Error(`${reason}${formatKnownDevices(devices)}${formatInventoryErrors(errors)}`);
  }

  const candidates = input.platform
    ? devices.filter((device) => device.platform === input.platform)
    : devices;
  if (!candidates.length) {
    const heading = input.platform
      ? `No ${input.platform} devices available.`
      : "No devices available.";
    const known = input.platform && devices.length ? formatKnownDevices(devices) : "";
    throw new Error(`${heading}${known}${formatInventoryErrors(errors)}`);
  }

  if (!input.platform) {
    const hasIos = candidates.some((device) => device.platform === "ios");
    const hasAndroid = candidates.some((device) => device.platform === "android");
    if (hasIos && hasAndroid) {
      const bootedIos = candidates.filter((device) => device.platform === "ios" && device.booted);
      const bootedAndroid = candidates.filter(
        (device) => device.platform === "android" && device.booted,
      );
      if (bootedIos.length > 0 && bootedAndroid.length === 0) return pickBestCandidate(bootedIos);
      if (bootedAndroid.length > 0 && bootedIos.length === 0)
        return pickBestCandidate(bootedAndroid);
      throw new Error(
        `Both iOS and Android devices are available; pass platform ("ios" or "android") or deviceId.${formatKnownDevices(candidates)}${formatInventoryErrors(errors)}`,
      );
    }
  }

  return pickBestCandidate(candidates);
}

function buildNextGuidance(
  device: DeviceSummary,
  lease?: { leaseId: string },
  leaseError?: string,
): string {
  const platformHint =
    device.platform === "ios"
      ? " On iOS, run devices.action with type='openApp' before UI inspection or interaction."
      : ` For build/install/adb commands, target this exact device with -s "${device.id}" (or --device "${device.id}").`;
  if (lease) {
    return `Next: call devices.capture with deviceId="${device.id}", or devices.inspect / devices.action with deviceId="${device.id}" and leaseId="${lease.leaseId}".${platformHint} Call devices.control.release with deviceId="${device.id}" and leaseId="${lease.leaseId}" when done.`;
  }
  if (leaseError) {
    return `Next: devices.capture with deviceId="${device.id}" works read-only, but control was not claimed (${leaseError}). Call devices.control.claim for deviceId="${device.id}" once free before devices.inspect / devices.action.${platformHint} Call devices.control.release when done.`;
  }
  return `Next: call devices.capture with deviceId="${device.id}", or claim control with devices.control.claim before devices.inspect / devices.action.${platformHint} Call devices.control.release when done.`;
}

/**
 * One-step open workflow for `conversation:devices.open`: starts the device host,
 * resolves and boots a target device, optionally claims control, and verifies desktop presentation.
 */
export async function runDeviceOpen(
  input: DeviceOpenInput,
  ports: DeviceOpenPorts,
): Promise<DeviceOpenResult> {
  await ports.start();
  const inventory = await ports.list();
  let target = selectTargetDevice(input, inventory.devices, inventory.errors);

  let didBoot = false;
  if (!target.booted) {
    if (target.physical) {
      throw new Error(
        "Physical device cannot be booted automatically; unlock and connect it first.",
      );
    }
    target = await ports.boot(target.id);
    didBoot = true;
  }

  let lease: { deviceId: string; leaseId: string; expiresAt: number } | undefined;
  let leaseError: string | undefined;
  if (input.claim !== false && ports.claim) {
    const requestId = input.requestId?.trim() || (ports.makeRequestId ?? randomUUID)();
    try {
      lease = await ports.claim(target.id, requestId);
    } catch (error) {
      leaseError = errorMessage(error);
    }
  }

  let presentation: DeviceOpenPresentation;
  if (input.show === false) {
    presentation = { state: "not-requested" };
  } else if (!ports.present) {
    presentation = { state: "unavailable" };
  } else {
    try {
      const ui = await ports.present(target.id);
      const mountedPanel = ui.open
        ? ui.panels?.find(
            (panel) => panel.tab === "devices" && panel.mounted && panel.visible !== false,
          )
        : undefined;
      presentation = mountedPanel
        ? { state: "mounted", panelId: mountedPanel.id }
        : { state: "unavailable" };
    } catch (error) {
      presentation = { state: "unavailable", error: errorMessage(error) };
    }
  }

  return {
    device: target,
    booted: didBoot,
    alreadyBooted: !didBoot,
    ...(lease ? { leaseId: lease.leaseId, leaseExpiresAt: lease.expiresAt } : {}),
    ...(leaseError ? { leaseError } : {}),
    presentation,
    next: buildNextGuidance(target, lease, leaseError),
  };
}
