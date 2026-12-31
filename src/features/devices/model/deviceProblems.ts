import { t } from "../../../shared/i18n/technical";
import { isPendingDiscovery } from "../../../shared/model/deviceDiscovery";
import type { IllustrationName } from "../../../shared/ui/StateIllustration";
import type { DeviceHostStatus } from "../types";

/** What went wrong and, when the person can fix it, how. */
export type DeviceProblem = {
  title: string;
  message?: string;
  /** What to try when `message` was not enough, behind an info button named `label`. */
  help?: { label: string; text: string };
  /** The scene of a phone's whole-pane state. */
  scene?: IllustrationName;
  /** Nothing the person does on the phone changes it, so there is nothing to wait for. */
  permanent?: boolean;
};

/** A listed phone that cannot be used, when the Host gives no closer reason. */
export const phoneNotReady = (): DeviceProblem => ({
  title: t("The phone is not ready"),
  message: t("Unlock the phone and reconnect its cable."),
  help: {
    label: t("How to connect"),
    text: t(
      "This phone is not available. Connect it with USB debugging enabled and unlocked, then refresh devices.",
    ),
  },
});

/** Host failures the panel explains itself; the raw text stays behind Details. */
const PROBLEMS: Partial<Record<string, () => DeviceProblem>> = {
  DEVICE_CONTROL_BUSY: () => ({ title: t("Device control held by another controller") }),
  DEVICE_CONTROL_LEASE_INVALID: () => ({ title: t("Device control expired.") }),
  DEVICE_INPUT_NOT_ALLOWED: () => ({
    title: t("The phone blocks control from this computer"),
    message: t(
      "In the phone's Developer options, turn on “USB debugging (Security settings)” or “Disable permission monitoring”, then restart the phone.",
    ),
  }),
  DEVICE_INSPECTION_STALE: () => ({
    title: t("The device screen changed. Refresh inspection before selecting a node."),
  }),
  DEVICE_INSPECTION_UNSUPPORTED: () => ({
    title: t("This device does not provide a structured accessibility tree."),
  }),
  DEVICE_UNAUTHORIZED: () => ({
    title: t("The phone is waiting for your approval"),
    message: t("Unlock the phone and tap Allow on its USB debugging question."),
    help: {
      label: t("No question on the phone?"),
      text: t(
        "Unplug the cable, choose “Revoke USB debugging authorizations” in the phone's Developer options, then connect it again.",
      ),
    },
    scene: "permission",
  }),
  DEVICE_USB_DENIED: () => ({
    title: t("This computer cannot use the phone's USB connection"),
    message: t(
      "Install the Android udev rules, add your user to the plugdev group, then reconnect the phone.",
    ),
  }),
  DEVICE_NOT_READY: phoneNotReady,
  DEVICE_ANDROID_TOO_OLD: () => ({
    title: t("This Android version is too old"),
    message: t("Showing its screen needs Android 5 or newer."),
    scene: "preview-waiting",
    permanent: true,
  }),
  DEVICE_EMULATOR_NO_VIRTUALIZATION: () => ({
    title: t("This computer cannot run Android emulators yet"),
    message: t(
      "Turn on virtualization in the computer's BIOS. On Windows, also turn on Windows Hypervisor Platform. On Linux, add your user to the kvm group.",
    ),
  }),
  DEVICE_EMULATOR_IMAGE_MISSING: () => ({
    title: t("The emulator's system image is missing"),
    message: t("Install it in Android Studio's Device Manager."),
  }),
  DEVICE_EMULATOR_DISK_FULL: () => ({ title: t("Not enough disk space for this emulator") }),
  DEVICE_EMULATORS_UNAVAILABLE: () => ({ title: t("Emulators could not be listed") }),
  DEVICE_ACTION_UNSUPPORTED: () => ({ title: t("This device does not support this action") }),
};

export function deviceProblem(error: string): DeviceProblem | undefined {
  const code = /\bDEVICE_[A-Z_]+\b/.exec(error)?.[0];
  return code ? PROBLEMS[code]?.() : undefined;
}

const LISTED_DEVICE_PROBLEM =
  /^DEVICE_(?:UNAUTHORIZED|USB_DENIED|NOT_READY|ANDROID_TOO_OLD): (\S+): /;

/**
 * Separates what the Host says about one listed device from a failed discovery: a phone that waits
 * for approval does not make the rest of the list unknown, and a source that is still being read
 * (`pending`) has not failed.
 */
export function splitDiscoveryErrors(errors: readonly string[]) {
  const failures: string[] = [];
  const devices: Record<string, string> = {};
  let pending = false;
  for (const error of errors) {
    const id = LISTED_DEVICE_PROBLEM.exec(error)?.[1];
    if (id) devices[id] = error;
    else if (isPendingDiscovery(error)) pending = true;
    else failures.push(error);
  }
  return { failures, devices, pending };
}

/** The Host's own sentences for a missing SDK, in the app's language; other reasons as they are. */
export function platformReason(item: DeviceHostStatus["platforms"][number]): string {
  if (/^(?:Android tools were not found|Set ANDROID_HOME)/.test(item.reason ?? ""))
    return t("Android tools are missing");
  if (item.reason?.startsWith("iOS Simulator requires a Mac"))
    return t("iOS simulators need a Mac with Xcode and a simulator runtime.");
  return item.reason ?? t("Unavailable");
}

/** Why each setup-sheet action is off: what the computer lacks first, else the action in flight. */
export function setupActionReasons(
  status: Pick<DeviceHostStatus, "installed" | "running">,
  sdkAvailable: boolean,
) {
  const busy = t("Wait for the current device operation to finish");
  return {
    refresh: busy,
    setup: sdkAvailable ? busy : t("No Android or iOS tools were found on that computer."),
    start: !status.installed
      ? t("Install the device tools first.")
      : status.running
        ? t("The device service is already running.")
        : busy,
    stop: status.running ? busy : t("The device service is not running."),
  };
}
