import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { machinePathKey } from "../../src/shared/model/machineProviderDefaults";
import type { SessionClient } from "./client";

export type CliProject = { id: string; cwd: string; name: string };

const pathKey = (path: string): string => {
  try {
    return machinePathKey(realpathSync.native(path));
  } catch {
    return machinePathKey(path);
  }
};

/** The registered project named by id, or the innermost one that contains the folder. */
export async function resolveProject(
  client: SessionClient,
  named: string | undefined,
  cwd: string,
): Promise<CliProject> {
  const projects = await client.call<CliProject[]>("projects.list");
  const byId = projects.find((project) => project.id === named);
  if (byId) return byId;
  const target = pathKey(resolve(cwd, named ?? "."));
  const found = projects
    .map((project) => ({ project, key: pathKey(project.cwd) }))
    .filter(({ key }) => target === key || target.startsWith(`${key.replace(/\/$/, "")}/`))
    .sort((a, b) => b.key.length - a.key.length)[0];
  if (!found)
    throw new Error(
      "This folder is not a registered project. Open the project in bycoda first, then run this again.",
    );
  return found.project;
}
