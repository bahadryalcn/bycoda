import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { t } from "../../../shared/i18n";
import { projectKey } from "../../../shared/lib/paths";
import {
  loadTabGroupLogos,
  notifyTabGroupLogosChanged,
  saveTabGroupLogo,
  tabGroupLogoDisplayRevision,
} from "../../workspace/model/tabGroups";

export async function pickImageFile(directory: string): Promise<string | null> {
  const selected = await open({
    defaultPath: directory,
    multiple: false,
    directory: false,
    title: t("Choose project logo"),
    filters: [
      {
        name: t("Images"),
        extensions: ["png", "jpg", "jpeg", "gif", "webp", "svg"],
      },
    ],
  });
  if (typeof selected === "string" && selected) return selected;
  return null;
}

/**
 * The file a project is about to stop showing, or `null` when it must stay.
 *
 * Logos are filed on disk under a stem derived from the project key, so a logo
 * saved before the keys became paths sits under a stem nothing derives anymore
 * and the stored path is the only handle left to it. Migrated projects that
 * shared a folder name also share that one file, so it only goes when the last
 * project pointing at it lets go.
 */
export function droppableLogoFile(
  logos: Record<string, string>,
  project: string,
  keep?: string,
): string | null {
  const previous = logos[project];
  if (!previous || previous === keep) return null;
  const shared = Object.entries(logos).some(([key, path]) => key !== project && path === previous);
  return shared ? null : previous;
}

async function forgetLogoFile(path: string | null): Promise<void> {
  if (!path) return;
  await invoke("forget_logo_file", { path }).catch(() => undefined);
}

export async function pickAndSetProjectLogo(projectPath: string): Promise<string | null> {
  const sourcePath = await pickImageFile(projectPath);
  if (!sourcePath) return null;
  return setProjectLogoFrom(projectKey(projectPath), sourcePath);
}

export async function setProjectLogoFrom(project: string, sourcePath: string, root?: string) {
  const logos = loadTabGroupLogos();
  const path = await importLogoFile(project, sourcePath, root);
  await forgetLogoFile(droppableLogoFile(logos, project, path));
  saveTabGroupLogo(project, path);
  notifyTabGroupLogosChanged();
  return path;
}

export function importLogoFile(project: string, sourcePath: string, root?: string) {
  return invoke<string>("save_project_logo", { project, sourcePath, ...(root ? { root } : {}) });
}

export function removeLogoFiles(project: string) {
  return invoke<void>("remove_project_logo", { project });
}

export async function clearProjectLogo(project: string): Promise<void> {
  const stale = droppableLogoFile(loadTabGroupLogos(), project);
  await removeLogoFiles(project);
  await forgetLogoFile(stale);
  saveTabGroupLogo(project, null);
  notifyTabGroupLogosChanged();
}

/** The logo URL for a given display revision, so a component can pass the revision it subscribes to. */
export function projectLogoSrcAt(path: string | null | undefined, revision: number): string | null {
  if (!path) return null;
  // A remote project's logo arrives as image data; there is no file here to serve.
  if (path.startsWith("data:image/")) return path;
  return `${convertFileSrc(path)}?v=${revision}`;
}

export function projectLogoSrc(path: string | null | undefined): string | null {
  return projectLogoSrcAt(path, tabGroupLogoDisplayRevision());
}
