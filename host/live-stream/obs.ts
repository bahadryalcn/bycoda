import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { access, mkdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import OBSWebSocket from "obs-websocket-js";
import { z } from "zod";
import { execFileAsync as exec } from "../../src/shared/lib/processExecution.node";
import type { LiveStreamStatus } from "../../src/shared/model/host-contracts/live-stream";
import type { SecretValueStore } from "../secrets/secret-store";
import { readStateFile, writeFileAtomic } from "../storage/atomic-write";

const PASSWORD = "live-stream-obs-websocket";
const STREAM_KEY = "live-stream-obs-stream-key";
const PREVIOUS_DESTINATION = "live-stream-obs-previous-destination";
const previousDestinationSchema = z.object({
  streamServiceType: z.string().min(1),
  streamServiceSettings: z.record(z.string(), z.json()),
});
const configSchema = z.looseObject({
  server_port: z.number().int().min(1).max(65535).default(4455),
  server_enabled: z.boolean().optional(),
  auth_required: z.boolean().optional(),
  server_password: z.string().optional(),
});
type Authorize = () => Promise<void>;
/** Aitum Vertical's obs-websocket vendor; output 0 must already exist in its settings. */
const AITUM_VENDOR = "aitum-vertical-canvas";
const AITUM_IDLE = { server: "rtmp://127.0.0.1/off", key: "off" };
export type SocialCanvases = { horizontal: boolean; vertical: boolean };
export type SocialOutput = { server: string; key: string };
export type SocialPlan = { scene: string; horizontal?: SocialOutput; vertical?: SocialOutput };

async function isExecutableFile(candidate: string, platform: NodeJS.Platform): Promise<boolean> {
  const mode = platform === "win32" ? constants.F_OK : constants.X_OK;
  return stat(candidate)
    .then(
      async (info) =>
        info.isFile() &&
        (await access(candidate, mode).then(
          () => true,
          () => false,
        )),
    )
    .catch(() => false);
}

async function findExecutableOnPath(
  names: readonly string[],
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): Promise<string | undefined> {
  const directories = (env.PATH ?? env.Path ?? "")
    .split(delimiter)
    .map((entry) => entry.trim().replace(/^"(.*)"$/, "$1"))
    .filter(Boolean);
  for (const directory of directories) {
    for (const name of names) {
      const candidate = join(directory, name);
      if (await isExecutableFile(candidate, platform)) return candidate;
    }
  }
  return undefined;
}

/** Resolves the installed OBS Studio executable on Windows, macOS, or Linux. */
export async function resolveObsPath(
  options: {
    platform?: NodeJS.Platform;
    env?: NodeJS.ProcessEnv;
    home?: string;
  } = {},
): Promise<string> {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const home = options.home ?? homedir();

  if (platform === "win32") {
    if (!env.APPDATA) throw new Error("OBS WebSocket settings are unavailable.");
    const roots = new Set(
      [
        env.ProgramFiles,
        env["ProgramW6432"],
        env.LOCALAPPDATA ? join(env.LOCALAPPDATA, "Programs") : undefined,
        env.LOCALAPPDATA,
      ].filter(Boolean) as string[],
    );
    for (const root of roots) {
      const executable = join(root, "obs-studio", "bin", "64bit", "obs64.exe");
      if (await isExecutableFile(executable, platform)) return executable;
    }
    const onPath = await findExecutableOnPath(["obs64.exe", "obs.exe"], env, platform);
    if (onPath) return onPath;
    throw new Error("OBS Studio was not found. Install OBS Studio and try setup again.");
  }

  if (platform === "darwin") {
    const candidates = [
      "/Applications/OBS.app/Contents/MacOS/OBS",
      join(home, "Applications", "OBS.app", "Contents", "MacOS", "OBS"),
    ];
    for (const executable of candidates) {
      if (await isExecutableFile(executable, platform)) return executable;
    }
    const onPath = await findExecutableOnPath(["obs", "OBS"], env, platform);
    if (onPath) return onPath;
    throw new Error("OBS Studio was not found. Install OBS Studio and try setup again.");
  }

  if (platform === "linux") {
    const onPath = await findExecutableOnPath(["obs"], env, platform);
    if (onPath) return onPath;
    const candidates = [
      "/usr/bin/obs",
      "/usr/local/bin/obs",
      "/snap/bin/obs",
      "/var/lib/flatpak/exports/bin/com.obsproject.Studio",
      join(home, ".local", "share", "flatpak", "exports", "bin", "com.obsproject.Studio"),
    ];
    for (const executable of candidates) {
      if (await isExecutableFile(executable, platform)) return executable;
    }
    throw new Error("OBS Studio was not found. Install OBS Studio and try setup again.");
  }

  throw new Error("Automatic OBS setup is available on Windows, macOS, and Linux.");
}

async function isObsRunning(platform: NodeJS.Platform = process.platform) {
  if (platform === "win32") {
    const { stdout } = await exec(
      "tasklist.exe",
      ["/FI", "IMAGENAME eq obs64.exe", "/FO", "CSV", "/NH"],
      {
        windowsHide: true,
        timeout: 4_000,
      },
    );
    return /^"obs64\.exe",/im.test(stdout);
  }
  const processName = platform === "darwin" ? "OBS" : "obs";
  try {
    const { stdout } = await exec("pgrep", ["-x", processName], { timeout: 4_000 });
    return stdout.trim().length > 0;
  } catch (error: unknown) {
    if ((error as { code?: unknown } | null)?.code === 1) return false;
    throw error;
  }
}

/** Each connection owns only local OBS and closes even when a request times out. */
export class LiveStreamObs {
  private observed: LiveStreamStatus["obs"] = { configured: false };
  private nextProbe = 0;
  private pendingProbe?: Promise<unknown>;

  private readonly pause: (ms: number) => Promise<unknown>;
  private readonly platformOption?: NodeJS.Platform;
  private readonly envOption?: NodeJS.ProcessEnv;
  private readonly homeOption?: string;

  /** `options.delay` replaces the wait between probes in tests; request timeouts stay on the real timer. */
  constructor(
    private readonly secrets: SecretValueStore,
    options: {
      delay?: (ms: number) => Promise<unknown>;
      platform?: NodeJS.Platform;
      env?: NodeJS.ProcessEnv;
      home?: string;
    } = {},
  ) {
    this.pause = options.delay ?? ((ms) => delay(ms));
    this.platformOption = options.platform;
    this.envOption = options.env;
    this.homeOption = options.home;
  }

  private get platform() {
    return this.platformOption ?? process.platform;
  }

  private get env() {
    return this.envOption ?? process.env;
  }

  private get home() {
    return this.homeOption ?? homedir();
  }

  configureView(configured: boolean) {
    this.observed = { configured };
  }

  view() {
    if (this.observed.configured && this.nextProbe <= Date.now() && !this.pendingProbe) {
      this.nextProbe = Date.now() + 5_000;
      this.pendingProbe = this.withObs(this.readBack.bind(this))
        .catch(() => {
          this.observed = { ...this.observed, streaming: undefined, scene: undefined };
        })
        .finally(() => {
          this.pendingProbe = undefined;
        });
    }
    return this.observed;
  }

  private configPath() {
    if (this.platform === "win32") {
      if (!this.env.APPDATA) throw new Error("OBS WebSocket settings are unavailable.");
      return join(this.env.APPDATA, "obs-studio", "plugin_config", "obs-websocket", "config.json");
    }
    if (this.platform === "darwin") {
      return join(
        this.home,
        "Library",
        "Application Support",
        "obs-studio",
        "plugin_config",
        "obs-websocket",
        "config.json",
      );
    }
    const configRoot = this.env.XDG_CONFIG_HOME ?? join(this.home, ".config");
    return join(configRoot, "obs-studio", "plugin_config", "obs-websocket", "config.json");
  }

  private async config() {
    const state = await readStateFile(
      this.configPath(),
      (raw) => configSchema.parse(JSON.parse(raw)),
      {
        quarantine: false,
      },
    );
    if (state.status === "corrupt") throw new Error("OBS WebSocket settings could not be read.");
    return state.value ?? configSchema.parse({});
  }

  private async withObs<T>(
    run: (client: OBSWebSocket, assertConnected: () => void) => Promise<T>,
    timeout = 7_000,
  ): Promise<T> {
    const config = await this.config();
    const password = await this.secrets.get(PASSWORD);
    if (!config.server_enabled || !config.auth_required || !password)
      throw new Error("Run OBS setup to enable authenticated local control.");
    const client = new OBSWebSocket();
    const controller = new AbortController();
    let expired = false;
    try {
      return await Promise.race([
        client.connect(`ws://127.0.0.1:${config.server_port}`, password).then(async () => {
          if (expired) {
            await client.disconnect();
            throw new Error("OBS did not respond in time.");
          }
          return run(client, () => {
            if (expired) throw new Error("OBS request expired.");
          });
        }),
        delay(timeout, undefined, { signal: controller.signal }).then(() => {
          expired = true;
          throw new Error("OBS did not respond in time.");
        }),
      ]);
    } catch (error) {
      if (error instanceof LiveStreamObsActionError) throw error;
      throw new Error(
        "OBS did not complete the request. Open OBS and check its WebSocket settings.",
      );
    } finally {
      expired = true;
      controller.abort();
      void client.disconnect().catch(() => {});
    }
  }

  /** Enables OBS's authenticated local WebSocket control, launching OBS when it is closed. */
  async setup(authorize: Authorize) {
    const executable = await resolveObsPath({
      platform: this.platform,
      env: this.env,
      home: this.home,
    });
    const config = await this.config();
    const running = await isObsRunning(this.platform);
    await authorize();
    if (running) {
      if (!config.server_enabled || !config.auth_required || !config.server_password)
        throw new Error(
          "Close OBS before enabling its authenticated WebSocket server, then run setup again.",
        );
      await this.secrets.set(PASSWORD, config.server_password);
    } else {
      const password =
        config.server_enabled && config.auth_required && config.server_password
          ? config.server_password
          : randomBytes(30).toString("base64url");
      await this.secrets.set(PASSWORD, password);
      const path = this.configPath();
      await mkdir(dirname(path), { recursive: true });
      await authorize();
      if (await isObsRunning(this.platform))
        throw new Error("OBS opened during setup. Close it and run setup again.");
      await writeFileAtomic(
        path,
        JSON.stringify(
          {
            ...config,
            first_load: false,
            server_enabled: true,
            auth_required: true,
            server_password: password,
          },
          null,
          2,
        ),
      );
      const child = spawn(executable, [], {
        cwd: dirname(executable),
        detached: true,
        stdio: "ignore",
        windowsHide: true,
      });
      await new Promise<void>((resolve, reject) => {
        child.once("spawn", resolve);
        child.once("error", () => reject(new Error("OBS Studio could not be launched.")));
      });
      child.unref();
      for (let attempt = 0; attempt < 12; attempt++) {
        await this.pause(750);
        if (await this.withObs(async () => true, 1_000).catch(() => false)) break;
      }
    }

    await this.withObs(async (client) => {
      await authorize();
      this.configureView(true);
      await this.readBack(client);
    });
  }

  /** Name of the scene OBS currently shows on program. */
  async currentScene() {
    return this.withObs(async (client) => {
      const { currentProgramSceneName } = await client.call("GetCurrentProgramScene");
      return currentProgramSceneName;
    });
  }

  async stream(action: "start" | "stop", authorize: Authorize) {
    await this.withObs(async (client) => {
      const { outputActive } = await client.call("GetStreamStatus");
      if (outputActive !== (action === "start")) {
        await authorize();
        await client.call(action === "start" ? "StartStream" : "StopStream");
      }
      await this.readBack(client);
    });
  }

  async credentials(server: string, key: string) {
    this.validateDestination(server);
    await this.withObs(async (client) => {
      const { outputActive } = await client.call("GetStreamStatus");
      if (outputActive)
        throw new LiveStreamObsActionError(
          "Stop streaming before changing the stream destination.",
        );
      await this.secrets.set(STREAM_KEY, key);
      await this.setDestination(client, server, key);
      // The owner chose this destination, so the pre-Social snapshot is obsolete.
      await this.secrets.delete(PREVIOUS_DESTINATION);
      await this.readBack(client);
    });
  }

  /** Keeps the owner's own OBS stream service, key included, in the credential store only. */
  private async snapshotDestination(client: OBSWebSocket) {
    // An existing snapshot is the owner's original: a retry must not replace it with a managed key.
    if (await this.secrets.get(PREVIOUS_DESTINATION)) return;
    const current = await client.call("GetStreamServiceSettings");
    await this.secrets.set(PREVIOUS_DESTINATION, JSON.stringify(current));
  }

  /** Puts the owner's previous OBS stream service back. False when it could not be restored. */
  async restoreDestination() {
    const raw = await this.secrets.get(PREVIOUS_DESTINATION);
    if (!raw) return true;
    const previous = previousDestinationSchema.safeParse(
      (() => {
        try {
          return JSON.parse(raw);
        } catch {
          return undefined;
        }
      })(),
    );
    if (!previous.success) {
      await this.secrets.delete(PREVIOUS_DESTINATION);
      return true;
    }
    return this.withObs(async (client) => {
      const { outputActive, outputReconnecting } = await client.call("GetStreamStatus");
      if (outputActive || outputReconnecting) return false;
      // OBS rejects empty settings (403), and an owner who never set a service has none:
      // clearing to a blank custom server still removes the managed key.
      await client.call(
        "SetStreamServiceSettings",
        Object.keys(previous.data.streamServiceSettings).length
          ? previous.data
          : { streamServiceType: "rtmp_custom", streamServiceSettings: { server: "", key: "" } },
      );
      await this.secrets.delete(PREVIOUS_DESTINATION);
      return true;
    }).catch(() => false);
  }

  private validateDestination(server: string) {
    const url = URL.parse(server);
    if (
      !url ||
      !["rtmp:", "rtmps:"].includes(url.protocol) ||
      !url.hostname ||
      url.username ||
      url.password ||
      url.hash
    )
      throw new Error("Enter a valid RTMP or RTMPS server URL.");
  }

  private async setDestination(client: OBSWebSocket, server: string, key: string) {
    this.validateDestination(server);
    await client.call("SetStreamServiceSettings", {
      streamServiceType: "rtmp_custom",
      streamServiceSettings: { server, key },
    });
  }

  /**
   * One request to the Aitum Vertical plugin. OBS answers code 600 when no vendor has that name,
   * which is how a missing or not yet loaded plugin shows up; `success: false` means no canvas.
   */
  private async vertical(
    client: OBSWebSocket,
    requestType: string,
    requestData: Record<string, string | number> = {},
  ) {
    const answer = await client
      .call("CallVendorRequest", { vendorName: AITUM_VENDOR, requestType, requestData })
      .catch((error: unknown) => {
        if ((error as { code?: unknown } | null)?.code === 600)
          throw new LiveStreamObsActionError("VERTICAL_CANVAS_UNAVAILABLE");
        throw error;
      });
    const data = answer.responseData as { success?: boolean; streaming?: boolean };
    if (data.success !== true) throw new LiveStreamObsActionError("VERTICAL_CANVAS_UNAVAILABLE");
    return data;
  }

  private async verticalStreaming(client: OBSWebSocket) {
    return (await this.vertical(client, "status")).streaming === true;
  }

  private async checkSocial(client: OBSWebSocket, scene: string, canvases: SocialCanvases) {
    if (canvases.horizontal) {
      const { outputActive, outputReconnecting } = await client.call("GetStreamStatus");
      if (outputActive || outputReconnecting)
        throw new LiveStreamObsActionError("OBS_ALREADY_STREAMING");
    }
    const { scenes } = await client.call("GetSceneList");
    if (!scenes.some((entry) => entry.sceneName === scene))
      throw new LiveStreamObsActionError("SCENE_NOT_FOUND");
    if (canvases.vertical) {
      await this.vertical(client, "version");
      if (await this.verticalStreaming(client))
        throw new LiveStreamObsActionError("OBS_ALREADY_STREAMING");
    }
  }

  async socialPreflight(scene: string, canvases: SocialCanvases) {
    if (!this.observed.configured) throw new LiveStreamObsActionError("OBS_NOT_CONFIGURED");
    await this.withObs((client) => this.checkSocial(client, scene, canvases));
  }

  /**
   * Points the requested canvases at their destinations and starts them. The main canvas keeps the
   * owner's previous stream service (see restoreDestination); Aitum's output 0 cannot be read
   * back, so it is overwritten and parked on a dead local address afterwards (clearVertical).
   * Resolves once every requested canvas is confirmed streaming; otherwise stops what it started.
   */
  async startSocial(plan: SocialPlan, beforeSettings: Authorize, beforeStart: Authorize) {
    const canvases = { horizontal: Boolean(plan.horizontal), vertical: Boolean(plan.vertical) };
    return this.withObs(async (client, assertConnected) => {
      await this.checkSocial(client, plan.scene, canvases);
      await beforeSettings();
      assertConnected();
      if (plan.horizontal) {
        await this.snapshotDestination(client);
        assertConnected();
        await this.setDestination(client, plan.horizontal.server, plan.horizontal.key);
        assertConnected();
        await client.call("SetCurrentProgramScene", { sceneName: plan.scene });
      }
      if (plan.vertical) {
        assertConnected();
        await this.verticalDestination(client, plan.vertical.server, plan.vertical.key);
      }
      await beforeStart();
      assertConnected();
      if (plan.horizontal) await client.call("StartStream");
      if (plan.vertical) await this.vertical(client, "start_streaming");
      let active = await this.activeCanvases(client, canvases);
      for (let probe = 0; probe < 12 && !this.allActive(active, canvases); probe++) {
        await this.pause(250);
        assertConnected();
        active = await this.activeCanvases(client, canvases);
      }
      await this.readBack(client);
      if (!this.allActive(active, canvases)) {
        // One canvas did not come up: stop the other so nothing goes out half-configured.
        if (active.horizontal) await client.call("StopStream").catch(() => {});
        if (active.vertical) await this.vertical(client, "stop_streaming").catch(() => {});
        throw new LiveStreamObsActionError(
          canvases.vertical && !active.vertical ? "VERTICAL_CANVAS_UNAVAILABLE" : "OBS_UNAVAILABLE",
        );
      }
      return active;
    }, 15_000);
  }

  private async verticalDestination(client: OBSWebSocket, server: string, key: string) {
    this.validateDestination(server);
    await this.vertical(client, "update_stream_server", { stream_server: server, index: 0 });
    await this.vertical(client, "update_stream_key", { stream_key: key, index: 0 });
  }

  private allActive(active: SocialCanvases, wanted: SocialCanvases) {
    return (!wanted.horizontal || active.horizontal) && (!wanted.vertical || active.vertical);
  }

  private async activeCanvases(client: OBSWebSocket, wanted: SocialCanvases) {
    const main = wanted.horizontal ? await client.call("GetStreamStatus") : undefined;
    return {
      horizontal: Boolean(main?.outputActive || main?.outputReconnecting),
      vertical: wanted.vertical ? await this.verticalStreaming(client) : false,
    };
  }

  /** Streaming state of the requested canvases; undefined for canvases not asked about. */
  async socialStreamStatus(canvases: SocialCanvases) {
    return this.withObs(async (client) => {
      const active = await this.activeCanvases(client, canvases);
      return {
        ...(canvases.horizontal ? { horizontal: active.horizontal } : {}),
        ...(canvases.vertical ? { vertical: active.vertical } : {}),
      };
    });
  }

  async stopSocial(canvases: SocialCanvases, authorize: Authorize) {
    return this.withObs(async (client, assertConnected) => {
      const active = await this.activeCanvases(client, canvases);
      if (active.horizontal || active.vertical) {
        await authorize();
        assertConnected();
        if (active.horizontal) await client.call("StopStream");
        if (active.vertical) await this.vertical(client, "stop_streaming");
      }
      // OBS and Aitum stop asynchronously: the output stays active until the encoder flushes.
      let after = await this.activeCanvases(client, canvases);
      for (let probe = 0; probe < 40 && (after.horizontal || after.vertical); probe++) {
        await this.pause(250);
        assertConnected();
        after = await this.activeCanvases(client, canvases);
      }
      return !after.horizontal && !after.vertical;
    }, 15_000);
  }

  /** Parks Aitum's output 0 on a dead local address so no platform key stays stored. */
  async clearVertical() {
    return this.withObs(async (client) => {
      if (await this.verticalStreaming(client)) return false;
      await this.verticalDestination(client, AITUM_IDLE.server, AITUM_IDLE.key);
      return true;
    }).catch(() => false);
  }

  private async readBack(client: OBSWebSocket) {
    const [stream, scene] = await Promise.all([
      client.call("GetStreamStatus"),
      client.call("GetCurrentProgramScene"),
    ]);
    this.observed = {
      ...this.observed,
      streaming: stream.outputActive,
      scene: scene.currentProgramSceneName,
    };
    this.nextProbe = Date.now() + 5_000;
  }
}

export class LiveStreamObsActionError extends Error {}
