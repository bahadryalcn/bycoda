import {
  HOST_PROVIDER_DEFAULTS,
  MachineProviderDefaultsSchema,
  PROVIDER_DEFAULTS_CONFLICT_CODE,
  ProjectProviderSettingsSchema,
  ProviderDefaultsGetResultSchema,
  type ProviderDefaultsState,
} from "../../../shared/model/host-contracts/provider-defaults";
import { machinePathKey } from "../../../shared/model/machineProviderDefaults";
import {
  loadOwnProjectProviderSettings,
  replaceProjectProviderEntry,
} from "../../sessions/public/projectProviders";
import { loadRemoteCapabilities, remoteMachineFor, remoteRequest } from "./connections";
import { forgetMachineProviderDefaults } from "./machineDraftDefaults";
import { classifyRemoteError } from "./remoteFailure";
import { parseRemotePath } from "./remoteProjects";

/**
 * A project on another machine keeps its provider defaults on that machine's Host, so the
 * machine itself, this desktop and the phone all start it the same way. Settings still edits
 * this desktop's `remote://` entry (its working copy); saving publishes it to the machine and
 * opening Settings reads the machine's current values back. Hosts without the capability keep
 * the entry on this desktop only, as before.
 */

type Machine = { id: string; environmentId: string };

async function capableMachine(environmentId: string): Promise<Machine | undefined> {
  const machine = await remoteMachineFor(environmentId);
  if (!machine) return undefined;
  const capabilities = await loadRemoteCapabilities(environmentId);
  return capabilities?.includes(HOST_PROVIDER_DEFAULTS) ? machine : undefined;
}

async function readState(machine: Machine): Promise<ProviderDefaultsState> {
  return ProviderDefaultsGetResultSchema.parse(
    await remoteRequest(machine.id, "providerDefaults.get", {}, false, true, machine.environmentId),
  ).state;
}

const isConflict = (error: unknown) =>
  (error as { code?: unknown } | null | undefined)?.code === PROVIDER_DEFAULTS_CONFLICT_CODE ||
  classifyRemoteError(error).message.startsWith(PROVIDER_DEFAULTS_CONFLICT_CODE);

/** Publishes this desktop's saved settings for a `remote://` project to its machine. */
export async function publishRemoteProjectDefaults(projectKey: string): Promise<void> {
  const remote = parseRemotePath(projectKey);
  if (!remote) return;
  const machine = await capableMachine(remote.environmentId);
  if (!machine) return;
  const entry = ProjectProviderSettingsSchema.parse(loadOwnProjectProviderSettings(projectKey));
  const folder = machinePathKey(remote.hostPath);
  for (let attempt = 0; ; attempt += 1) {
    const state = await readState(machine);
    const projects = { ...state.document.projects };
    if (Object.keys(entry).length) projects[folder] = entry;
    else delete projects[folder];
    try {
      await remoteRequest(
        machine.id,
        "providerDefaults.save",
        {
          expectedVersion: state.version,
          document: MachineProviderDefaultsSchema.parse({ ...state.document, projects }),
          savedBy: "desktop-settings",
        },
        false,
        true,
        machine.environmentId,
      );
      forgetMachineProviderDefaults(machine.environmentId);
      return;
    } catch (error) {
      // Another device saved in between: read its copy and apply this one project again.
      if (!isConflict(error) || attempt >= 2) throw error;
    }
  }
}

/**
 * Refreshes this desktop's copy of each `remote://` project from its machine. A project the
 * machine keeps nothing for keeps the copy saved here, which drafts still use for it.
 */
export async function mirrorRemoteProjectDefaults(projectKeys: readonly string[]): Promise<void> {
  const byMachine = new Map<string, { key: string; folder: string }[]>();
  for (const key of projectKeys) {
    const remote = parseRemotePath(key);
    if (!remote || remote.hostPath === "~") continue;
    const list = byMachine.get(remote.environmentId) ?? [];
    list.push({ key, folder: machinePathKey(remote.hostPath) });
    byMachine.set(remote.environmentId, list);
  }
  await Promise.all(
    [...byMachine].map(async ([environmentId, projects]) => {
      try {
        const machine = await capableMachine(environmentId);
        if (!machine) return;
        const { document } = await readState(machine);
        for (const { key, folder } of projects) {
          const entry = document.projects[folder];
          // Harness ids from the machine pass through as stored text; unknown ones match nothing.
          if (entry)
            replaceProjectProviderEntry(
              key,
              entry as Parameters<typeof replaceProjectProviderEntry>[1],
            );
        }
      } catch (error) {
        // Settings keeps showing the copy saved here when the machine cannot answer.
        console.warn("Reading another machine's project defaults failed", error);
      }
    }),
  );
}
