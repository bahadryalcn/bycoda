import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";

// Must match the desktop app's Tauri identifiers (src-tauri/tauri*.conf.json).
const RELEASE_IDENTIFIER = "com.bycoda.desktop";
const DEV_IDENTIFIER = "com.bycoda.desktop.dev";

const isDirectory = (path: string) =>
  stat(path).then(
    (info) => info.isDirectory(),
    () => false,
  );

/**
 * The desktop app's data directories on this machine: where its per-account provider profiles
 * (`provider-accounts/`) and `terminal-profiles.json` live. An explicit override wins, then an
 * isolated development profile, else the release app's directory, falling back to the dev app's
 * only when there is no release directory. No database is read to find them.
 */
export async function desktopDataDirs(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  home = homedir(),
): Promise<string[]> {
  const explicit = env.BYCODA_DESKTOP_DB;
  if (explicit) {
    const dirs = [
      ...new Set(
        explicit
          .split(delimiter)
          .filter(Boolean)
          .map((path) => dirname(path)),
      ),
    ];
    return (
      await Promise.all(dirs.map(async (dir) => ((await isDirectory(dir)) ? dir : undefined)))
    ).filter((dir): dir is string => dir !== undefined);
  }
  if (env.BYCODA_DESKTOP_DATA_DIR)
    return (await isDirectory(env.BYCODA_DESKTOP_DATA_DIR)) ? [env.BYCODA_DESKTOP_DATA_DIR] : [];
  const base =
    platform === "win32"
      ? env.APPDATA || join(home, "AppData", "Roaming")
      : platform === "darwin"
        ? join(home, "Library", "Application Support")
        : env.XDG_DATA_HOME || join(home, ".local", "share");
  const release = join(base, RELEASE_IDENTIFIER);
  if (await isDirectory(release)) return [release];
  const dev = join(base, DEV_IDENTIFIER);
  return (await isDirectory(dev)) ? [dev] : [];
}
