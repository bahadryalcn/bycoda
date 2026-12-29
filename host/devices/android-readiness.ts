/** Live video and `adb exec-out` need Android 5. */
const OLDEST_VIEWABLE_SDK = 21;

/** `CODE: serial: sentence`. Panels match the code and serial; everyone else can read it as is. */
const problem = (code: string, serial: string, sentence: string) =>
  `${code}: ${serial}: ${sentence}`;

/** A listed phone that is not usable cannot be booted from here. */
export const deviceOffMessage = (device: { physical: boolean }, purpose: string) =>
  device.physical
    ? "The phone is not ready. Unlock it, allow USB debugging and refresh devices"
    : `Boot the device before ${purpose}`;

export type AdbDevice = {
  serial: string;
  online: boolean;
  emulator: boolean;
  /** The model name `adb` reports, when it does. */
  model?: string;
  /** Why a connected phone cannot be used yet. */
  problem?: string;
};

const ADB_STATES =
  /^(?:device|unauthorized|authorizing|connecting|offline|recovery|rescue|sideload|bootloader|host|no permissions)\b/;

/** Reads `adb devices -l`, whose daemon messages share the output with the devices. */
export function parseAdbDevices(output: string): AdbDevice[] {
  return output.split(/\r?\n/).flatMap((line) => {
    const row = line.trim();
    const serial = row.split(/\s+/, 1)[0];
    const rest = row.slice(serial.length).trim();
    const state = ADB_STATES.exec(rest)?.[0];
    if (!serial || !state || serial === "*") return [];
    const emulator = /^emulator-\d+$/.test(serial);
    const model = /\bmodel:(\S+)/.exec(rest)?.[1].replaceAll("_", " ");
    return [
      {
        serial,
        online: state === "device",
        emulator,
        model,
        problem: state === "device" ? undefined : phoneProblem(serial, state),
      },
    ];
  });
}

function phoneProblem(serial: string, state: string) {
  if (state === "unauthorized" || state === "authorizing")
    return problem(
      "DEVICE_UNAUTHORIZED",
      serial,
      "The phone is waiting for approval. Unlock it and tap Allow on its USB debugging question.",
    );
  if (state === "no permissions")
    return problem(
      "DEVICE_USB_DENIED",
      serial,
      "This user may not use the phone's USB connection. Install the Android udev rules, add the user to the plugdev group and reconnect the phone.",
    );
  return problem(
    "DEVICE_NOT_READY",
    serial,
    `The phone is not ready (${state}). Unlock it, reconnect its cable and refresh devices.`,
  );
}

/** AVD names only: newer emulators print log lines such as `INFO | Storing crashdata` as well. */
export function parseAvdNames(output: string): string[] {
  return output
    .split(/\r?\n/)
    .map((name) => name.trim())
    .filter((name) => name && !name.includes("|") && !/^(?:INFO|WARNING|ERROR)\b.*:/.test(name));
}

export type AndroidVersion = { release: string; sdk: number };

/** Both lines of `getprop ro.build.version.release; getprop ro.build.version.sdk`. */
export function parseAndroidVersion(output: string): AndroidVersion | undefined {
  const [release, sdk] = output.trim().split(/\s*\r?\n\s*/);
  return release && /^\d{1,3}$/.test(sdk ?? "")
    ? { release: release.slice(0, 40), sdk: Number(sdk) }
    : undefined;
}

export function tooOldToView(serial: string, version: AndroidVersion | undefined) {
  return version && version.sdk < OLDEST_VIEWABLE_SDK
    ? problem(
        "DEVICE_ANDROID_TOO_OLD",
        serial,
        `Android ${version.release} is too old to show its screen here. It needs Android 5 or newer.`,
      )
    : undefined;
}

const EMULATOR_FAILURES: [RegExp, string][] = [
  [
    /requires hardware acceleration|\/dev\/kvm|permissions to use KVM|KVM line in \/etc\/group|HAXM? is not|hypervisor (?:driver |platform )?is not|no hypervisor/i,
    "DEVICE_EMULATOR_NO_VIRTUALIZATION: This computer cannot run Android emulators yet. Turn on virtualization in its BIOS; on Windows also turn on Windows Hypervisor Platform, on Linux add the user to the kvm group.",
  ],
  [
    /Cannot find AVD system path|Broken AVD|(?:missing|find|no initial) system image/i,
    "DEVICE_EMULATOR_IMAGE_MISSING: The system image of this emulator is missing. Install it in Android Studio's Device Manager.",
  ],
  [
    /not (?:have )?enough (?:free )?(?:disk )?space/i,
    "DEVICE_EMULATOR_DISK_FULL: There is not enough free disk space to start this emulator.",
  ],
];

/** The cause a person can act on, for what an emulator printed before it ended. */
export function emulatorFailure(log: string): string | undefined {
  return EMULATOR_FAILURES.find(([pattern]) => pattern.test(log))?.[1];
}
