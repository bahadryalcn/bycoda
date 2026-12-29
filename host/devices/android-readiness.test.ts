import { describe, expect, it } from "vitest";
import {
  emulatorFailure,
  parseAdbDevices,
  parseAndroidVersion,
  parseAvdNames,
  tooOldToView,
} from "./android-readiness";

describe("Android readiness", () => {
  it("says why a connected phone cannot be used and ignores adb's own messages", () => {
    const devices = parseAdbDevices(
      [
        "* daemon not running; starting now at tcp:5037",
        "* daemon started successfully",
        "List of devices attached",
        "PIXEL                  device usb:1-1 product:p model:Pixel_9_Pro device:p transport_id:1",
        "192.168.1.5:5555       unauthorized transport_id:2",
        "XIAOMI                 no permissions (missing udev rules? user is in the plugdev group); see [http://developer.android.com/tools/device.html] usb:1-2",
        "SAMSUNG                recovery usb:1-3",
        "emulator-5554          offline",
        "",
      ].join("\r\n"),
    );
    expect(
      devices.map(({ serial, online, problem }) => [serial, online, problem?.split(":")[0]]),
    ).toEqual([
      ["PIXEL", true, undefined],
      ["192.168.1.5:5555", false, "DEVICE_UNAUTHORIZED"],
      ["XIAOMI", false, "DEVICE_USB_DENIED"],
      ["SAMSUNG", false, "DEVICE_NOT_READY"],
      ["emulator-5554", false, "DEVICE_NOT_READY"],
    ]);
    expect(devices[0].model).toBe("Pixel 9 Pro");
    expect(devices[1].problem).toMatch(/^DEVICE_UNAUTHORIZED: 192\.168\.1\.5:5555: /);
  });

  it("does not take the emulator's log lines for emulators", () => {
    expect(
      parseAvdNames(
        "INFO    | Storing crashdata in: /tmp/android-me/emu-crash.db, detection is enabled\nPixel_9\nPixel 9\n\n",
      ),
    ).toEqual(["Pixel_9", "Pixel 9"]);
  });

  it("refuses to show the screen only below Android 5", () => {
    const old = parseAndroidVersion("4.4.2\r\n19\r\n");
    expect(tooOldToView("PHONE", old)).toMatch(/^DEVICE_ANDROID_TOO_OLD: PHONE: Android 4\.4\.2 /);
    expect(tooOldToView("PHONE", parseAndroidVersion("5.0.2\n21\n"))).toBeUndefined();
    expect(parseAndroidVersion("error: closed")).toBeUndefined();
  });

  it.each([
    [
      "FATAL | Not enough space to create userdata partition. Available: 3402.54 MB, need 7372.80 MB.",
      "DEVICE_EMULATOR_DISK_FULL",
    ],
    [
      "FATAL | Broken AVD system path. Check your ANDROID_SDK_ROOT value",
      "DEVICE_EMULATOR_IMAGE_MISSING",
    ],
    [
      "ERROR | x86_64 emulation currently requires hardware acceleration!",
      "DEVICE_EMULATOR_NO_VIRTUALIZATION",
    ],
    ["INFO | Disk space requirements to run avd: `Pixel` are met", undefined],
    ["The KVM line in /etc/group is: [kvm:x:991:]", "DEVICE_EMULATOR_NO_VIRTUALIZATION"],
  ])("names the cause behind %s", (log, code) => {
    expect(emulatorFailure(log)?.split(":")[0]).toBe(code);
  });
});
