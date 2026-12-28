import type { DesktopProjectDirectory } from "../../connections";
import {
  MAX_DIRECTORY_LOGO_LENGTH,
  MAX_PROJECT_LOGO_LENGTH,
} from "../../connections/public/projectAppearance";
import { projectKey } from "../../../shared/lib/paths";
import { rasterizeSquareLogo } from "../../../shared/lib/rasterizeSquareLogo";
import {
  loadTabGroupLogos,
  loadTabGroupMascots,
  resolveTabGroupLogoWith,
  tabGroupLogoDisplayRevision,
} from "../../workspace/public/tabGroups";
import { projectLogoSrc } from "./projectLogos";
import { detectedProjectLogo } from "../../workspace/model/projectLogoState";
import { directoryStorageGeneration } from "./directoryStorageSignal";

type Stored = { logos: Record<string, string>; mascots: Record<string, string> };
let storedInputs: (Stored & { generation: number }) | undefined;

/** Chosen logos and picked mascots, re-read only after a stored write (this window or
 * another) because both keys sit under the directory's watched prefixes. */
function storedLogoInputs(): Stored {
  const generation = directoryStorageGeneration();
  if (generation !== undefined && storedInputs?.generation === generation) return storedInputs;
  const read = { logos: loadTabGroupLogos(), mascots: loadTabGroupMascots() };
  if (generation !== undefined) storedInputs = { ...read, generation };
  return read;
}

type Preview = { value?: string; pending: boolean; retryAt: number };
const previews = new Map<string, Preview>();
let pending = 0;
/** The last result, returned again while the directory and every chosen logo are unchanged. */
let last:
  | {
      directory: DesktopProjectDirectory;
      chosen: (string | undefined)[];
      result: DesktopProjectDirectory;
    }
  | undefined;

/** Rasterizes local logos (including SVG) without exposing filesystem URLs to phones. */
export function renderMobileProjectLogo(path: string): Promise<string | undefined> {
  return rasterizeSquareLogo(projectLogoSrc(path) ?? "", {
    size: 64,
    maxLength: MAX_PROJECT_LOGO_LENGTH,
  });
}

/** Thumbnail work never delays session heartbeats. Ready previews go out on the next tick. */
export function withMobileProjectLogos(
  directory: DesktopProjectDirectory,
  render = renderMobileProjectLogo,
): DesktopProjectDirectory {
  const { logos, mascots } = storedLogoInputs();
  const revision = tabGroupLogoDisplayRevision();
  const visibleKeys = new Set<string>();
  let budget = MAX_DIRECTORY_LOGO_LENGTH;
  const projects = directory.projects.map((project) => {
    const identity = projectKey(project.cwd);
    const path = resolveTabGroupLogoWith(
      identity,
      logos,
      logos[identity] ? null : detectedProjectLogo(identity),
      mascots,
    );
    if (!path) return project;
    const key = `${revision}:${path}`;
    visibleKeys.add(key);
    let preview = previews.get(key);
    if (
      (!preview || (!preview.pending && !preview.value && preview.retryAt <= Date.now())) &&
      pending < 4
    ) {
      preview = { pending: true, retryAt: 0 };
      previews.set(key, preview);
      const entry = preview;
      pending += 1;
      void Promise.resolve()
        .then(() => render(path))
        .then(
          (value) => {
            entry.value = value;
          },
          () => {},
        )
        .finally(() => {
          entry.pending = false;
          entry.retryAt = Date.now() + 30_000;
          pending -= 1;
        });
    }
    if (!preview?.value || preview.value.length > budget) return project;
    budget -= preview.value.length;
    return { ...project, appearance: { ...project.appearance, logo: preview.value } };
  });
  for (const key of previews.keys()) if (!visibleKeys.has(key)) previews.delete(key);
  const chosen = projects.map((project) => project.appearance?.logo);
  if (
    last?.directory === directory &&
    last.chosen.length === chosen.length &&
    last.chosen.every((logo, index) => logo === chosen[index])
  )
    return last.result;
  const result = { ...directory, projects };
  last = { directory, chosen, result };
  return result;
}
