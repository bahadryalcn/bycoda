import { useState, useSyncExternalStore } from "react";
import { useT } from "../../../shared/i18n";
import { errorText } from "../../../shared/lib/errors";
import { prettyParent } from "../../../shared/lib/paths";
import { Disclosure } from "../../../shared/ui/Disclosure";
import { ErrorDetails } from "../../../shared/ui/ErrorDetails";
import { SearchableSelect } from "../../../shared/ui/SearchableSelect";
import { isProjectLockedIn } from "../../group-lock/public/lockState";
import { useLockSnapshot } from "../../group-lock/public/useGroupLock";
import { useProjectOptionAppearance } from "../../projects/public/ProjectOptionIcon";
import { useProjectPlaces } from "../../projects/public/projectPlaces";
import { useRecents } from "../../projects/public/recents";
import {
  JIRA_DEFAULT_PROJECTS_KEY,
  parseJiraDefaultProjects,
  saveJiraDefaultProject,
  subscribeJiraDefaultProjects,
  type JiraProject,
  type JiraBoard,
} from "../../inbox/public/jiraDefaultProjects";
import { Row, SettingsFeedback } from "../../../shared/ui/settings";

function snapshot() {
  try {
    return localStorage.getItem(JIRA_DEFAULT_PROJECTS_KEY);
  } catch {
    return "";
  }
}

/** Working-folder defaults do not change Jira visibility or grant agent permissions. */
export function JiraDefaultProjectSettings({
  projects,
  boards,
  disabled,
}: {
  projects: readonly JiraProject[];
  boards: readonly JiraBoard[];
  disabled: boolean;
}) {
  const t = useT();
  const raw = useSyncExternalStore(subscribeJiraDefaultProjects, snapshot, () => null);
  const lock = useLockSnapshot();
  const projectAppearance = useProjectOptionAppearance();
  const recents = useRecents().filter((project) => !isProjectLockedIn(lock, project.path));
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [, retry] = useState(0);
  let defaults;
  try {
    defaults = parseJiraDefaultProjects(raw);
  } catch {
    defaults = undefined;
  }
  const saved = defaults
    ? [defaults.global, ...Object.values(defaults.projects), ...Object.values(defaults.boards)]
    : [];
  const known = new Set(recents.map((project) => project.path));
  const { ordered, placeOf, grouped } = useProjectPlaces([
    ...new Set([...known, ...saved.filter((path) => path !== undefined && path !== "")]),
  ] as string[]);
  if (!defaults) {
    return (
      <SettingsFeedback
        state="error"
        action={{ label: t("Retry"), onClick: () => retry((n) => n + 1) }}
      >
        {t("Saved Jira working folders are unavailable.")}
      </SettingsFeedback>
    );
  }
  const fields = [
    {
      scope: "global" as const,
      id: "",
      label: t("Default bycoda project"),
      value: defaults.global ?? "",
      inherit: t("Use current working folder"),
    },
    ...projects.map((project) => ({
      scope: "projects" as const,
      id: project.id,
      label: `${t("Projects")} · ${project.name} (${project.key})`,
      value: defaults.projects[project.id] ?? "",
      inherit: t("Inherit default bycoda project"),
    })),
    ...boards.map((board) => ({
      scope: "boards" as const,
      id: String(board.id),
      label: `${t("Boards")} · ${board.name}`,
      value: defaults.boards[String(board.id)] ?? "",
      inherit: t("Inherit default bycoda project"),
    })),
  ];
  const folderSelect = (field: (typeof fields)[number]) => {
    const paths = ordered.filter((path) => known.has(path) || path === field.value);
    return (
      <SearchableSelect
        key={`${field.scope}:${field.id}`}
        menuWidth={420}
        hideLabel={field.scope === "global"}
        label={field.label}
        value={field.value}
        disabled={disabled}
        options={[
          { value: "", label: field.inherit },
          ...paths.map((path) => {
            // A saved folder that is locked or hidden keeps its value and never its name.
            if (isProjectLockedIn(lock, path)) return { value: path, label: t("Unavailable") };
            const title = projectAppearance.titleOf(path);
            return {
              value: path,
              label: title,
              icon: projectAppearance.iconOf(path, title),
              meta: prettyParent(path),
              ...(grouped ? { group: placeOf(path).heading } : {}),
            };
          }),
        ]}
        onChange={(path) => {
          try {
            saveJiraDefaultProject(field.scope, field.id, path);
            setError(null);
          } catch (cause) {
            setError(errorText(cause));
          }
        }}
      />
    );
  };
  const overrides = fields.slice(1);
  return (
    <>
      <Row
        label={t("Default bycoda project")}
        controlWidth="wide"
        info={t(
          "Board defaults override project and global defaults. You can change the working folder for each issue.",
        )}
        persistence={{ mode: "automatic" }}
        feedback={
          error ? (
            <SettingsFeedback
              state="error"
              extra={
                <ErrorDetails
                  title={t("The Jira working folder could not be saved.")}
                  detail={error}
                />
              }
            >
              {t("The Jira working folder could not be saved.")}
            </SettingsFeedback>
          ) : null
        }
      >
        {folderSelect(fields[0]!)}
      </Row>
      {overrides.length > 0 && (
        <div className="px-4 py-2">
          <Disclosure
            variant="row"
            summary={t("Project overrides")}
            count={overrides.filter((field) => field.value).length || undefined}
            open={expanded}
            onOpenChange={setExpanded}
          >
            {expanded && (
              <div className="jira-project-overrides">{overrides.map(folderSelect)}</div>
            )}
          </Disclosure>
        </div>
      )}
    </>
  );
}
