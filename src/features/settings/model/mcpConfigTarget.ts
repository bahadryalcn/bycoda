import { remoteMachineFor, remoteRequest } from "../../connections/public/connections";
import { parseRemotePath, remoteProjectFor } from "../../connections/public/remoteProjects";
import {
  ensureLocalHost,
  ensureLocalHostProject,
  isLocalProjectCwd,
} from "../../connections/public/localHost";
import type { McpLoadingState } from "./mcp";

/** The paired Host and registered project that own a remote configuration. */
export type RemoteMcpConfigTarget = {
  machineId: string;
  environmentId?: string;
  projectId?: string;
};

/** Map a remote project to its registered Host identity without opening a project. */
export async function remoteMcpProjectTarget(cwd: string): Promise<RemoteMcpConfigTarget> {
  const source = parseRemotePath(cwd);
  const project = source && remoteProjectFor(cwd);
  const machine = source && (await remoteMachineFor(source.environmentId));
  if (!project || !machine) throw new Error("The owning Host project is unavailable.");
  return {
    machineId: machine.id,
    environmentId: machine.environmentId,
    projectId: project.projectId,
  };
}

/** Read-only inventory for the chat's project on its owning Host. */
export async function readProjectMcpHub(
  cwd: string,
  remote?: RemoteMcpConfigTarget,
): Promise<McpLoadingState> {
  if (remote) {
    if (!remote.projectId) throw new Error("The owning Host project is unavailable.");
    return remoteRequest<McpLoadingState>(
      remote.machineId,
      "mcp.hub.loading.get",
      { projectId: remote.projectId },
      false,
      false,
      remote.environmentId,
    );
  }
  const host = await ensureLocalHost();
  return remoteRequest<McpLoadingState>(
    host.machineId,
    "mcp.hub.loading.get",
    { cwd },
    false,
    false,
    host.environmentId,
  );
}

/**
 * One MCP configuration operation. Without a `remote` target it runs on this computer's Host,
 * which owns the provider configuration files like any other machine.
 */
export async function invokeMcpConfig<T>(
  command: string,
  params: Record<string, unknown>,
  remote?: RemoteMcpConfigTarget,
  refresh = false,
): Promise<T> {
  let target = remote;
  if (!target) {
    const host = await ensureLocalHost();
    const cwd =
      typeof params.cwd === "string" && !params.globalOnly && isLocalProjectCwd(params.cwd)
        ? params.cwd
        : undefined;
    const project = cwd ? await ensureLocalHostProject(cwd) : undefined;
    target = {
      machineId: host.machineId,
      environmentId: host.environmentId,
      projectId: project?.id,
    };
  }
  const { cwd: _cwd, globalOnly: _globalOnly, ...args } = params;
  const request = {
    projectId: target.projectId,
    command,
    args,
  };
  const mutation =
    command !== "mcp_discover" &&
    command !== "mcp_server_config_read" &&
    command !== "codex_mcp_list";
  return remoteRequest<T>(
    target.machineId,
    "mcp.config.call",
    request,
    refresh,
    mutation || refresh,
    target.environmentId,
  );
}
