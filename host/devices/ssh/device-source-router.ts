import type { DeviceEffectContext } from "../device-authority";
import type { DeviceHost, DeviceHostSurface, DeviceMediaAccess } from "../device-host";
import type { RemoteDeviceOps } from "./ssh-device-host";
import { compositeDeviceId, isSshSourceId, parseCompositeDeviceId } from "./ssh-endpoint";
import type { SshDeviceSources, SshMachineEntry } from "./ssh-source-rpc";

/** Calls that need no device: they act on the selected source's whole device host. */
export type DeviceSourceCalls = Pick<
  DeviceHostSurface,
  "status" | "list" | "setup" | "start" | "stop" | "preflight"
>;

/**
 * What the Host binds as its device host: the local `DeviceHost` surface, plus SSH sources when
 * the router is in place. A bare `DeviceHost` (tests, older wiring) is a valid binding.
 */
export type DeviceHostBinding = DeviceHostSurface & {
  readonly sources?: SshDeviceSources;
  source?(sourceId?: string): Promise<DeviceSourceCalls>;
  /** Live sessions of this Host's own devices; absent in bindings without a local device host. */
  readonly media?: DeviceMediaAccess;
};

/** The whole-host calls of one source; no id selects this Host. */
export async function sourceCalls(
  host: DeviceHostBinding,
  sourceId?: string,
): Promise<DeviceSourceCalls> {
  if (sourceId === undefined) return host;
  if (!host.source) throw new Error("DEVICE_SOURCE_UNKNOWN: This Host has no device sources.");
  return host.source(sourceId);
}

const mismatch = () =>
  new Error("DEVICE_SOURCE_MISMATCH: This device belongs to a different device source.");

function prefixSummary<T extends { id: string }>(sourceId: string, summary: T): T {
  return { ...summary, id: compositeDeviceId(sourceId, summary.id) };
}
function prefixList<T extends { devices: { id: string }[] }>(sourceId: string, listed: T): T {
  return { ...listed, devices: listed.devices.map((device) => prefixSummary(sourceId, device)) };
}
function prefixPreflight<T extends { devices: { id: string }[]; device?: { id: string } }>(
  sourceId: string,
  checked: T,
): T {
  const listed = prefixList(sourceId, checked);
  return checked.device ? { ...listed, device: prefixSummary(sourceId, checked.device) } : listed;
}

/**
 * Refuses a composite (SSH source) device id where only this Host can act. Device recording
 * has no SSH backend: it fails here instead of reaching a local device with a remote id.
 */
export function refuseRemoteRecording(deviceId: string): void {
  if (parseCompositeDeviceId(deviceId))
    throw new Error(
      "DEVICE_RECORDING_SOURCE_UNSUPPORTED: Device recording runs on this Host only; devices on an SSH device source cannot be recorded.",
    );
}

/**
 * Resolves the device id an agent supplied for a selected machine: a plain id belongs to the
 * machine, a composite id must belong to the same machine.
 */
export function machineDeviceId(machineId: string, deviceId: unknown): string | undefined {
  if (deviceId === undefined) return undefined;
  if (typeof deviceId !== "string" || !isSshSourceId(machineId)) throw mismatch();
  const parsed = parseCompositeDeviceId(deviceId);
  if (!parsed) return compositeDeviceId(machineId, deviceId);
  if (parsed.sourceId !== machineId) throw mismatch();
  return deviceId;
}

/** Adds the SSH sources to the desktop's `machines.list` result. */
export function withSshMachines(listed: unknown, machines: SshMachineEntry[]): unknown {
  if (machines.length === 0 || !listed || typeof listed !== "object" || Array.isArray(listed))
    return listed;
  const value = listed as Record<string, unknown>;
  return Array.isArray(value.machines)
    ? { ...value, machines: [...value.machines, ...machines] }
    : listed;
}

/**
 * Agent arguments for a `devices.*` call that names an SSH machine: the machine becomes the
 * device id's source and `machineId` is dropped, so the Host serves the call itself instead of
 * relaying it to the desktop. Recording has no SSH backend.
 */
export function sshMachineArguments(
  action: string,
  args: Record<string, unknown>,
  machineId: string,
): Record<string, unknown> {
  if (action.startsWith("devices.recording."))
    throw new Error(
      "DEVICE_RECORDING_SOURCE_UNSUPPORTED: Device recording runs on this Host only; devices on an SSH device source cannot be recorded.",
    );
  const { machineId: _machineId, ...rest } = args;
  const deviceId = machineDeviceId(machineId, rest.deviceId);
  return deviceId === undefined ? rest : { ...rest, deviceId };
}

/**
 * The device host the rest of the Host binds. Device ids of an SSH source are composite
 * (`ssh:<16 hex>:<remote id>`); the router strips the prefix and forwards, and prefixes ids
 * in replies. Plain ids go to the local `DeviceHost`. Leases stay local, keyed by the
 * composite id, so two sources with equal remote serials never share a lease.
 */
export class DeviceSourceRouter implements DeviceHostBinding {
  readonly control: DeviceHost["control"];
  readonly streams: DeviceHostSurface["streams"];
  readonly media: DeviceMediaAccess;

  constructor(
    private readonly local: DeviceHost,
    readonly sources: SshDeviceSources,
  ) {
    this.control = local.control;
    this.media = {
      ...local.media,
      // One ssh session carries calls, not pictures: viewers of a source poll `devices.stream`.
      watch: async (id, viewer) => {
        if (parseCompositeDeviceId(id))
          throw new Error(
            "DEVICE_STREAM_UNSUPPORTED: A device on an SSH device source has no live session.",
          );
        return local.media.watch(id, viewer);
      },
    };
    this.streams = {
      read: (id, cursor, effect, push) =>
        this.route(id, (host, remoteId) => host.streams.read(remoteId, cursor, effect, push)),
      active: () => local.streams.active(),
      // Remote recorders end with the runner's own idle timers.
      stop: (id) => (parseCompositeDeviceId(id) ? Promise.resolve() : local.streams.stop(id)),
      stopAll: () => local.streams.stopAll(),
    };
  }

  /** Runs `run` against the host that owns `deviceId`, with the id that host knows. */
  private async route<T>(
    deviceId: string,
    run: (host: RemoteDeviceOps, id: string) => Promise<T>,
    prefix?: (sourceId: string, value: T) => T,
  ): Promise<T> {
    const parsed = parseCompositeDeviceId(deviceId);
    if (!parsed) return run(this.local, deviceId);
    const remote = await this.sources.host(parsed.sourceId);
    const value = await run(remote, parsed.remoteId);
    return prefix ? prefix(parsed.sourceId, value) : value;
  }

  /** The whole-host calls of one source; no id selects this Host. */
  async source(sourceId?: string): Promise<DeviceSourceCalls> {
    if (sourceId === undefined) return this.local;
    const remote = await this.sources.host(sourceId);
    return {
      status: (effect) => remote.status(effect),
      list: async (effect) => prefixList(sourceId, await remote.list(effect)),
      setup: (agentAccess, effect) => remote.setup(agentAccess, effect),
      start: (effect) => remote.start(effect),
      stop: (effect) => remote.stop(effect),
      preflight: async (deviceId, effect) => {
        const parsed = deviceId === undefined ? undefined : parseCompositeDeviceId(deviceId);
        if (parsed && parsed.sourceId !== sourceId) throw mismatch();
        return prefixPreflight(
          sourceId,
          await remote.preflight(parsed ? parsed.remoteId : deviceId, effect),
        );
      },
    };
  }

  status(effect?: DeviceEffectContext) {
    return this.local.status(effect);
  }
  list(effect?: DeviceEffectContext) {
    return this.local.list(effect);
  }
  setup(agentAccess: boolean, effect?: DeviceEffectContext) {
    return this.local.setup(agentAccess, effect);
  }
  start(effect?: DeviceEffectContext) {
    return this.local.start(effect);
  }
  stop(effect?: DeviceEffectContext) {
    return this.local.stop(effect);
  }
  async preflight(deviceId?: string, effect?: DeviceEffectContext) {
    if (deviceId === undefined) return this.local.preflight(undefined, effect);
    return this.route(deviceId, (host, id) => host.preflight(id, effect), prefixPreflight);
  }
  boot(id: string, effect?: DeviceEffectContext) {
    return this.route(id, (host, remoteId) => host.boot(remoteId, effect), prefixSummary);
  }
  capture(id: string, effect?: DeviceEffectContext, options: { maxEdge?: number } = {}) {
    return this.route(id, (host, remoteId) => host.capture(remoteId, effect, options));
  }
  inspect(id: string, scope: string, effect?: DeviceEffectContext) {
    return this.route(
      id,
      (host, remoteId) => host.inspect(remoteId, scope, effect),
      (sourceId, value) => ({ ...value, deviceId: compositeDeviceId(sourceId, value.deviceId) }),
    );
  }
  action(
    id: string,
    action: Parameters<DeviceHost["action"]>[1],
    effect?: DeviceEffectContext,
    scope?: string,
  ) {
    return this.route(id, (host, remoteId) => host.action(remoteId, action, effect, scope));
  }
  prepareExpo(id: string, sdkVersion: string, install: boolean, effect?: DeviceEffectContext) {
    return this.route(id, (host, remoteId) =>
      host.prepareExpo(remoteId, sdkVersion, install, effect),
    );
  }
  openExpo(id: string, value: string, effect?: DeviceEffectContext) {
    return this.route(id, (host, remoteId) => host.openExpo(remoteId, value, effect));
  }
  sendTouch(
    id: string,
    leaseId: string,
    touch: Parameters<DeviceHost["sendTouch"]>[2],
    effect: DeviceEffectContext,
    admitted?: () => void,
  ) {
    return this.route(id, (host, remoteId) =>
      host.sendTouch(remoteId, leaseId, touch, effect, admitted),
    );
  }
  prepareTouch(id: string, leaseId: string, effect: DeviceEffectContext) {
    return this.route(id, (host, remoteId) => host.prepareTouch(remoteId, leaseId, effect));
  }
  releaseTouch(id: string, leaseId: string) {
    return this.route(id, (host, remoteId) => host.releaseTouch(remoteId, leaseId));
  }

  /** Host shutdown: remote sessions first (dispose frames), then local devices. */
  async dispose(): Promise<void> {
    const [, local] = await Promise.allSettled([this.sources.dispose(), this.local.dispose()]);
    if (local.status === "rejected") throw local.reason;
  }
}
