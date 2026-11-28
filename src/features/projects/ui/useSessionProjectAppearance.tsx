import { useSyncExternalStore } from "react";
import { projectKey, projectName } from "../../../shared/lib/paths";
import { ProjectLogoIcon } from "./ProjectLogoIcon";
import { ProjectMascot } from "./ProjectMascot";
import {
  railBackgroundColor,
  resolveTabGroupColor,
  resolveTabGroupLabel,
  resolveTabGroupMascot,
  useResolvedTabGroupLogo,
} from "../../workspace/public/tabGroups";
import {
  getSessionProjectAppearanceServerSnapshot,
  getSessionProjectAppearanceSnapshot,
  getSessionProjectBackground,
  subscribeSessionProjectAppearance,
} from "../model/sessionProjectAppearanceStore";

/** The rail background of a project; the lookup is cached per appearance snapshot, so the result is stable. */
function useSessionProjectBackground(key: string) {
  return useSyncExternalStore(
    subscribeSessionProjectAppearance,
    () => getSessionProjectBackground(getSessionProjectAppearanceSnapshot(), key),
    () => undefined,
  );
}

/** The same saved project identity as the rail, independent of the execution worktree. */
export function useSessionProjectAppearance(cwd: string) {
  const appearance = useSyncExternalStore(
    subscribeSessionProjectAppearance,
    getSessionProjectAppearanceSnapshot,
    getSessionProjectAppearanceServerSnapshot,
  );
  const key = projectKey(cwd);
  const background = useSessionProjectBackground(key);
  const seed = projectName(cwd);
  const color = resolveTabGroupColor(key, appearance.colors, appearance.customColors, seed);
  const logo = useResolvedTabGroupLogo(key, appearance.logos);
  return {
    name: resolveTabGroupLabel(key, appearance.labels, seed),
    backgroundColor: railBackgroundColor(background),
    icon: logo ? (
      <ProjectLogoIcon path={logo} className="icon-xs rounded-sm" imageClassName="icon-xs" />
    ) : (
      <ProjectMascot
        project={seed}
        color={color}
        name={resolveTabGroupMascot(key, appearance.mascots)}
        className="icon-xs"
      />
    ),
  };
}

/** The rail's project icon for a path, for features that show a project beside other content. */
export function SessionProjectIcon({ cwd }: { cwd: string }) {
  return useSessionProjectAppearance(cwd).icon;
}
