import { useSyncExternalStore } from "react";
import { projectKey, projectName } from "../../../shared/lib/paths";
import { ProjectLogoIcon } from "./ProjectLogoIcon";
import { ProjectMascot } from "./ProjectMascot";
import type { IdentitySize } from "../../../shared/ui/identity/identitySize";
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

/**
 * The same saved project identity as the rail, independent of the execution worktree.
 * `iconSize` sets the returned mark on the shared icon scale (12 px by default).
 */
export function useSessionProjectAppearance(cwd: string, iconSize: IdentitySize = "xs") {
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
      <ProjectLogoIcon path={logo} size={iconSize} className="rounded-sm" />
    ) : (
      <ProjectMascot
        project={seed}
        color={color}
        name={resolveTabGroupMascot(key, appearance.mascots)}
        size={iconSize}
      />
    ),
  };
}

/** The rail's project icon for a path, for features that show a project beside other content. */
export function SessionProjectIcon({ cwd, size = "xs" }: { cwd: string; size?: IdentitySize }) {
  return useSessionProjectAppearance(cwd, size).icon;
}
