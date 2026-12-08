import { useResolvedTabGroupLogo } from "../../workspace/public/tabGroups";
import { ProjectLogoIcon } from "./ProjectLogoIcon";
import { ProjectMascot } from "./ProjectMascot";

// Project rows include detailed SVG mascots, so bound their DOM sooner than ordinary pickers.
export const PROJECT_WINDOW_THRESHOLD = 24;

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
