import { ActionHost } from "../../../shared/ui/ActionHost";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { Text } from "../../../shared/ui/Text";
import { Button } from "../../../shared/ui/Button";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { MiddleTruncate } from "../../../shared/ui/MiddleTruncate";
import { t, useLocale } from "../../../shared/i18n";
import { projectDisplayNameFrom, useProjectLabels } from "../../projects/public/projectNames";
import { ArchivedConversations, type ArchiveConversationProps } from "./ArchivedConversations";
import { useStoredPreferenceState } from "../../../shared/hooks/useStoredPreferenceState";
import { useCallback, useContext, useDeferredValue, useMemo, useRef, useState } from "react";
import { ContinuousList } from "../../../shared/ui/ContinuousList";

import { useLockSnapshot } from "../../group-lock/hooks/useGroupLock";
import { isProjectLockedIn } from "../../group-lock/model/lockState";
import { getGroupLockView } from "../../group-lock/model/groupLock";

import { RemoveProjectDialog } from "../../projects/public/RemoveProjectDialog";

import { prettyCwd } from "../../../shared/lib/paths";
import { errorText } from "../../../shared/lib/errors";

import {
  loadRecents,
  readArchivedProjects,
  sameProjectPath,
  subscribeArchivedProjects,
  type ArchivedProject,
} from "../../projects/public/recents";

import { Group, RevealedSetting, SettingsFeedback } from "../../../shared/ui/settings";
import { TabList, TabPanel, Tabs } from "../../../shared/ui/Tabs";
import { CollectionToolbar } from "./SettingsCollection";
import "./ArchiveSettings.css";

/** Archived projects plus whether the stored list could be read at all. */
export function useArchivedProjectsRead(): {
  items: ArchivedProject[];
  unavailable: boolean;
  retry: () => void;
} {
  const [read, setRead] = useStoredPreferenceState(readArchivedProjects, subscribeArchivedProjects);
  const lock = useLockSnapshot();
  const retry = useCallback(() => setRead(readArchivedProjects()), [setRead]);
  // An archived project can still sit in a locked group.
  const items = useMemo(
    () => read.items.filter((item) => !isProjectLockedIn(lock, item.path)),
    [read, lock],
  );
  return { items, unavailable: read.state === "unavailable", retry };
}

export function useArchivedProjects(): ArchivedProject[] {
  return useArchivedProjectsRead().items;
}

export function ArchivePage({
  cwd,
  sessions,
  onOpenSession,
  onArchiveSession,
  onDeleteSession,
  onRestoreProject,
  onDeleteProject,
  sessionsStatus,
}: ArchiveConversationProps & {
  onRestoreProject?: (path: string) => void | Promise<void>;
  onDeleteProject?: (path: string) => void | Promise<void>;
}) {
  useLocale();
  const revealed = useContext(RevealedSetting);
  const {
    items: archivedProjects,
    unavailable: archivedProjectsUnavailable,
    retry: retryArchivedProjects,
  } = useArchivedProjectsRead();
  const archivedConversationCount = useMemo(
    () => sessions.filter((session) => session.archived).length,
    [sessions],
  );
  // Open on the tab that has something to restore when only conversations are archived.
  const [selection, setSelection] = useState({
    view:
      revealed === "archived-conversations" ||
      (revealed !== "archived-projects" &&
        archivedProjects.length === 0 &&
        !archivedProjectsUnavailable &&
        archivedConversationCount > 0)
        ? ("conversations" as const)
        : ("projects" as const),
    revealed,
  });
  if (selection.revealed !== revealed) {
    const view =
      revealed === "archived-conversations"
        ? "conversations"
        : revealed === "archived-projects"
          ? "projects"
          : selection.view;
    setSelection({ view, revealed });
  }
  const [deleting, setDeleting] = useState<ArchivedProject | null>(null);
  const [projectQuery, setProjectQuery] = useState("");
  const labels = useProjectLabels();
  const [pending, setPending] = useState<Record<string, boolean>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const inFlight = useRef(new Set<string>());
  // A project that left the archive closes its pending delete confirmation.
  if (deleting && !archivedProjects.some((project) => project.path === deleting.path)) {
    setDeleting(null);
  }
  const searchableProjects = useMemo(
    () =>
      archivedProjects.map((project) => {
        const label = projectDisplayNameFrom(project.path, labels);
        return { project, label, haystack: `${label} ${project.path}`.toLocaleLowerCase() };
      }),
    [archivedProjects, labels],
  );
  const query = useDeferredValue(projectQuery).trim().toLocaleLowerCase();
  const matchingProjects = useMemo(
    () =>
      query
        ? searchableProjects.filter((entry) => entry.haystack.includes(query))
        : searchableProjects,
    [searchableProjects, query],
  );
  const clearError = (key: string) =>
    setErrors((current) => {
      if (!current[key]) return current;
      const next = { ...current };
      delete next[key];
      return next;
    });

  const run = async (
    key: string,
    action: () => void | boolean | Promise<void | boolean>,
    options?: { recordError?: boolean },
  ) => {
    // Restore/delete actions for the same target must not overlap either.
    const target = key.slice(key.indexOf(":") + 1);
    if ([...inFlight.current].some((active) => active.slice(active.indexOf(":") + 1) === target)) {
      throw new Error(t("The operation did not complete. You can try again."));
    }
    inFlight.current.add(key);
    setPending((current) => ({ ...current, [key]: true }));
    if (options?.recordError !== false) setErrors((current) => ({ ...current, [key]: "" }));
    try {
      if ((await action()) === false)
        throw new Error(t("The operation did not complete. You can try again."));
    } catch (error) {
      if (options?.recordError !== false)
        setErrors((current) => ({ ...current, [key]: errorText(error) }));
      throw error;
    } finally {
      inFlight.current.delete(key);
      setPending((current) => ({ ...current, [key]: false }));
    }
  };

  const requireArchivedProject = (path: string) => {
    const current = readArchivedProjects();
    if (
      current.state !== "ready" ||
      !current.items.some((project) => sameProjectPath(project.path, path)) ||
      isProjectLockedIn(getGroupLockView().lock, path)
    ) {
      throw new Error(t("The operation did not complete. You can try again."));
    }
  };

  // The restore callback has no result, so confirm it from the stores it writes.
  const restoreProject = async (path: string) => {
    requireArchivedProject(path);
    await onRestoreProject?.(path);
    const archivedNow = readArchivedProjects();
    const stillArchived =
      archivedNow.state === "unavailable" ||
      archivedNow.items.some((item) => sameProjectPath(item.path, path));
    const onRail = loadRecents().some((item) => sameProjectPath(item.path, path));
    if (stillArchived || !onRail) {
      throw new Error(t("The project could not be restored. It may still be archived."));
    }
  };

  return (
    <div className="archive-settings settings-topics">
      <Tabs
        value={selection.view}
        onValueChange={(view) =>
          setSelection({ view: view as "projects" | "conversations", revealed })
        }
        id="archive-tabs"
      >
        <TabList
          label={t("Archive")}
          items={[
            {
              value: "projects",
              label: t("Projects"),
              count: archivedProjects.length || null,
              countLabel: t("Archived projects"),
            },
            {
              value: "conversations",
              label: t("Conversations"),
              count: archivedConversationCount || null,
              countLabel: t("Archived conversations"),
            },
          ]}
        />
        <TabPanel value="projects" keepMounted>
          <Group id="archived-projects" title={null}>
            {archivedProjectsUnavailable ? (
              <SettingsFeedback
                state="error"
                action={{ label: t("Retry"), onClick: retryArchivedProjects }}
              >
                {t("Archived projects could not be read. Saved data was left unchanged.")}
              </SettingsFeedback>
            ) : archivedProjects.length === 0 ? (
              <SettingsFeedback state="empty" presentation="inset">
                {t("No archived projects.")}
              </SettingsFeedback>
            ) : (
              <div className="settings-collection">
                <CollectionToolbar
                  label={t("Search archived projects")}
                  query={projectQuery}
                  onQueryChange={setProjectQuery}
                  count={t("Showing {p0} of {p1} archived projects", {
                    p0: matchingProjects.length,
                    p1: archivedProjects.length,
                  })}
                />
                {matchingProjects.length === 0 ? (
                  <EmptyState
                    size="inline"
                    kind="filtered"
                    className="settings-collection-empty"
                    descriptionText={{ size: "caption", tone: "secondary", leading: "normal" }}
                    description={t("No matching archived projects.")}
                    resetLabel={t("Clear search")}
                    onReset={() => setProjectQuery("")}
                  />
                ) : (
                  <ContinuousList
                    rowAppearance="settings"
                    gutter="stable"
                    className="archive-settings-list"
                    label={t("Archived projects")}
                    items={matchingProjects}
                    itemKey={({ project }) => project.path}
                    stateKey="archive-projects"
                    requiredKey={deleting?.path}
                    estimateSize={52}
                    renderItem={({ project, label }) => (
                      <ActionHost
                        {...surfaceAttributes({ radius: "none" }, "settings-collection-row")}
                      >
                        <div className="settings-collection-main">
                          <Text
                            as="p"
                            size="secondary"
                            tone="primary"
                            weight="medium"
                            leading="normal"
                            truncate
                            className="settings-collection-title"
                          >
                            {label}
                          </Text>
                          <MiddleTruncate
                            size="caption"
                            tone="secondary"
                            className="settings-collection-meta"
                          >
                            {prettyCwd(project.path)}
                          </MiddleTruncate>
                        </div>
                        <div className="settings-collection-actions">
                          {onRestoreProject ? (
                            <Button
                              className="shrink-0"
                              loading={!!pending[`restore:${project.path}`]}
                              onClick={() =>
                                void run(`restore:${project.path}`, () =>
                                  restoreProject(project.path),
                                ).catch(() => {})
                              }
                            >
                              {t("Restore")}
                            </Button>
                          ) : null}
                          {onDeleteProject ? (
                            <Button
                              className="shrink-0"
                              tone="danger"
                              disabled={!!pending[`restore:${project.path}`]}
                              disabledReason={t("Wait for the current operation to finish")}
                              onClick={() => setDeleting(project)}
                            >
                              {t("Delete")}
                            </Button>
                          ) : null}
                        </div>
                        {errors[`restore:${project.path}`] ? (
                          <div className="settings-collection-feedback">
                            <SettingsFeedback
                              state="error"
                              details={errors[`restore:${project.path}`]}
                              action={{
                                label: t("Retry"),
                                onClick: () =>
                                  void run(`restore:${project.path}`, () =>
                                    restoreProject(project.path),
                                  ).catch(() => {}),
                              }}
                              onDismiss={() => clearError(`restore:${project.path}`)}
                            >
                              {t("The project could not be restored.")}
                            </SettingsFeedback>
                          </div>
                        ) : null}
                      </ActionHost>
                    )}
                  />
                )}
              </div>
            )}
          </Group>
        </TabPanel>

        <TabPanel value="conversations" keepMounted>
          <ArchivedConversations
            cwd={cwd}
            sessions={sessions}
            sessionsStatus={sessionsStatus}
            onOpenSession={onOpenSession}
            onArchiveSession={onArchiveSession}
            onDeleteSession={onDeleteSession}
            run={run}
            clearError={clearError}
            pending={pending}
            errors={errors}
          />
        </TabPanel>
      </Tabs>

      {deleting && archivedProjects.some((project) => project.path === deleting.path) ? (
        <RemoveProjectDialog
          name={projectDisplayNameFrom(deleting.path, labels)}
          path={deleting.path}
          onCancel={() => setDeleting(null)}
          onConfirm={async () => {
            if (!onDeleteProject) {
              throw new Error(t("The operation did not complete. You can try again."));
            }
            requireArchivedProject(deleting.path);
            await onDeleteProject?.(deleting.path);
            setDeleting(null);
          }}
        />
      ) : null}
    </div>
  );
}
