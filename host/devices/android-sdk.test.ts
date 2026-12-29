import { delimiter, join } from "node:path";
import { describe, expect, it } from "vitest";
import { androidSdkRoot } from "./android-sdk";

const files = (...paths: string[]) => {
  const known = new Set(paths);
  return (path: string) => known.has(path);
};
const adb = (root: string, suffix = "") => join(root, "platform-tools", `adb${suffix}`);
const emulator = (root: string, suffix = "") => join(root, "emulator", `emulator${suffix}`);

describe("Android SDK lookup", () => {
  it("keeps a configured SDK, but not one that no longer has adb", () => {
    const env = { HOME: "/home/me", ANDROID_HOME: "/old", ANDROID_SDK_ROOT: "/mine" };
    const studio = join("/home/me", "Android/Sdk");
    expect(androidSdkRoot("linux", env, files(adb("/mine"), adb(studio), emulator(studio)))).toBe(
      "/mine",
    );
    expect(androidSdkRoot("linux", env, files(adb(studio)))).toBe(studio);
    // Nothing usable: the configured folder is what an error should name.
    expect(androidSdkRoot("linux", env, files())).toBe("/old");
    expect(androidSdkRoot("linux", { HOME: "/home/me" }, files())).toBeUndefined();
  });

  it("prefers an SDK that can start emulators and finds one through PATH", () => {
    const studio = join("/Users/me", "Library/Android/sdk");
    const brew = "/opt/homebrew/share/android-commandlinetools";
    const env = { HOME: "/Users/me" };
    expect(androidSdkRoot("darwin", env, files(adb(studio), adb(brew), emulator(brew)))).toBe(brew);
    expect(androidSdkRoot("darwin", env, files(adb(studio), adb(brew)))).toBe(studio);

    // No drive letter: PATH separates folders with a colon where this may run.
    const custom = join("/tools", "sdk");
    expect(
      androidSdkRoot(
        "win32",
        {
          LOCALAPPDATA: "C:/me",
          Path: ["/x", `"${join(custom, "platform-tools")}"`].join(delimiter),
        },
        files(adb(custom, ".exe")),
      ),
    ).toBe(custom);
  });
});
