import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, join } from "node:path";

type Exists = (path: string) => boolean;

const adbName = (platform: NodeJS.Platform) => (platform === "win32" ? "adb.exe" : "adb");
const emulatorName = (platform: NodeJS.Platform) =>
  platform === "win32" ? "emulator.exe" : "emulator";

/** Directories on PATH, unquoted: Windows accepts `"C:\with spaces"` there. */
export function pathDirectories(env: NodeJS.ProcessEnv): string[] {
  return (env.PATH ?? env.Path ?? "")
    .split(delimiter)
    .map((directory) => directory.trim().replace(/^"(.*)"$/, "$1"))
    .filter(Boolean);
}

/** Where Android Studio, Visual Studio, Homebrew and Linux packages put an SDK. */
function usualRoots(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): string[] {
  if (platform === "win32") {
    const home = env.USERPROFILE ?? homedir();
    const programs = env["ProgramFiles(x86)"];
    return [
      join(env.LOCALAPPDATA ?? join(home, "AppData/Local"), "Android/Sdk"),
      ...(programs ? [join(programs, "Android/android-sdk")] : []),
    ];
  }
  const home = env.HOME ?? homedir();
  if (platform === "darwin")
    return [
      join(home, "Library/Android/sdk"),
      "/opt/homebrew/share/android-commandlinetools",
      "/usr/local/share/android-commandlinetools",
    ];
  return platform === "linux"
    ? [join(home, "Android/Sdk"), "/usr/lib/android-sdk", "/opt/android-sdk"]
    : [];
}

/**
 * Folders that hold a standalone `adb`. A Host started by the desktop app or the system does not
 * get the PATH of a terminal.
 */
export function standaloneToolDirectories(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
): string[] {
  if (platform === "win32")
    return env.LOCALAPPDATA ? [join(env.LOCALAPPDATA, "Microsoft/WinGet/Links")] : [];
  return platform === "darwin"
    ? ["/opt/homebrew/bin", "/usr/local/bin"]
    : ["/usr/bin", "/usr/local/bin"];
}

/**
 * The SDK this Host works with. A configured folder wins while it has `adb`; a stale one does not
 * hide a working installation. Otherwise an SDK that can also start emulators comes first.
 */
export function androidSdkRoot(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  exists: Exists = existsSync,
): string | undefined {
  const hasAdb = (root: string) => exists(join(root, "platform-tools", adbName(platform)));
  const configured = [env.ANDROID_HOME, env.ANDROID_SDK_ROOT].filter((root) => !!root) as string[];
  const chosen = configured.find(hasAdb);
  if (chosen) return chosen;
  const found = [
    ...usualRoots(platform, env),
    ...pathDirectories(env)
      .filter((directory) => basename(directory) === "platform-tools")
      .map((directory) => dirname(directory)),
  ].filter(hasAdb);
  return (
    found.find((root) => exists(join(root, "emulator", emulatorName(platform)))) ??
    found[0] ??
    configured[0]
  );
}
