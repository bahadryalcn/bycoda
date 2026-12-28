import { useSyncExternalStore } from "react";
import { parseRemotePath } from "../../connections/public/remoteProjects";
import { useRemoteSessionBindings } from "../../connections/public/useRemoteSessionBinding";
import { ProjectLogoIcon } from "../../projects/public/ProjectLogoIcon";
import { ProjectMascot } from "../../projects/public/ProjectMascot";
import { railBackgroundColor, TAB_GROUP_COLORS } from "../../workspace/public/tabGroups";
import { useT } from "../../../shared/i18n";
import { Badge } from "../../../shared/ui/Badge";
import {
  loadSessionAppearance,
  sessionAppearanceColor,
  subscribeSessionAppearance,
} from "../model/sessionAppearance";

/** The look saved for a session row. A session of another computer is stored under that
 * computer's Host, whatever tab shows it here. */
export function useSessionAppearance(id: string, cwd: string) {
  const { sessionFor } = useRemoteSessionBindings();
  const hostEnvironmentId = parseRemotePath(cwd)?.environmentId;
  const sessionId = hostEnvironmentId ? (sessionFor(id) ?? id) : id;
  const value = useSyncExternalStore(
    subscribeSessionAppearance,
    () => loadSessionAppearance(sessionId, hostEnvironmentId),
    () => undefined,
  );
  const color =
    typeof value?.color === "number"
      ? TAB_GROUP_COLORS[value.color]
      : sessionAppearanceColor(value?.color);
  const background = value?.background;
  return {
    value,
    color,
    ground:
      (background && sessionAppearanceColor(background.color) && Number.isFinite(background.opacity)
        ? railBackgroundColor(background)
        : undefined) ?? (color ? `color-mix(in oklch, ${color} 18%, transparent)` : undefined),
  };
}

export function SessionAppearanceMark({
  id,
  logo,
  icon,
  color,
  active,
}: {
  id: string;
  logo?: string;
  icon?: string;
  color?: string;
  active?: boolean;
}) {
  if (logo) return <ProjectLogoIcon path={logo} className="icon-xs" imageClassName="icon-xs" />;
  if (!icon) return null;
  return (
    <ProjectMascot project={id} name={icon} color={color} active={active} className="icon-xs" />
  );
}

export function SessionAppearanceTag({ tag }: { tag: "personal" | "work" }) {
  const t = useT();
  return (
    <Badge size="xs" truncate>
      {tag === "personal" ? t("Personal") : t("Work")}
    </Badge>
  );
}
