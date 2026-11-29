import { remoteRequest } from "../../connections/public/connections";
import {
  ensureLocalHost,
  ensureLocalHostProject,
  isLocalProjectCwd,
} from "../../connections/public/localHost";

/** The paired Host and registered project that own a remote configuration. */
export type RemoteMcpConfigTarget = {
  machineId: string;
  environmentId?: string;
  projectId?: string;
};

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
