import {
  backgroundMachineFor,
  backgroundMachines,
  machineCapabilities,
  machineProjects,
} from "../../automations/public/hostMachines";
import { remoteRequest } from "../../connections/public/connections";
import { parseRemotePath } from "../../connections/public/remoteProjects";
import { HOST_CREWS, type CrewDefinition, type SavedCrewAgent } from "../../crews/public/mentions";
import { pathKey } from "../../../shared/lib/paths";
import { HOST_CREW_MEMBER_ASK_CAPABILITY, type CrewMentionSource } from "./crewMentions";

/**
 * The project's library members and saved crews, or null when this project has no Crews host
 * or the Host does not know the project yet. Read only: it never registers a project.
 */
export async function loadCrewMentionSource(
  cwd: string,
  fresh = false,
): Promise<CrewMentionSource | null> {
  if (!cwd || cwd === "~") return null;
  const machine = backgroundMachineFor(await backgroundMachines(HOST_CREWS, fresh), cwd);
  if (!machine) return null;
  const hostPath = parseRemotePath(cwd)?.hostPath ?? cwd;
  const project = (await machineProjects(machine)).find(
    (entry) => pathKey(entry.cwd) === pathKey(hostPath),
  );
  if (!project) return null;
  const [state, capabilities] = await Promise.all([
    remoteRequest<{ definitions: CrewDefinition[]; agents: SavedCrewAgent[] }>(
      machine.id,
      "crews.list",
      { projectId: project.id, historyLimit: 1 },
    ),
    machineCapabilities(machine, fresh),
  ]);
  return {
    machineId: machine.id,
    projectId: project.id,
    agents: state.agents ?? [],
    definitions: state.definitions ?? [],
    memberAsk: capabilities.includes(HOST_CREW_MEMBER_ASK_CAPABILITY),
  };
}
