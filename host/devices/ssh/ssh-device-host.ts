import { elapsedSince, monotonicNow } from "../../../src/shared/lib/time/timestamps";
import type {
  DeviceAction,
  DeviceTouch,
} from "../../../src/shared/model/host-contracts/native-devices";
import {
  DeviceAuthorityRevokedError,
  assertDeviceAuthority,
  type DeviceEffectContext,
} from "../device-authority";
import type { DeviceHost, DeviceHostSurface } from "../device-host";
import {
  BOOTSTRAP_TIMING,
  bootstrapRunner,
  defaultRunnerBundle,
  type RunnerBundle,
  type SshSpawn,
} from "./ssh-bootstrap";
import {
  SSH_PERMANENT_CODES,
  SshDeviceError,
  findSshClient,
  type SshDeviceEndpoint,
} from "./ssh-endpoint";
import type { RunnerMethod } from "./ssh-protocol";
import { SshSession, type SshSessionPorts } from "./ssh-session";

export type SshSourceState = "needsDesktop" | "disconnected" | "connecting" | "connected" | "error";
export interface SshHostInfo {
  state: SshSourceState;
  error?: { code: string; message: string };
  platforms?: { ios: boolean; android: boolean };
}

/** What the router needs from one remote machine: the device host without local leases. */
export type RemoteDeviceOps = Omit<DeviceHostSurface, "control">;

export const SSH_HOST_TIMING = {
  /** Background reconnect delays, one attempt each. */
  backoffMs: [1_000, 2_000, 5_000, 10_000, 30_000],
  /** A session with no call for this long is closed. */
  idleMs: 15 * 60_000,
  /** A call this recent keeps a lost connection worth restoring. */
  recentMs: 60_000,
  /** How often a pending call re-checks its authority. */
  authorityMs: 2_000,
};

/** Per-call deadlines; the remote host also bounds its own commands. */
const CALL_TIMEOUT_MS: Record<RunnerMethod, number> = {
  status: 60_000,
  list: 90_000,
  setup: 1_300_000,
  start: 120_000,
  stop: 90_000,
  preflight: 120_000,
  boot: 280_000,
  capture: 230_000,
  inspect: 120_000,
  action: 220_000,
  prepareExpo: 600_000,
  openExpo: 120_000,
  sendTouch: 30_000,
  prepareTouch: 60_000,
  releaseTouch: 60_000,
  "streams.read": 20_000,
};

export interface SshHostPorts {
  sourceId: string;
  bundle?: () => Promise<RunnerBundle>;
  findClient?: () => string;
  spawn?: SshSpawn;
  env?: NodeJS.ProcessEnv;
  timing?: Partial<typeof SSH_HOST_TIMING>;
  sessionTiming?: SshSessionPorts["timing"];
  bootstrapTiming?: typeof BOOTSTRAP_TIMING;
  /** True while a local lease on one of this source's devices exists. */
  hasHolders?: () => Promise<boolean>;
}

type Result<K extends keyof DeviceHost> = DeviceHost[K] extends (...args: never[]) => infer V
  ? Awaited<V>
  : never;

const toSshError = (cause: unknown): SshDeviceError =>
  cause instanceof SshDeviceError ? cause : new SshDeviceError("DEVICE_SSH_DISCONNECTED");

/**
 * The public surface of `DeviceHost`, served by the same code running on a remote machine over
 * one ssh stdio session. Device ids here are the remote ids; the router adds the source prefix.
 */
export class SshDeviceHost implements RemoteDeviceOps {
  private readonly timing: typeof SSH_HOST_TIMING;
  private endpoint?: SshDeviceEndpoint;
  private session?: SshSession;
  private opening?: Promise<SshSession>;
  /** Bumped by every close; an `open` that started before it is stale and changes nothing. */
  private epoch = 0;
  private state: SshSourceState = "needsDesktop";
  private failure?: SshDeviceError;
  private platforms?: { ios: boolean; android: boolean };
  private active = 0;
  private lastActivity?: number;
  private attempt = 0;
  /** Call-driven reconnects wait out the backoff window after a failed open. */
  private failedOpens = 0;
  private retryAfter = 0;
  private retry?: NodeJS.Timeout;
  private idle?: NodeJS.Timeout;
  private disposed = false;

  readonly streams: RemoteDeviceOps["streams"] = {
    read: (id, cursor, effect, push) =>
      this.call<Awaited<ReturnType<DeviceHost["streams"]["read"]>>>(
        "streams.read",
        [id, cursor ?? null, push !== undefined],
        effect,
        { signal: push?.signal },
      ),
    // Recorders live in the remote runner and end with its idle timers.
    active: () => [],
    stop: async () => {},
    stopAll: async () => {},
  };

  constructor(private readonly ports: SshHostPorts) {
    this.timing = { ...SSH_HOST_TIMING, ...ports.timing };
  }

  /** Connection state for the Device sources list. */
  info(): SshHostInfo {
    return {
      state: this.state,
      ...(this.failure
        ? { error: { code: this.failure.code, message: this.failure.message } }
        : {}),
      ...(this.platforms ? { platforms: this.platforms } : {}),
    };
  }

  /** The endpoint lives in memory only; a changed one ends the old session. */
  async setEndpoint(endpoint: SshDeviceEndpoint | undefined): Promise<void> {
    const changed = JSON.stringify(endpoint) !== JSON.stringify(this.endpoint);
    this.endpoint = endpoint;
    if (!changed) return;
    this.failure = undefined;
    this.attempt = 0;
    this.failedOpens = 0;
    this.retryAfter = 0;
    await this.close();
    this.state = endpoint ? "disconnected" : "needsDesktop";
  }

  /** Explicit (re)connect: clears a permanent failure and opens a session now. */
  async connect(): Promise<void> {
    this.failure = undefined;
    this.attempt = 0;
    this.failedOpens = 0;
    this.retryAfter = 0;
    await this.ensure();
  }

  private async close(): Promise<void> {
    clearTimeout(this.retry);
    clearTimeout(this.idle);
    this.retry = undefined;
    this.opening = undefined;
    this.epoch++;
    const session = this.session;
    this.session = undefined;
    if (session) await session.dispose();
    this.state = this.endpoint ? "disconnected" : "needsDesktop";
  }

  /** Ends the session (remote devices are released) but keeps the saved endpoint. */
  disconnect(): Promise<void> {
    return this.close();
  }

  /** `background` is the scheduled reconnect, which already waited its own delay. */
  private ensure(background = false): Promise<SshSession> {
    if (this.disposed) return Promise.reject(new SshDeviceError("DEVICE_SSH_DISCONNECTED"));
    if (this.session?.isOpen) return Promise.resolve(this.session);
    if (!this.endpoint) return Promise.reject(new SshDeviceError("DEVICE_SSH_NEEDS_DESKTOP"));
    // A refused key or host key stays refused until the owner acts and connects again.
    if (this.failure && SSH_PERMANENT_CODES.has(this.failure.code))
      return Promise.reject(this.failure);
    // A polling caller must not start a full bootstrap per call against a refused port.
    if (!background && !this.opening && this.failure && monotonicNow() < this.retryAfter)
      return Promise.reject(this.failure);
    if (this.opening) return this.opening;
    const opening: Promise<SshSession> = this.open().finally(() => {
      // A close may already have replaced this attempt with a newer one.
      if (this.opening === opening) this.opening = undefined;
    });
    this.opening = opening;
    return opening;
  }

  private async open(): Promise<SshSession> {
    const endpoint = this.endpoint!;
    const epoch = this.epoch;
    this.state = "connecting";
    clearTimeout(this.retry);
    this.retry = undefined;
    try {
      const sshPath = (this.ports.findClient ?? findSshClient)();
      const bundle = await (this.ports.bundle ?? defaultRunnerBundle)();
      const run = { sshPath, endpoint, spawn: this.ports.spawn, env: this.ports.env };
      await bootstrapRunner(run, bundle, this.ports.bootstrapTiming);
      const session = await SshSession.open({
        ...run,
        hex: bundle.hex,
        timing: this.ports.sessionTiming,
      });
      if (this.disposed || this.epoch !== epoch || this.endpoint !== endpoint) {
        await session.dispose();
        throw new SshDeviceError("DEVICE_SSH_DISCONNECTED");
      }
      session.onClose = (error) => this.lost(session, error);
      this.session = session;
      this.state = "connected";
      this.failure = undefined;
      this.attempt = 0;
      this.failedOpens = 0;
      this.retryAfter = 0;
      this.armIdle();
      return session;
    } catch (cause) {
      // A stale attempt (disconnect or a new endpoint ran meanwhile) must not touch the state.
      if (this.epoch !== epoch) throw toSshError(cause);
      this.failure = toSshError(cause);
      const delays = this.timing.backoffMs;
      this.retryAfter =
        monotonicNow() + (delays[Math.min(this.failedOpens, delays.length - 1)] ?? 0);
      this.failedOpens++;
      this.state = this.failure.code === "DEVICE_SSH_NEEDS_DESKTOP" ? "needsDesktop" : "error";
      throw this.failure;
    }
  }

  private lost(session: SshSession, error: SshDeviceError | undefined): void {
    if (this.session !== session) return;
    this.session = undefined;
    clearTimeout(this.idle);
    if (!error || this.disposed) {
      this.state = this.endpoint ? "disconnected" : "needsDesktop";
      return;
    }
    this.failure = error;
    this.state = "disconnected";
    this.scheduleReconnect();
  }

  /** Viewers, leases and recent calls justify restoring a lost connection. */
  private async wanted(): Promise<boolean> {
    if (this.active > 0) return true;
    if (this.lastActivity !== undefined && elapsedSince(this.lastActivity) < this.timing.recentMs)
      return true;
    return (await this.ports.hasHolders?.().catch(() => false)) === true;
  }

  private scheduleReconnect(): void {
    if (this.retry || this.disposed) return;
    const delay = this.timing.backoffMs[this.attempt];
    if (delay === undefined) {
      this.state = "error";
      return;
    }
    this.attempt++;
    this.retry = setTimeout(() => {
      this.retry = undefined;
      void this.wanted()
        .then(async (wanted) => {
          if (!wanted) {
            this.attempt = 0;
            return;
          }
          try {
            await this.ensure(true);
          } catch (error) {
            // Authentication and host-key failures never retry automatically.
            if (!SSH_PERMANENT_CODES.has(toSshError(error).code)) this.scheduleReconnect();
          }
        })
        .catch(() => {});
    }, delay);
    this.retry.unref?.();
  }

  private armIdle(): void {
    clearTimeout(this.idle);
    this.idle = setTimeout(() => {
      if (this.active === 0) void this.close().catch(() => {});
      else this.armIdle();
    }, this.timing.idleMs);
    this.idle.unref?.();
  }

  /**
   * One remote call. Authority is asserted before sending and after the reply; while the call
   * runs a lost authority sends `cancel`, which flips the runner's per-call `authorized()`.
   * In-flight calls are never repeated after a disconnect.
   */
  private async call<T>(
    method: RunnerMethod,
    args: unknown[],
    effect: DeviceEffectContext | undefined,
    options: { signal?: AbortSignal; onAdmitted?: () => void } = {},
  ): Promise<T> {
    await assertDeviceAuthority(effect);
    this.active++;
    this.lastActivity = monotonicNow();
    const revoked = new AbortController();
    let checking = false;
    const watcher = effect
      ? setInterval(() => {
          if (checking) return;
          checking = true;
          void Promise.resolve()
            .then(() => effect.authorized())
            .then(
              (ok) => ok || revoked.abort(new DeviceAuthorityRevokedError()),
              () => revoked.abort(new DeviceAuthorityRevokedError()),
            )
            .finally(() => {
              checking = false;
            });
        }, this.timing.authorityMs)
      : undefined;
    watcher?.unref?.();
    try {
      const session = await this.ensure();
      await assertDeviceAuthority(effect);
      const work = session.call<T>(method, args, {
        timeoutMs: CALL_TIMEOUT_MS[method],
        signal: options.signal ? AbortSignal.any([revoked.signal, options.signal]) : revoked.signal,
        onAdmitted: options.onAdmitted,
      });
      const value = await (effect?.track ? effect.track(work) : work);
      await assertDeviceAuthority(effect);
      return value;
    } finally {
      clearInterval(watcher);
      this.active--;
      this.lastActivity = monotonicNow();
      if (this.session) this.armIdle();
    }
  }

  async status(effect?: DeviceEffectContext) {
    const status = await this.call<Result<"status">>("status", [], effect);
    const available = (platform: "ios" | "android") =>
      status.platforms.some((entry) => entry.platform === platform && entry.available);
    this.platforms = { ios: available("ios"), android: available("android") };
    return status;
  }
  list(effect?: DeviceEffectContext) {
    return this.call<Result<"list">>("list", [], effect);
  }
  setup(agentAccess: boolean, effect?: DeviceEffectContext) {
    return this.call<Result<"setup">>("setup", [agentAccess], effect);
  }
  start(effect?: DeviceEffectContext) {
    return this.call<Result<"start">>("start", [], effect);
  }
  stop(effect?: DeviceEffectContext) {
    return this.call<Result<"stop">>("stop", [], effect);
  }
  preflight(deviceId?: string, effect?: DeviceEffectContext) {
    return this.call<Result<"preflight">>(
      "preflight",
      deviceId === undefined ? [] : [deviceId],
      effect,
    );
  }
  boot(id: string, effect?: DeviceEffectContext) {
    return this.call<Result<"boot">>("boot", [id], effect);
  }
  capture(id: string, effect?: DeviceEffectContext, options: { maxEdge?: number } = {}) {
    return this.call<Result<"capture">>("capture", [id, { maxEdge: options.maxEdge }], effect);
  }
  inspect(id: string, scope: string, effect?: DeviceEffectContext) {
    return this.call<Result<"inspect">>("inspect", [id, scope], effect);
  }
  action(id: string, action: DeviceAction, effect?: DeviceEffectContext, scope?: string) {
    return this.call<Result<"action">>("action", [id, action, scope ?? null], effect);
  }
  prepareExpo(id: string, sdkVersion: string, install: boolean, effect?: DeviceEffectContext) {
    return this.call<Result<"prepareExpo">>("prepareExpo", [id, sdkVersion, install], effect);
  }
  openExpo(id: string, value: string, effect?: DeviceEffectContext) {
    return this.call<Result<"openExpo">>("openExpo", [id, value], effect);
  }
  sendTouch(
    id: string,
    leaseId: string,
    touch: DeviceTouch,
    effect: DeviceEffectContext,
    admitted?: () => void,
  ) {
    return this.call<Result<"sendTouch">>("sendTouch", [id, leaseId, touch], effect, {
      onAdmitted: admitted,
    });
  }
  prepareTouch(id: string, leaseId: string, effect: DeviceEffectContext) {
    return this.call<Result<"prepareTouch">>("prepareTouch", [id, leaseId], effect);
  }
  releaseTouch(id: string, leaseId: string) {
    return this.call<Result<"releaseTouch">>("releaseTouch", [id, leaseId], undefined);
  }

  /** Host shutdown or source removal: dispose frame, grace, then the ssh process. */
  async dispose(): Promise<void> {
    this.disposed = true;
    await this.close();
  }
}
