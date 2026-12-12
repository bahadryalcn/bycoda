import { type ReactNode } from "react";
import { projectKey, projectName } from "../../../shared/lib/paths";
import {
  resolveExplicitTabGroupColor,
  resolveTabGroupLabel,
  useResolvedTabGroupLogo,
  useTabGroupColors,
  useTabGroupCustomColors,
} from "../../workspace/public/tabGroups";
import { useTabGroupLogos } from "../hooks/useTabGroupLogos";
import { useProjectLabels } from "../model/projectNames";
import { ProjectLogoIcon } from "./ProjectLogoIcon";
import { ProjectMascot } from "./ProjectMascot";

// Project rows include detailed SVG mascots, so bound their DOM sooner than ordinary pickers.
export const PROJECT_WINDOW_THRESHOLD = 24;

/** Shared project-option title and icon resolver so every project picker renders one row identity. */
export function useProjectOptionAppearance() {
  const labels = useProjectLabels();
  const logos = useTabGroupLogos();
  const colors = useTabGroupColors();
  const customColors = useTabGroupCustomColors();
  return {
    titleOf: (path: string, fallback?: string): string =>
      resolveTabGroupLabel(projectKey(path), labels, fallback ?? projectName(path)),
    iconOf: (path: string, title?: string): ReactNode => {
      const key = projectKey(path);
      const seed = title ?? resolveTabGroupLabel(key, labels, projectName(path));
      return (
        <ProjectOptionIcon
          project={key}
          seed={seed}
          logos={logos}
          color={resolveExplicitTabGroupColor(key, colors, customColors)}
        />
      );
    },
  };
}

/** Resolve the project's shipped logo only while its picker row is mounted. */
export function ProjectOptionIcon({
  project,
  seed,
  logos,
  color,
  logoClassName = "icon-md",
  mascotClassName = "icon-md",
}: {
  project: string;
  seed: string;
  logos: Record<string, string>;
  /** @deprecated Legacy prop kept optional for caller compatibility; projects use automatic monograms. */
  mascot?: string | null;
  color?: string;
  logoClassName?: string;
  mascotClassName?: string;
}) {
  const logo = useResolvedTabGroupLogo(project, logos);
  return logo ? (
    <ProjectLogoIcon path={logo} className={logoClassName} />
  ) : (
    <ProjectMascot project={seed} color={color} className={mascotClassName} />
  );
}
