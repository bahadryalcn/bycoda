import { useQuery } from "@tanstack/react-query";
import { invoke } from "@tauri-apps/api/core";
import { useState } from "react";
import {
  backgroundMachineFor,
  hostProjectCwd,
  machineProjects,
} from "../../../automations/public/hostMachines";
import { isLocalSyncMachine } from "../../../connections/public/localSync";
import type { RemoteMachine } from "../../../connections/public/protocol";
import { parseRemotePath } from "../../../connections/public/remoteProjects";
import { isProjectLockedIn } from "../../../group-lock/public/lockState";
import { useLockSnapshot } from "../../../group-lock/public/useGroupLock";
import { HOST_CREWS } from "../../model/crew";
import { crewCwdOn, orderCrewMachines } from "../../model/crewMachineScope";

/**
 * The machine and project the Crews page shows. It opens on this computer, also when the opened
 * project lives on a server; the saved machines are the alternatives. The list is the saved one,
 * so a server that does not answer cannot hold the page back and can still be chosen to see why.
 */
export function useCrewsPageScope(cwd: string) {
  const [picked, setPicked] = useState<string | null>(null);
  const lock = useLockSnapshot();
  const inventory = useQuery({
    queryKey: [HOST_CREWS, "inventory"],
    queryFn: async () => orderCrewMachines(await invoke<RemoteMachine[]>("remote_machines")),
    staleTime: 30_000,
    retry: false,
  });
  const machines = inventory.data ?? [];
  const remote = !!parseRemotePath(cwd);
  const homeId = backgroundMachineFor(machines, cwd)?.id;
  const machine =
    machines.find((entry) => entry.id === picked) ?? machines.find(isLocalSyncMachine);
  const away = !!machine && machine.id !== homeId;
  const projects = useQuery({
    queryKey: [HOST_CREWS, "projects", machine?.id],
    queryFn: () => machineProjects(machine!),
    enabled: away,
    staleTime: 30_000,
    retry: false,
  });
  // A project in a locked group is never chosen for the owner.
  const open = machine
    ? projects.data?.filter((project) => !isProjectLockedIn(lock, hostProjectCwd(machine, project)))
    : undefined;
  const awayCwd = away && open ? crewCwdOn(machine, open, cwd, homeId) : undefined;
  const pending = away ? projects.isPending : remote && inventory.isPending;
  return {
    machines,
    /** Undefined when this computer has no Host; the page then follows the opened project. */
    machineId: away && !awayCwd && !picked && !pending ? homeId : machine?.id,
    /** Empty while it is being found, or when the chosen machine has no project. */
    cwd: away ? (awayCwd ?? (picked || pending ? "" : cwd)) : pending ? "" : cwd,
    pending,
    /** The chosen machine could not list its projects. */
    failure: away && picked ? projects.error : null,
    machine,
    choose: setPicked,
    retry: () => void projects.refetch(),
    retrying: projects.isFetching,
  };
}
