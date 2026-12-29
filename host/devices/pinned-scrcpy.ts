import { spawn } from "node:child_process";
import { access, readFile } from "node:fs/promises";
import type { Socket } from "node:net";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { execFileAsync } from "../../src/shared/lib/processExecution.node";
import { DEVICE_HUB_VERSION } from "../../src/shared/model/host-contracts/native-devices";
import type { AndroidTouchControl } from "./android-device-touch";

// The packet layout and launch options used here and in the Android device modules were read from
// release 0.12.0 and checked against the pinned release.
const PINNED_HUB_VERSION = DEVICE_HUB_VERSION;

/** One message of the video socket: a new picture size, codec parameters or one access unit. */
export type ScrcpyMessage =
  | { type: "session"; width: number; height: number }
  | { type: "frame"; data: Buffer; pts: bigint; isConfig: boolean; isKey: boolean };

/** Picture and control of one device in a single session. */
export type ScrcpySession = {
  meta: { width: number; height: number };
  controlSocket: Socket;
  proc: AndroidTouchControl["proc"];
  /** Null after the stream ended cleanly. */
  readFrame(): Promise<ScrcpyMessage | null>;
  close(): Promise<void>;
};

/** The vendor defaults to `adb` on PATH and visible Windows consoles, so both are replaced. */
export function adbDependencies(adb: string) {
  return {
    runAdb: async (
      serial: string,
      args: string[],
      options: { timeoutMs: number; signal?: AbortSignal },
    ) => {
      // Before Android 7 `adb shell` always exits with 0, so a file test must answer in words.
      const probe = args[0] === "shell" && args[1] === "test";
      if (probe) args = ["shell", `${args.slice(1).join(" ")} && echo present`];
      try {
        const { stdout, stderr } = await execFileAsync(adb, ["-s", serial, ...args], {
          timeout: options.timeoutMs,
          signal: options.signal,
          windowsHide: true,
          maxBuffer: 8 * 1024 * 1024,
          encoding: "utf8",
          lane: "control",
        });
        return {
          status: probe && !stdout.includes("present") ? 1 : 0,
          signal: null,
          stdout,
          stderr,
          timedOut: false,
          error: undefined,
        };
      } catch (caught) {
        const error = caught as NodeJS.ErrnoException & {
          code?: number | string | null;
          signal?: NodeJS.Signals | null;
          killed?: boolean;
          stdout?: string;
          stderr?: string;
        };
        const code = error?.code;
        return {
          status: typeof code === "number" ? code : null,
          signal: error?.signal ?? null,
          stdout: typeof error?.stdout === "string" ? error.stdout : "",
          stderr: typeof error?.stderr === "string" ? error.stderr : "",
          timedOut: Boolean(error?.killed && !options.signal?.aborted),
          error: typeof code !== "number" ? error : undefined,
        };
      }
    },
    spawnAdb: (serial: string, args: string[]) =>
      spawn(adb, ["-s", serial, ...args], {
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
        shell: false,
      }),
  };
}

const scrcpyServerDownloads = new Map<string, Promise<string>>();

function abortError(signal: AbortSignal): Error {
  return signal.reason instanceof Error
    ? signal.reason
    : new Error(signal.reason ? String(signal.reason) : "DEVICE_TOUCH_OPEN_ABORTED");
}

async function resolvePinnedScrcpyServer(vendor: string, signal: AbortSignal): Promise<string> {
  if (signal.aborted) throw abortError(signal);
  const bundledServer = join(vendor, "vendor/scrcpy-server-v4.0");
  try {
    await access(bundledServer);
    return bundledServer;
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code !== "ENOENT") throw error;
  }
  if (signal.aborted) throw abortError(signal);

  let download = scrcpyServerDownloads.get(vendor);
  if (!download) {
    const serverEntry = pathToFileURL(join(vendor, "dist/scrcpy-server.js")).href;
    const pending = (async () => {
      const serverModule = (await import(/* @vite-ignore */ serverEntry)) as {
        ensureScrcpyServer?: () => Promise<string>;
      };
      if (typeof serverModule.ensureScrcpyServer !== "function")
        throw new Error("DEVICE_TOUCH_SERVER_UNAVAILABLE");
      const serverPath = await serverModule.ensureScrcpyServer();
      if (typeof serverPath !== "string" || !serverPath)
        throw new Error("DEVICE_TOUCH_SERVER_UNAVAILABLE");
      return serverPath;
    })();
    download = pending.finally(() => {
      if (scrcpyServerDownloads.get(vendor) === download) scrcpyServerDownloads.delete(vendor);
    });
    // Callers may abort before the shared download settles; observe rejections to avoid unhandledRejection.
    void download.catch(() => undefined);
    scrcpyServerDownloads.set(vendor, download);
  }

  let onAbort: (() => void) | undefined;
  try {
    return await Promise.race([
      download,
      new Promise<never>((_resolve, reject) => {
        if (signal.aborted) {
          reject(abortError(signal));
          return;
        }
        onAbort = () => reject(abortError(signal));
        signal.addEventListener("abort", onAbort, { once: true });
      }),
    ]);
  } finally {
    if (onAbort) signal.removeEventListener("abort", onAbort);
  }
}

type PinnedDependencies = ReturnType<typeof adbDependencies> & { ensureServer(): Promise<string> };
type PinnedScrcpy = {
  startScrcpyControl(
    options: { serial: string; signal: AbortSignal },
    dependencies: PinnedDependencies,
  ): Promise<AndroidTouchControl>;
  startScrcpy(
    options: {
      serial: string;
      signal: AbortSignal;
      maxFps: number;
      bitRate: number;
      maxSize: number;
    },
    dependencies: PinnedDependencies,
  ): Promise<ScrcpySession>;
};

async function pinnedScrcpy(adb: string, packageRoot: string, signal: AbortSignal) {
  const manifest = JSON.parse(await readFile(join(packageRoot, "package.json"), "utf8")) as {
    name?: unknown;
    version?: unknown;
  };
  if (manifest.name !== "expo-device-hub" || manifest.version !== PINNED_HUB_VERSION)
    throw new Error("DEVICE_TOUCH_UNSUPPORTED_HUB");
  const vendor = join(packageRoot, "vendor/serve-emu");
  const serverPath = await resolvePinnedScrcpyServer(vendor, signal);
  if (signal.aborted) throw abortError(signal);
  const entry = pathToFileURL(join(vendor, "dist/scrcpy.js")).href;
  return {
    scrcpy: (await import(/* @vite-ignore */ entry)) as PinnedScrcpy,
    dependencies: { ...adbDependencies(adb), ensureServer: async () => serverPath },
  };
}

/** Control only: input without a video encoder. */
export async function openPinnedControl(
  adb: string,
  packageRoot: string,
  serial: string,
  signal: AbortSignal,
): Promise<AndroidTouchControl> {
  const { scrcpy, dependencies } = await pinnedScrcpy(adb, packageRoot, signal);
  return scrcpy.startScrcpyControl({ serial, signal }, dependencies);
}

/** Picture and control in one session, at most `maxSize` pixels on the long side. */
export async function openPinnedSession(
  adb: string,
  packageRoot: string,
  serial: string,
  video: { maxFps: number; bitRate: number; maxSize: number },
  signal: AbortSignal,
): Promise<ScrcpySession> {
  const { scrcpy, dependencies } = await pinnedScrcpy(adb, packageRoot, signal);
  return scrcpy.startScrcpy({ serial, signal, ...video }, dependencies);
}
