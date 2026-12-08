import type { ReactNode } from "react";
import { projectDisplayNameFrom, useProjectLabels } from "../../../projects/public/projectNames";
import { useTabGroupLogos } from "../../../projects/public/useTabGroupLogos";
import { ProjectOptionIcon } from "../../../projects/public/ProjectOptionIcon";
import {
  resolveExplicitTabGroupColor,
  useTabGroupColors,
  useTabGroupCustomColors,
} from "../../../workspace/public/tabGroups";
import { projectKey } from "../../../../shared/lib/paths";

/** Project icon and display name for a path, as the project picker and the work list show them. */
export function useVoiceProjectIdentity(): {
  icon: (path: string) => ReactNode;
  name: (path: string) => string;
} {
  const labels = useProjectLabels();
  const logos = useTabGroupLogos();
  const colors = useTabGroupColors();
  const customColors = useTabGroupCustomColors();
  return {
    name: (path) => projectDisplayNameFrom(path, labels),
    icon: (path) => {
      const displayName = projectDisplayNameFrom(path, labels);
      const key = projectKey(path);
      return (
        <ProjectOptionIcon
          project={key}
          seed={displayName}
          logos={logos}
          color={resolveExplicitTabGroupColor(key, colors, customColors)}
        />
      );
    },
  };
}
