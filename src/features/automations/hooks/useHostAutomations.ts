import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useForegroundQueryPolling } from "../../../shared/hooks/useQueryVisible";
import { isLocalSyncMachine, thisComputerFirst } from "../../connections/public/localSync";
import type { RemoteMachine } from "../../connections/model/protocol";
import { subscribeMachineSwitch } from "../../connections/public/machineAvailability";
import { describeRemoteError } from "../../connections/public/remoteFailure";
import { subscribeRemoteRecovered } from "../../connections/public/remoteHealth";
import {
  classifyFailureLifetime,
  useGracedFailure,
} from "../../connections/public/transientFailure";
import type { WorkMachineIssueInput } from "../../tasks/public/WorkConnectionNotice";
import { automationKey } from "../model/automationKey";
import type { Automation } from "../model/automations";
import { listHostAutomationResults } from "../model/hostAutomationClient";
import { HOST_AUTOMATIONS } from "../model/hostAutomations";
import { machineDisplayName, type MachineResult } from "../model/machineResults";
import { invalidateMachineSnapshot, machineCapabilities } from "../model/machineSnapshot";

export const HOST_AUTOMATIONS_QUERY_KEY = ["automations", "hosts"] as const;

const NO_MACHINES: RemoteMachine[] = [];
const NO_AUTOMATIONS: Automation[] = [];
const NO_NAMES: string[] = [];
const NO_ISSUES: WorkMachineIssueInput[] = [];
const NO_CAPABILITIES: ReadonlyMap<string, readonly string[]> = new Map();

type Description = { capabilities: string[]; error?: unknown };
type ListRead = { result: MachineResult<Automation>; startedAt: number };

type ConfirmedChange = {
  /** Mutation order; a read that started before it may predate the change. */
  epoch: number;
  machineId: string;
  /** The confirmed automation, or null when the host confirmed its deletion. */
  automation: Automation | null;
};

const identity = (machine: RemoteMachine) =>
  [machine.id, machine.environmentId, machine.endpoint, isLocalSyncMachine(machine)] as const;

function combine<T>(
  results: { data: T | undefined; isPending: boolean; isFetching: boolean; error: Error | null }[],
) {
  return results.map(({ data, isPending, isFetching, error }) => ({
    data,
    isPending,
    isFetching,
    error,
  }));
}

function applyConfirmed(
  automations: readonly Automation[],
  key: string,
  automation: Automation | null,
): Automation[] {
  const rest = automations.filter((entry) => automationKey(entry) !== key);
  return automation ? [...rest, automation] : rest;
}

/**
 * Owns the machine-host Automations collection using independent per-machine queries so fast
 * Hosts publish immediately without waiting on slow or hanging peers. Confirmed Host writes are
 * overlaid until a read that began after them settles, and recovery/switch events refresh at once.
 */
export function useHostAutomations(enabled: boolean) {
  const queryClient = useQueryClient();
  const epoch = useRef(0);
  const confirmed = useRef(new Map<string, ConfirmedChange>());
  const [ledgerVersion, setLedgerVersion] = useState(0);
  const forceCapabilities = useRef(new Set<string>());

  const inventory = useQuery({
    queryKey: [...HOST_AUTOMATIONS_QUERY_KEY, "inventory"],
    queryFn: async () => {
      const result = await invoke<RemoteMachine[]>("remote_machines");
      if (!Array.isArray(result)) throw new Error("The machine inventory could not be read.");
      return thisComputerFirst(result);
    },
    enabled,
    staleTime: 30_000,
    refetchOnWindowFocus: false,
    retry: false,
  });

  const inventoryMachines = inventory.data ?? NO_MACHINES;
  const inventoryMachinesRef = useRef(inventoryMachines);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Keep latest machine inventory accessible to recovery and manual-refresh callbacks.
  useEffect(() => {
    inventoryMachinesRef.current = inventoryMachines;
  }, [inventoryMachines]);

  const descriptions = useQueries({
    queries: inventoryMachines.map((machine) => ({
      queryKey: [...HOST_AUTOMATIONS_QUERY_KEY, ...identity(machine), "capabilities"],
      queryFn: async (): Promise<Description> => {
        try {
          return {
            capabilities: await machineCapabilities(
              machine,
              forceCapabilities.current.delete(machine.id),
            ),
          };
        } catch (reason) {
          return {
            capabilities:
              queryClient.getQueryData<Description>([
                ...HOST_AUTOMATIONS_QUERY_KEY,
                ...identity(machine),
                "capabilities",
              ])?.capabilities ?? [],
            error: reason,
          };
        }
      },
      enabled: enabled && inventory.data !== undefined,
      staleTime: 30_000,
      refetchOnWindowFocus: false,
      retry: false,
    })),
    combine: combine<Description>,
  });

  const reads = useQueries({
    queries: inventoryMachines.map((machine, index) => {
      const description = descriptions[index]?.data;
      const unreachable = Boolean(description?.error);
      const capable = Boolean(
        description && !unreachable && description.capabilities.includes(HOST_AUTOMATIONS),
      );
      return {
        queryKey: [
          ...HOST_AUTOMATIONS_QUERY_KEY,
          ...identity(machine),
          "list",
          unreachable ? "unreachable" : "reachable",
        ],
        queryFn: async (): Promise<ListRead> => {
          const startedAt = epoch.current;
          const [result] = await listHostAutomationResults(
            unreachable ? [] : [machine],
            unreachable ? [machine] : [],
          );
          for (const [key, change] of confirmed.current) {
            if (change.machineId === machine.id && change.epoch <= startedAt) {
              confirmed.current.delete(key);
            }
          }
          return {
            result: result ?? {
              machineId: machine.id,
              machineName: machineDisplayName(machine),
              status: unreachable ? "error" : "ok",
              data: [],
              stale: false,
            },
            startedAt,
          };
        },
        enabled: enabled && !!description && (unreachable || capable),
        staleTime: 30_000,
        refetchOnWindowFocus: false,
        retry: false,
      };
    }),
    combine: combine<ListRead>,
  });

  const refresh = useCallback(
    async (fresh = false) => {
      if (fresh) {
        for (const machine of inventoryMachinesRef.current) {
          invalidateMachineSnapshot(machine.id);
          forceCapabilities.current.add(machine.id);
        }
        if (inventoryMachinesRef.current.length === 0) invalidateMachineSnapshot();
      }
      await queryClient.invalidateQueries(
        { queryKey: HOST_AUTOMATIONS_QUERY_KEY },
        { cancelRefetch: false },
      );
    },
    [queryClient],
  );

  useForegroundQueryPolling(
    useCallback(() => refresh(false), [refresh]),
    30_000,
    enabled,
  );

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Refresh Host automations immediately on reconnect, machine enable/disable, or saved-machine edits.
  useEffect(() => {
    if (!enabled) return;
    const trigger = (environmentId?: string) => {
      if (environmentId) {
        const target = inventoryMachinesRef.current.find(
          (machine) => machine.environmentId === environmentId,
        );
        if (target) {
          invalidateMachineSnapshot(target.id);
          void queryClient.invalidateQueries({
            queryKey: [...HOST_AUTOMATIONS_QUERY_KEY, target.id],
          });
          return;
        }
      }
      void queryClient.invalidateQueries({ queryKey: HOST_AUTOMATIONS_QUERY_KEY });
    };
    const stopRecovered = subscribeRemoteRecovered((environmentId) => trigger(environmentId));
    const stopSwitch = subscribeMachineSwitch(() => trigger());
    const onMachines = () => trigger();
    if (typeof window !== "undefined")
      window.addEventListener("bycoda:remote-machines", onMachines);
    return () => {
      stopRecovered();
      stopSwitch();
      if (typeof window !== "undefined")
        window.removeEventListener("bycoda:remote-machines", onMachines);
    };
  }, [enabled, queryClient]);

  const firstTransient = [
    inventory.error,
    ...descriptions.map((entry) => entry.data?.error),
    ...reads.map((entry) =>
      entry.data?.result.status === "error"
        ? (entry.data.result.failure ?? entry.data.result.error)
        : undefined,
    ),
  ].find((error) => error != null && classifyFailureLifetime(error) === "transient");

  const grace = useGracedFailure({
    error: enabled ? firstTransient : undefined,
    retry: () => refresh(false),
    scope: HOST_AUTOMATIONS_QUERY_KEY[0],
  });

  const remember = useCallback((key: string, machineId: string, automation: Automation | null) => {
    confirmed.current.set(key, { epoch: ++epoch.current, machineId, automation });
    setLedgerVersion((value) => value + 1);
  }, []);

  /** The Host confirmed this save; show it without waiting for the next poll. */
  const confirmSaved = useCallback(
    (saved: Automation) => remember(automationKey(saved), saved.host?.machineId ?? "", saved),
    [remember],
  );
  /** The Host confirmed this delete; drop it without waiting for the next poll. */
  const confirmDeleted = useCallback(
    (deleted: Automation) => remember(automationKey(deleted), deleted.host?.machineId ?? "", null),
    [remember],
  );

  const derived = useMemo(() => {
    void ledgerVersion;
    if (!enabled) {
      return {
        machines: NO_MACHINES,
        capabilitiesByMachine: NO_CAPABILITIES,
        unreachable: NO_NAMES,
        outdated: NO_NAMES,
        machineIssues: NO_ISSUES,
        unreachableDetail: undefined as string | undefined,
        automations: NO_AUTOMATIONS,
        loaded: false,
      };
    }

    const quiet = (error: unknown) =>
      error != null && grace.pending && classifyFailureLifetime(error) === "transient";

    const machines: RemoteMachine[] = [];
    const capabilitiesByMachine = new Map<string, readonly string[]>();
    const unreachable: string[] = [];
    const outdated: string[] = [];
    const machineIssues: WorkMachineIssueInput[] = [];
    const detailLines: string[] = [];
    const readEpochs = new Map<string, number>();
    let automations: Automation[] = [];
    let settledMachines = 0;

    inventoryMachines.forEach((machine, index) => {
      const description = descriptions[index]?.data;
      const read = reads[index]?.data;
      const name = machineDisplayName(machine);

      if (!description) return;

      if (description.error) {
        settledMachines += 1;
        if (read) {
          readEpochs.set(machine.id, read.startedAt);
          automations.push(...read.result.data);
        }
        if (!quiet(description.error)) {
          unreachable.push(name);
          const described = describeRemoteError(description.error);
          const reasonText =
            described.details && described.details !== described.message
              ? `${described.message} (${described.details})`
              : described.message;
          detailLines.push(`${name}: ${reasonText}`);
          machineIssues.push({
            machineName: name,
            environmentId: machine.environmentId,
            machineId: machine.id,
            failure: description.error,
            hasCachedData: Boolean(read?.result.stale),
          });
        }
        return;
      }

      if (!description.capabilities.includes(HOST_AUTOMATIONS)) {
        settledMachines += 1;
        outdated.push(name);
        machineIssues.push({
          machineName: name,
          environmentId: machine.environmentId,
          machineId: machine.id,
          outdated: true,
        });
        return;
      }

      machines.push(machine);
      capabilitiesByMachine.set(machine.id, description.capabilities);
      if (!read) return;

      settledMachines += 1;
      readEpochs.set(machine.id, read.startedAt);
      automations.push(...read.result.data);

      if (read.result.status === "error") {
        const failure = read.result.failure ?? read.result.error;
        if (!quiet(failure)) {
          unreachable.push(name);
          const described = describeRemoteError(failure);
          const reasonText =
            described.details && described.details !== described.message
              ? `${described.message} (${described.details})`
              : described.message;
          detailLines.push(`${name}: ${reasonText}`);
          machineIssues.push({
            machineName: name,
            environmentId: machine.environmentId,
            machineId: machine.id,
            failure,
            hasCachedData: read.result.stale,
          });
        }
      }
    });

    if (readEpochs.size > 0) {
      for (const [key, change] of confirmed.current) {
        const readEpoch = readEpochs.get(change.machineId);
        if (readEpoch === undefined || change.epoch > readEpoch) {
          automations = applyConfirmed(automations, key, change.automation);
        }
      }
    }

    const allSettled =
      inventory.data !== undefined &&
      !grace.pending &&
      settledMachines === inventoryMachines.length;
    const loaded = inventory.data !== undefined && (automations.length > 0 || allSettled);

    return {
      machines,
      capabilitiesByMachine,
      unreachable,
      outdated,
      machineIssues,
      unreachableDetail: detailLines.join("\n") || undefined,
      automations,
      loaded,
    };
  }, [
    enabled,
    grace.pending,
    inventory.data,
    inventoryMachines,
    descriptions,
    reads,
    ledgerVersion,
  ]);

  const fetching =
    enabled &&
    (inventory.isFetching ||
      descriptions.some((entry) => entry.isFetching) ||
      reads.some((entry) => entry.isFetching));

  return {
    machines: derived.machines,
    capabilitiesByMachine: derived.capabilitiesByMachine,
    unreachable: derived.unreachable,
    outdated: derived.outdated,
    machineIssues: derived.machineIssues,
    unreachableDetail: derived.unreachableDetail,
    automations: derived.automations,
    /** False until the first host read lands (or while hidden/failed with no data). */
    loaded: derived.loaded,
    error: enabled ? inventory.error : null,
    fetching,
    confirmSaved,
    confirmDeleted,
    refresh,
  };
}
