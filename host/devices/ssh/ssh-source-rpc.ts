import { DEVICE_SOURCES_SSH_CAPABILITY } from "../../../src/shared/model/host-contracts/native-devices";
import type { HostStore } from "../../store";
import { SshDeviceHost, type SshHostPorts } from "./ssh-device-host";
import { SshDeviceError, isSshSourceId, parseSshEndpoint } from "./ssh-endpoint";
import {
  readSshSources,
  removeSshSource,
  saveSshSource,
  type SshSourceRecord,
} from "./ssh-source-store";

/** Advertised by Hosts that accept `devices.sources.*`, `sourceId` and composite device ids. */
export const SSH_SOURCES_CAPABILITY = DEVICE_SOURCES_SSH_CAPABILITY;
export const SSH_SOURCE_METHODS = [
  "devices.sources.list",
  "devices.sources.save",
  "devices.sources.remove",
  "devices.sources.connect",
] as const;
export type SshSourceMethod = (typeof SSH_SOURCE_METHODS)[number];
export const isSshSourceMethod = (method: string): method is SshSourceMethod =>
  (SSH_SOURCE_METHODS as readonly string[]).includes(method);

export interface SshDeviceSource {
  id: string;
  serverId: string;
  name: string;
  state: "needsDesktop" | "disconnected" | "connecting" | "connected" | "error";
  error?: { code: string; message: string };
  platforms?: { ios: boolean; android: boolean };
}
/** Agent machine entry for a source (`machines.list`). */
export interface SshMachineEntry {
  id: string;
  name: string;
  kind: "sshDevices";
}

type SettingsStore = Pick<HostStore, "ready" | "db">;
export interface SshSourcesOptions extends Omit<SshHostPorts, "sourceId" | "hasHolders"> {
  /** True while a local lease on a device of this source exists. */
  hasHolders?: (sourceId: string) => Promise<boolean>;
}

/** Saved SSH device sources and their live connections. Endpoints stay in memory. */
export class SshDeviceSources {
  private readonly hosts = new Map<string, SshDeviceHost>();
  private records?: Promise<SshSourceRecord[]>;
  private closed = false;
  constructor(
    private readonly store: SettingsStore,
    private readonly options: SshSourcesOptions = {},
  ) {}

  /** Only this process writes the setting, so the saved list is read once and kept current. */
  private saved(): Promise<SshSourceRecord[]> {
    this.records ??= readSshSources(this.store).catch((cause: unknown) => {
      this.records = undefined;
      throw cause;
    });
    return this.records;
  }

  private hostFor(id: string): SshDeviceHost {
    let host = this.hosts.get(id);
    if (!host) {
      const { hasHolders, ...ports } = this.options;
      host = new SshDeviceHost({
        ...ports,
        sourceId: id,
        hasHolders: hasHolders ? () => hasHolders(id) : undefined,
      });
      this.hosts.set(id, host);
    }
    return host;
  }

  /** The connection of a saved source; unknown ids are refused. */
  async host(sourceId: string): Promise<SshDeviceHost> {
    if (
      this.closed ||
      !isSshSourceId(sourceId) ||
      !(await this.saved()).some((r) => r.id === sourceId)
    )
      throw new SshDeviceError("DEVICE_SOURCE_UNKNOWN");
    return this.hostFor(sourceId);
  }

  private describe(record: SshSourceRecord): SshDeviceSource {
    return { ...record, ...this.hostFor(record.id).info() };
  }

  async list(): Promise<SshDeviceSource[]> {
    return (await this.saved()).map((record) => this.describe(record));
  }

  async machines(): Promise<SshMachineEntry[]> {
    return (await this.saved()).map((record) => ({
      id: record.id,
      name: record.name,
      kind: "sshDevices" as const,
    }));
  }

  async save(serverId: unknown, name: unknown): Promise<SshDeviceSource> {
    const record = await saveSshSource(this.store, serverId, name);
    this.records = undefined;
    return this.describe(record);
  }

  async remove(id: unknown): Promise<boolean> {
    const removed = await removeSshSource(this.store, id);
    this.records = undefined;
    if (removed) {
      const host = this.hosts.get(id as string);
      this.hosts.delete(id as string);
      await host?.dispose();
    }
    return removed;
  }

  /**
   * Takes the desktop's effective endpoint, holds it in memory and opens the session now.
   * A failed connection is reported in the source state, not thrown: the caller shows it.
   */
  async connect(id: unknown, endpoint: unknown): Promise<SshDeviceSource> {
    if (!isSshSourceId(id)) throw new SshDeviceError("DEVICE_SOURCE_UNKNOWN");
    const parsed = parseSshEndpoint(endpoint);
    const host = await this.host(id);
    await host.setEndpoint(parsed);
    try {
      await host.connect();
      // Platform availability for the source row; a missing SDK is a status, not a failure.
      await host.status().catch(() => undefined);
    } catch {
      // The failure is on `info()`.
    }
    const record = (await this.saved()).find((entry) => entry.id === id);
    // `remove` can run while the connection was opening.
    if (!record) throw new SshDeviceError("DEVICE_SOURCE_UNKNOWN");
    return this.describe(record);
  }

  async dispose(): Promise<void> {
    this.closed = true;
    await Promise.allSettled([...this.hosts.values()].map((host) => host.dispose()));
    this.hosts.clear();
  }
}

const DESKTOP_REQUIRED =
  "DEVICE_SSH_DESKTOP_REQUIRED: Device sources are managed from this computer's desktop app.";

function onlyKeys(params: Record<string, unknown>, keys: string[]) {
  if (Object.keys(params).some((key) => !keys.includes(key)))
    throw new Error("Unexpected device source parameters");
}

/**
 * Owner RPC for `devices.sources.*`. Reading the list is open to any owner credential; changing
 * a source or supplying an endpoint is limited to this computer's own desktop (never a phone,
 * tunnel or LAN caller), and agent, Room and voice catalogs do not list these methods at all.
 */
export async function handleSshSourceRpc(
  sources: SshDeviceSources,
  request: { method: SshSourceMethod; params: Record<string, unknown>; thisComputer: boolean },
): Promise<unknown> {
  const { method, params } = request;
  if (method === "devices.sources.list") {
    onlyKeys(params, []);
    return { sources: await sources.list() };
  }
  if (!request.thisComputer) throw new Error(DESKTOP_REQUIRED);
  if (method === "devices.sources.save") {
    onlyKeys(params, ["serverId", "name"]);
    return { source: await sources.save(params.serverId, params.name) };
  }
  if (method === "devices.sources.remove") {
    onlyKeys(params, ["id"]);
    await sources.remove(params.id);
    return { removed: true };
  }
  onlyKeys(params, ["id", "endpoint"]);
  return { source: await sources.connect(params.id, params.endpoint) };
}
