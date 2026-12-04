import { subscribeAppForeground } from "../../../shared/lib/foregroundPolling";
import { invoke } from "@tauri-apps/api/core";
import type { RemoteMachine } from "../../connections";
import { loadRemoteCapabilities, remoteRequest } from "../../connections/public/connections";
import { retryOnLocalHostAvailable } from "../../connections/public/localHostRetry";
import { classifyRemoteError } from "../../connections/public/remoteFailure";
import {
  EMPTY_MACHINE_PROVIDER_DEFAULTS,
  HOST_PROVIDER_DEFAULTS,
  MachineProviderDefaultsSchema,
  PROVIDER_DEFAULTS_CONFLICT_CODE,
  ProviderDefaultsGetResultSchema,
  type MachineProviderDefaults,
  type ProviderDefaultsState,
} from "../../../shared/model/host-contracts/provider-defaults";
import {
  loadAllAccountSessionDefaults,
  replaceAllAccountSessionDefaults,
  SESSION_DEFAULTS_CHANGE,
} from "./accountSessionDefaults";
import { loadDefaultModels, replaceDefaultModels } from "./models";
import {
  machineProjectGroupChains,
  machineProjectProviderEntries,
  PROJECT_PROVIDERS_CHANGE_EVENT,
  replaceMachineProjectProviderEntries,
} from "./projectProviders";
import { loadGlobalSessionDefaults, replaceGlobalSessionDefaults } from "./providerSessionDefaults";

/**
 * Keeps this machine's provider defaults on its own Host (see
 * `host-contracts/provider-defaults.ts`). The desktop's stores stay the working copy its own
 * conversations read; the Host copy is what other devices read and may change. Each pass
 * merges three ways against the copy both last agreed on: an entry this desktop changed keeps
 * its value, any other entry takes the Host's, so a phone's edit and a local edit made at the
 * same time both survive unless they touch the same entry, where this desktop wins.
 */

const SECTIONS = ["defaultModels", "global", "accounts", "projects", "groupChains"] as const;
const BASE_KEY = "bycoda.machineProviderDefaults.base.v1";
// shortcut: polls because the Host has no change event for these defaults; local edits push at
// once. Upgrade to a Host change event when one exists.
const SYNC_INTERVAL_MS = 60_000;
const PUSH_DELAY_MS = 400;

function canonical(value: unknown): string {
  if (!value || typeof value !== "object") return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  return `{${Object.keys(value)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`)
    .join(",")}}`;
}

export function sameMachineDefaults(a: MachineProviderDefaults, b: MachineProviderDefaults) {
  return canonical(a) === canonical(b);
}

/** Three-way merge by entry: what `local` changed since `base` wins, everything else follows `remote`. */
export function mergeMachineDefaults(
  base: MachineProviderDefaults,
  local: MachineProviderDefaults,
  remote: MachineProviderDefaults,
): MachineProviderDefaults {
  const merged = structuredClone(EMPTY_MACHINE_PROVIDER_DEFAULTS) as Record<
    (typeof SECTIONS)[number],
    Record<string, unknown>
  >;
  for (const section of SECTIONS) {
    const was = base[section] as Record<string, unknown>;
    const mine = local[section] as Record<string, unknown>;
    const theirs = remote[section] as Record<string, unknown>;
    for (const key of new Set([
      ...Object.keys(was),
      ...Object.keys(mine),
      ...Object.keys(theirs),
    ])) {
      const value = canonical(mine[key]) !== canonical(was[key]) ? mine[key] : theirs[key];
      if (value !== undefined) merged[section][key] = value;
    }
  }
  return merged as MachineProviderDefaults;
}

/** This desktop's stores as the machine's document; entries the contract refuses are left out. */
export function localMachineDefaults(): MachineProviderDefaults {
  const document = {
    defaultModels: loadDefaultModels(),
    global: loadGlobalSessionDefaults(),
    accounts: loadAllAccountSessionDefaults(),
    projects: machineProjectProviderEntries(),
    groupChains: machineProjectGroupChains(),
  };
  const parsed = MachineProviderDefaultsSchema.safeParse(document);
  if (parsed.success) return parsed.data;
  // One malformed entry must not keep the rest off the Host: keep each section that parses.
  const kept = structuredClone(EMPTY_MACHINE_PROVIDER_DEFAULTS);
  for (const section of SECTIONS) {
    const single = MachineProviderDefaultsSchema.safeParse({
      ...kept,
      [section]: document[section],
    });
    if (single.success) (kept as Record<string, unknown>)[section] = single.data[section];
  }
  return kept;
}

export function applyMachineDefaults(document: MachineProviderDefaults): void {
  replaceDefaultModels(document.defaultModels);
  replaceAllAccountSessionDefaults(document.accounts);
  // Harness ids from another device pass through as stored text; unknown ones match nothing.
  replaceMachineProjectProviderEntries(
    document.projects as Parameters<typeof replaceMachineProjectProviderEntries>[0],
  );
  // Last: its change event refreshes every defaults listener once the others are written.
  replaceGlobalSessionDefaults(document.global);
}

type Base = { machineId: string; version: number; document: MachineProviderDefaults };

function loadBase(machineId: string): Base | undefined {
  try {
    const value = JSON.parse(localStorage.getItem(BASE_KEY) ?? "null") as Base | null;
    if (!value || value.machineId !== machineId || typeof value.version !== "number") return;
    const document = MachineProviderDefaultsSchema.safeParse(value.document);
    return document.success ? { ...value, document: document.data } : undefined;
  } catch {
    return undefined;
  }
}

function saveBase(base: Base): void {
  try {
    localStorage.setItem(BASE_KEY, JSON.stringify(base));
  } catch {
    // Without a saved base the next pass merges against the Host copy, losing nothing local.
  }
}

/** The client id saved with a change, so the Host copy says which device wrote it. */
const SAVED_BY = `desktop:${typeof crypto !== "undefined" ? crypto.randomUUID() : "unknown"}`;

function isConflict(error: unknown): boolean {
  const code = (error as { code?: unknown } | null | undefined)?.code;
  return (
    code === PROVIDER_DEFAULTS_CONFLICT_CODE ||
    classifyRemoteError(error).message.startsWith(PROVIDER_DEFAULTS_CONFLICT_CODE)
  );
}

/**
 * One pass against this desktop's Host: read its copy, merge, write the result where it
 * differs. Exported for tests through the transport seam.
 */
export async function syncMachineDefaultsOnce(transport: {
  machineId: string;
  get: () => Promise<ProviderDefaultsState>;
  save: (
    expectedVersion: number,
    document: MachineProviderDefaults,
  ) => Promise<ProviderDefaultsState>;
}): Promise<void> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const remote = await transport.get();
    const local = localMachineDefaults();
    // Without an agreed copy (first pass, or a cleared desktop) keep entries from both sides;
    // this desktop's value wins where both have one.
    const base = loadBase(transport.machineId)?.document ?? EMPTY_MACHINE_PROVIDER_DEFAULTS;
    const merged = mergeMachineDefaults(base, local, remote.document);
    if (!sameMachineDefaults(merged, local)) applyMachineDefaults(merged);
    if (sameMachineDefaults(merged, remote.document) && remote.version > 0) {
      saveBase({ machineId: transport.machineId, version: remote.version, document: merged });
      return;
    }
    try {
      const saved = await transport.save(remote.version, merged);
      saveBase({
        machineId: transport.machineId,
        version: saved.version,
        document: saved.document,
      });
      return;
    } catch (error) {
      // Another device saved between the read and this write: read again and merge again.
      if (!isConflict(error)) throw error;
    }
  }
}

export function startMachineProviderDefaultsSync(): () => void {
  let stopped = false;
  let running: Promise<void> | undefined;
  let again = false;
  let timer: number | undefined;
  let pushTimer: number | undefined;
  const retry = retryOnLocalHostAvailable(() => run());
  const run = () => {
    if (stopped) return;
    if (running) {
      again = true;
      return;
    }
    window.clearTimeout(timer);
    running = (async () => {
      const machine = await invoke<RemoteMachine | null>("local_host_connect");
      if (!machine) {
        retry.later();
        return;
      }
      const capabilities = await loadRemoteCapabilities(machine.environmentId);
      // An older Host keeps defaults on this desktop only, as before.
      if (!capabilities?.includes(HOST_PROVIDER_DEFAULTS)) return;
      await syncMachineDefaultsOnce({
        machineId: machine.id,
        get: async () =>
          ProviderDefaultsGetResultSchema.parse(
            await remoteRequest(machine.id, "providerDefaults.get", {}),
          ).state,
        save: async (expectedVersion, document) =>
          ProviderDefaultsGetResultSchema.parse(
            await remoteRequest(
              machine.id,
              "providerDefaults.save",
              { expectedVersion, document, savedBy: SAVED_BY },
              false,
              true,
            ),
          ).state,
      });
      retry.reset();
    })()
      .catch((error) => {
        console.warn("Syncing provider defaults with this computer's Host failed", error);
        retry.later();
      })
      .finally(() => {
        running = undefined;
        if (stopped) return;
        timer = window.setTimeout(run, SYNC_INTERVAL_MS);
        if (again) {
          again = false;
          run();
        }
      });
  };
  const schedulePush = () => {
    window.clearTimeout(pushTimer);
    pushTimer = window.setTimeout(run, PUSH_DELAY_MS);
  };
  window.addEventListener(SESSION_DEFAULTS_CHANGE, schedulePush);
  window.addEventListener(PROJECT_PROVIDERS_CHANGE_EVENT, schedulePush);
  const stopAppForeground = subscribeAppForeground(run);
  run();
  return () => {
    stopped = true;
    window.clearTimeout(timer);
    window.clearTimeout(pushTimer);
    window.removeEventListener(SESSION_DEFAULTS_CHANGE, schedulePush);
    window.removeEventListener(PROJECT_PROVIDERS_CHANGE_EVENT, schedulePush);
    stopAppForeground();
    retry.stop();
  };
}
