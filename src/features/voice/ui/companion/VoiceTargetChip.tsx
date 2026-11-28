import { t, useLocale } from "../../../../shared/i18n";
import { Text } from "../../../../shared/ui/Text";
import { voiceWorkSessionTitle } from "../../model/voiceWorkGroups";
import { useVoiceProjectIdentity } from "./useVoiceProjectIcon";

/**
 * Where voice acts, always visible in the header: the project (icon and name) and, in project
 * scope, the session; in the all-projects scope, where new work goes or that the project is asked.
 */
export function VoiceTargetChip({
  projectPath,
  sessionTitle,
  allProjects,
}: {
  projectPath?: string;
  sessionTitle?: string;
  allProjects: boolean;
}) {
  useLocale();
  const { icon, name } = useVoiceProjectIdentity();
  if (allProjects && !projectPath)
    return (
      <span data-voice-target="" className="flex min-w-0">
        <Text size="caption" tone="secondary" leading="snug" truncate>
          {t("Project will be asked")}
        </Text>
      </span>
    );
  if (!projectPath) return null;
  const session = sessionTitle ? voiceWorkSessionTitle(sessionTitle).label : "";
  return (
    <span data-voice-target={projectPath} className="flex min-w-0 items-center gap-1.5">
      <span className="flex shrink-0 items-center">{icon(projectPath)}</span>
      {allProjects ? (
        <Text size="caption" tone="secondary" leading="snug" truncate>
          {t("New work: {p1}", { p1: name(projectPath) })}
        </Text>
      ) : (
        <>
          <Text size="caption" tone="primary" weight="medium" leading="snug" truncate>
            {name(projectPath)}
          </Text>
          {session ? (
            <Text size="caption" tone="secondary" leading="snug" truncate>
              {session}
            </Text>
          ) : null}
        </>
      )}
    </span>
  );
}
