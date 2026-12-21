import { invoke, isTauri } from "@tauri-apps/api/core";
import {
  cachedRemoteCapabilities,
  loadRemoteCapabilities,
  remoteRequest,
} from "../../connections/public/connections";
import { isLocalSyncMachine } from "../../connections/public/localSync";
import type { RemoteMachine } from "../../connections/public/protocol";
import type { ProviderRateLimits, QuotaSource } from "./rateLimits";

const method = "usage.quota.read";

/** An old or unconfigured Host keeps the desktop's existing native adapter. */
export function readHostAccountQuota(
  provider: QuotaSource,
  accountId: string,
  intent: "read" | "refresh" | "approved",
  maxAgeMs?: number,
  onPreview?: (limits: ProviderRateLimits) => void,
): Promise<ProviderRateLimits | undefined> | undefined {
  if (isTauri()) return readLocalHostQuota(provider, accountId, intent, maxAgeMs, onPreview);
}

let remoteMachinesInFlight: Promise<RemoteMachine[]> | undefined;

function readRemoteMachines(): Promise<RemoteMachine[]> {
  if (!remoteMachinesInFlight) {
    const pending = invoke<RemoteMachine[]>("remote_machines");
    remoteMachinesInFlight = pending;
    const clear = () => {
      if (remoteMachinesInFlight === pending) remoteMachinesInFlight = undefined;
    };
    pending.then(clear, clear);
  }
  return remoteMachinesInFlight;
}

/** This computer's Host when it offers `capability`; undefined outside the desktop app. */
export async function localHostWith(capability: string): Promise<RemoteMachine | undefined> {
  if (!isTauri()) return undefined;
  const machine = (await readRemoteMachines()).find(isLocalSyncMachine);
  if (!machine) return undefined;
  const cached = cachedRemoteCapabilities(machine.environmentId);
  const capabilities = cached?.includes(capability)
    ? cached
    : await loadRemoteCapabilities(machine.environmentId);
  return capabilities?.includes(capability) ? machine : undefined;
}

async function readLocalHostQuota(
  provider: QuotaSource,
  accountId: string,
  intent: "read" | "refresh" | "approved",
  maxAgeMs?: number,
  onPreview?: (limits: ProviderRateLimits) => void,
): Promise<ProviderRateLimits | undefined> {
  const machine = await localHostWith(method);
  if (!machine) return undefined;
  // Once the Host claims quota ownership, a failed read must not launch a second
  // provider request through the desktop adapter.
  const read = (preview: boolean) =>
    remoteRequest<ProviderRateLimits>(
      machine.id,
      method,
      { provider, accountId, intent, maxAgeMs, ...(preview ? { preview: true } : {}) },
      false,
      false,
      machine.environmentId,
    );
  if (!onPreview || intent !== "read") return read(false);
  const result = await read(true);
  if (result.status !== "fetching") return result;
  onPreview(result);
  return read(false);
}
