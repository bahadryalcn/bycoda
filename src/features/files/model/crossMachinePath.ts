import { invoke } from "@tauri-apps/api/core";
import { cachedRemotePlatform } from "../../connections/public/connections";
import { isLocalSyncMachine } from "../../connections/public/localSync";
import type { RemoteMachine } from "../../connections/public/protocol";
import {
  parseRemotePath,
  remotePath,
  remoteProjectsOn,
} from "../../connections/public/remoteProjects";
import { loadRecents } from "../../projects/public/recents";
import { statFilesSettled } from "../../../platform/tauri/fs";
import { IS_LINUX, IS_MAC, IS_WIN } from "../../../platform/tauri/platform";
import { isEqualOrInside, isMsysWindowsPath } from "../../../shared/lib/paths";

const WINDOWS_DRIVE = /^[A-Za-z]:[\\/]/;

/** A plain path in the other operating system's form, so it cannot be on this computer. */
export function isForeignOsLocalPath(path: string): boolean {
  if (path.startsWith("remote://")) return false;
  if (IS_WIN)
    return (
      path.startsWith("/") &&
      !path.startsWith("//") &&
      !/^\/[A-Za-z]:\//.test(path) &&
      !isMsysWindowsPath(path)
    );
  if (IS_MAC || IS_LINUX) return WINDOWS_DRIVE.test(path);
  return false;
}

/** Whether a machine's known project folder (a host path) is a Windows one. */
const windowsRoot = (root: string) => WINDOWS_DRIVE.test(root) || /^[\\/]{2}/.test(root);

/**
 * Routes a path in the other operating system's form to the connected machine that has it:
 * the machine whose known project contains it, else the one where it exists, else the only
 * machine of that system. The machine's system comes from its cached Host descriptor platform,
 * falling back to its known project folders.
 */
export async function resolveCrossMachinePath(path: string, cwd?: string): Promise<string> {
  if (!isForeignOsLocalPath(path)) return path;
  const wantsWindows = WINDOWS_DRIVE.test(path);
  const machines = await invoke<RemoteMachine[]>("remote_machines").catch(() => []);
  const recents = loadRecents();
  const preferred = cwd ? parseRemotePath(cwd)?.environmentId : undefined;
  const candidates: { environmentId: string; roots: string[] }[] = [];
  for (const machine of Array.isArray(machines) ? machines : []) {
    if (machine.localHost || isLocalSyncMachine(machine)) continue;
    const { environmentId } = machine;
    if (candidates.some((entry) => entry.environmentId === environmentId)) continue;
    const roots = [
      ...remoteProjectsOn(environmentId).map((project) => project.cwd),
      ...recents.flatMap((recent) => {
        const parsed = parseRemotePath(recent.path);
        return parsed?.environmentId === environmentId ? [parsed.hostPath] : [];
      }),
    ];
    const platform = cachedRemotePlatform(environmentId);
    const isWindows =
      platform !== undefined
        ? platform === "win32"
        : roots.length > 0
          ? roots.some(windowsRoot)
          : undefined;
    if (isWindows !== wantsWindows) continue;
    const entry = { environmentId, roots };
    // The cwd's own machine is asked first.
    if (environmentId === preferred) candidates.unshift(entry);
    else candidates.push(entry);
  }
  for (const { environmentId, roots } of candidates) {
    const target = remotePath(environmentId, path);
    if (roots.some((root) => isEqualOrInside(target, remotePath(environmentId, root))))
      return target;
  }
  if (candidates.length > 1) {
    const targets = candidates.map(({ environmentId }) => remotePath(environmentId, path));
    const outcomes = await statFilesSettled(targets).catch(() => []);
    const found = outcomes.find(
      (info) => !("unavailable" in info) && (info.isDir || info.mtimeMs != null),
    );
    if (found) return found.path;
  }
  if (candidates.length === 1) return remotePath(candidates[0].environmentId, path);
  return path;
}
