import type { ReactNode } from "react";
import { projectDisplayNameFrom, useProjectLabels } from "../../../projects/public/projectNames";
import { useTabGroupLogos } from "../../../projects/public/useTabGroupLogos";
import { ProjectOptionIcon } from "../../../projects/public/ProjectOptionIcon";
import {
  resolveTabGroupColor,
  resolveTabGroupMascot,
  useTabGroupColors,
  useTabGroupCustomColors,
  useTabGroupMascots,
} from "../../../workspace/public/tabGroups";
import { projectKey, projectName } from "../../../../shared/lib/paths";

/** Project icon and display name for a path, as the project picker and the work list show them. */
export function useVoiceProjectIdentity(): {
  icon: (path: string) => ReactNode;
  name: (path: string) => string;
} {
  const labels = useProjectLabels();
  const logos = useTabGroupLogos();
  const colors = useTabGroupColors();
  const customColors = useTabGroupCustomColors();
  const mascots = useTabGroupMascots();
  return {
    name: (path) => projectDisplayNameFrom(path, labels),
    icon: (path) => {
      const seed = projectName(path);
      const key = projectKey(path);
      return (
        <ProjectOptionIcon
          project={key}
          seed={seed}
          logos={logos}
          mascot={resolveTabGroupMascot(key, mascots)}
          color={resolveTabGroupColor(key, colors, customColors, seed)}
        />
      );
    },
  };
}
