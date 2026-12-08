import { invoke } from "@tauri-apps/api/core";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { TunnelOverview, TunnelStart } from "../../../integrations/external-tunnels";
import { shareStructure } from "../../../shared/lib/shareStructure";
import {
  externalTunnelApi,
  ExternalTunnelController,
  type TunnelPanelState,
} from "../model/externalTunnelController";
import { isLocalSyncMachine } from "../model/localSync";
import { isMachineEnabled } from "../model/machineEnabled";
import type { MachineRoutes } from "../model/machineRoutes";
import type { MeshLocalAccess } from "../model/networkMesh";
import { phonePairingApi } from "../model/phonePairingApi";
import type { RemoteMachine } from "../model/protocol";
import { blocksSending } from "../model/remoteConnection";
import { readRemoteConnection } from "../model/remoteHealth";
import { PAIRED_DEVICES_REFRESH_MS, usePairedDevices } from "./usePairedDevices";

type MeshSnapshot = {
  scope: string;
  routesByMachineId: Record<string, MachineRoutes>;
  localAccess: MeshLocalAccess;
  tunnelStates: Record<string, TunnelPanelState>;
};

type MeshReadSession = {
  scope: string;
  controllers: Map<string, ExternalTunnelController>;
  refresh: (fresh: boolean, machineId?: string) => Promise<void>;
};

function emptySnapshot(scope: string): MeshSnapshot {
  return { scope, routesByMachineId: {}, localAccess: {}, tunnelStates: {} };
}

function available(machine: RemoteMachine) {
  return (
    isMachineEnabled(machine.environmentId) &&
    !blocksSending(readRemoteConnection(machine.environmentId).status)
  );
}

export function useNetworkMeshData(
  machines: RemoteMachine[],
  active: boolean,
  accountId: string | null,
) {
  const paired = usePairedDevices(machines, active, accountId);
  const scope = JSON.stringify([
    active,
    accountId,
    machines.map((machine) => [
      machine.id,
      machine.environmentId,
      machine.endpoint,
      machine.ssh,
      isLocalSyncMachine(machine),
    ]),
  ]);
  const [snapshot, setSnapshot] = useState(() => emptySnapshot(scope));
  const sessionRef = useRef<MeshReadSession | null>(null);
  const readMachines = useEffectEvent(() => machines);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Tracks one account and machine set, sharing a visibility-aware timer and dropping superseded Host responses.
  useEffect(() => {
    if (!active) return;
    const targets = readMachines();
    const local = targets.find(isLocalSyncMachine);
    const controllers = new Map(
      targets.map((machine) => [
        machine.id,
        new ExternalTunnelController(machine.environmentId, externalTunnelApi(machine)),
      ]),
    );
    const routeReads = new Map<string, Promise<void>>();
    let accessRead: Promise<void> | undefined;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const publish = (update: (previous: MeshSnapshot) => MeshSnapshot) => {
      if (disposed) return;
      setSnapshot((previous) => {
        const current = previous.scope === scope ? previous : emptySnapshot(scope);
        return shareStructure(current, update(current));
      });
    };
    const subscriptions = [...controllers].map(([id, controller]) =>
      controller.subscribe(() => {
        const state = controller.getSnapshot();
        publish((previous) => ({
          ...previous,
          tunnelStates: { ...previous.tunnelStates, [id]: state },
        }));
      }),
    );

    const readRoutes = (machine: RemoteMachine) => {
      const pending = routeReads.get(machine.id);
      if (pending) return pending;
      const request = invoke<MachineRoutes>("remote_machine_routes", {
        machineId: machine.id,
        target: machine.ssh ?? null,
        environmentId: machine.environmentId,
      })
        .then(
          (value) =>
            publish((previous) => ({
              ...previous,
              routesByMachineId: { ...previous.routesByMachineId, [machine.id]: value },
            })),
          () => undefined,
        )
        .finally(() => routeReads.delete(machine.id));
      routeReads.set(machine.id, request);
      return request;
    };

    const readAccess = (machine: RemoteMachine) => {
      if (accessRead) return accessRead;
      accessRead = Promise.allSettled([
        phonePairingApi.access(machine, "lan"),
        phonePairingApi.access(machine, "tailscale"),
      ])
        .then(([lan, tailscale]) => {
          publish((previous) => ({
            ...previous,
            localAccess: {
              ...(lan.status === "fulfilled" ? { lan: lan.value } : {}),
              ...(tailscale.status === "fulfilled" ? { tailscale: tailscale.value } : {}),
            },
          }));
        })
        .finally(() => {
          accessRead = undefined;
        });
      return accessRead;
    };

    const refresh = async (fresh: boolean, machineId?: string) => {
      if (disposed) return;
      const selected = targets.filter(
        (machine) => machineId === undefined || machine.id === machineId,
      );
      await Promise.all(
        selected.flatMap((machine) => {
          const work = [];
          if (machine !== local) work.push(readRoutes(machine));
          if (fresh || available(machine)) {
            const controller = controllers.get(machine.id);
            if (controller) work.push(controller.refresh(fresh));
            if (machine === local) work.push(readAccess(machine));
          }
          return work;
        }),
      );
    };
    const poll = async (fresh: boolean) => {
      try {
        if (fresh || !document.hidden) await refresh(fresh);
      } catch (error) {
        console.warn("Could not refresh network data", error);
      } finally {
        if (!disposed) timer = setTimeout(() => void poll(false), PAIRED_DEVICES_REFRESH_MS);
      }
    };

    sessionRef.current = { scope, controllers, refresh };
    void poll(true);
    return () => {
      disposed = true;
      sessionRef.current = null;
      clearTimeout(timer);
      for (const unsubscribe of subscriptions) unsubscribe();
      for (const controller of controllers.values()) controller.close();
    };
  }, [active, scope]);

  const current = active && snapshot.scope === scope ? snapshot : emptySnapshot(scope);
  const tunnelsByMachineId: Record<string, TunnelOverview> = {};
  for (const [id, state] of Object.entries(current.tunnelStates)) {
    if (state.overview) tunnelsByMachineId[id] = state.overview;
  }

  const currentSession = () =>
    active && sessionRef.current?.scope === scope ? sessionRef.current : undefined;
  const runTunnelAction = async (
    machineId: string,
    action: (controller: ExternalTunnelController) => Promise<boolean>,
  ) => {
    const controller = currentSession()?.controllers.get(machineId);
    return controller ? action(controller) : false;
  };

  return {
    routesByMachineId: current.routesByMachineId,
    localAccess: current.localAccess,
    tunnelsByMachineId,
    pairedEntries: paired.entries,
    pairedScope: paired.scope,
    retryPaired: paired.retry,
    refreshPairedAfterChange: paired.refreshAfterChange,
    refreshTunnels: async (machineId?: string) => currentSession()?.refresh(true, machineId),
    tunnelActions: {
      statesByMachineId: current.tunnelStates,
      start: (machineId: string, input: TunnelStart) =>
        runTunnelAction(machineId, (controller) => controller.start(input)),
      stop: (machineId: string, tunnelId: string) =>
        runTunnelAction(machineId, (controller) => controller.stop(tunnelId)),
      credential: (machineId: string, token: string) =>
        runTunnelAction(machineId, (controller) => controller.credential(token)),
      setPhonesOverPublic: (machineId: string, enabled: boolean) =>
        runTunnelAction(machineId, (controller) => controller.setPhonesOverPublic(enabled)),
      stopAutomatic: (machineId: string) =>
        runTunnelAction(machineId, (controller) => controller.stopAutomatic()),
    },
  };
}
