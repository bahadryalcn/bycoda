import { createPath, homeDir, resolveProjectLocation } from "../../../platform/tauri/fs";
import { pathKey } from "../../../shared/lib/paths";
import { ensureLocalHostProject } from "../../connections/public/localHost";
import { getGroupLockView } from "../../group-lock/public/projectLock";
import { withRoomPrivacyMutation } from "../../group-lock/public/roomPrivacy";
import { knownProjectPaths, isLocalProject, rememberProjectInMutation } from "./recents";
import { newProjectFolderSetting, newProjectParent, projectFolderName } from "./newProjectFolder";

const absolutePath = (value: unknown) => {
  if (
    typeof value !== "string" ||
    value.length > 4096 ||
    /[\0\r\n]/.test(value) ||
    !/^(?:[a-zA-Z]:[\\/]|\/)/.test(value) ||
    value.split(/[\\/]/).some((part) => part === "." || part === "..")
  )
    throw new Error("Use an absolute folder path on this computer");
  return value;
};

function isPrivate(path: string) {
  const key = pathKey(path);
  return [...getGroupLockView().lock.lockedProjectKeys].some(
    (locked) => key === locked || key.startsWith(`${locked}/`),
  );
}

export async function registerDesktopProject(
  input: Record<string, unknown>,
  authorized: () => Promise<boolean>,
) {
  if (typeof input.operationId !== "string" || !input.operationId)
    throw new Error("Project operation identity is required");
  let path: string;
  if (input.mode === "existing") {
    if (Object.keys(input).some((key) => !["mode", "path", "operationId"].includes(key)))
      throw new Error("Unsupported project registration field");
    path = absolutePath(input.path);
  } else if (input.mode === "new") {
    if (
      Object.keys(input).some((key) => !["mode", "name", "parentPath", "operationId"].includes(key))
    )
      throw new Error("Unsupported project creation field");
    if (typeof input.name !== "string" || input.name.length > 120)
      throw new Error("Invalid project name");
    const folder = projectFolderName(input.name);
    const parent = absolutePath(
      input.parentPath ??
        newProjectParent(newProjectFolderSetting.load(), knownProjectPaths(), await homeDir()),
    );
    if (
      isPrivate(parent) ||
      isPrivate(`${parent.replace(/[\\/]+$/, "")}/${folder}`) ||
      !(await authorized())
    )
      throw new Error("Project destination is unavailable or private");
    path = await createPath(parent, folder, true, true);
  } else {
    throw new Error("Choose existing or new project registration");
  }

  const assertVisible = (candidate: string) => {
    if (!isLocalProject(candidate) || isPrivate(candidate))
      throw new Error("Project destination is unavailable or private");
  };
  assertVisible(path);
  if (!(await authorized())) throw new Error("Project registration authority changed");
  const location = await resolveProjectLocation(path, undefined, true);
  if (!location) throw new Error("Project folder does not exist on this computer");
  const projectPath = await withRoomPrivacyMutation(async (token) => {
    if (!(await authorized())) throw new Error("Project registration authority changed");
    assertVisible(location.path);
    const projects = rememberProjectInMutation(location.path, token);
    if (!projects.some((project) => pathKey(project.path) === pathKey(location.path)))
      throw new Error("Project registration could not be verified");
    return location.path;
  });
  const receipt = { projectPath, registered: true };
  try {
    if (!(await authorized()) || isPrivate(projectPath)) return receipt;
    const project = await ensureLocalHostProject(projectPath);
    if (pathKey(project.cwd) === pathKey(projectPath)) return { ...receipt, projectId: project.id };
  } catch {
    // The desktop write is already durable. The normal Host index can reconcile it.
  }
  return {
    ...receipt,
    next: "Added to the project rail. Read the project directory to confirm Host registration.",
  };
}
