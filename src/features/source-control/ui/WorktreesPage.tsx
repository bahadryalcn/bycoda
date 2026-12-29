import { describeLocalError, presentRemoteError } from "../../connections/public/remoteFailure";
import { LoadingText } from "../../../shared/ui/LoadingText";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { Text } from "../../../shared/ui/Text";
import { Button } from "../../../shared/ui/Button";
import styles from "./WorktreesPage.module.css";
import { t, useLocale } from "../../../shared/i18n/git";
import { useMemo, useRef, useState } from "react";
import { useRemoteSupports } from "../../connections/public/remoteCapabilities";
import { CreateWorktreeDialog } from "./CreateWorktreeDialog";
import { WorktreeRow } from "./WorktreeRow";
import { DeleteWorktreeDialog } from "./DeleteWorktreeDialog";
import { SearchableProjectPicker } from "../../projects/public/SearchableProjectPicker";
import { Group, SettingsFeedback } from "../../../shared/ui/settings";
import { ErrorDetails } from "../../../shared/ui/ErrorDetails";
import { Plus, RefreshCw } from "../../../shared/ui/icons";
import { revealPath } from "../../../platform/tauri/fs";
import { useProjectWorktrees } from "../hooks/useProjectWorktrees";
import { isEqualOrInside, pathKey, projectName, readablePath } from "../../../shared/lib/paths";
import { REMOTE_PATH_PREFIX } from "../../../shared/lib/remotePaths";
import { MachineUnavailable } from "../../connections/public/MachineUnavailable";
import {
  machineHidesView,
  useMachineAvailability,
} from "../../connections/public/machineAvailability";
import { isProjectLockedIn } from "../../group-lock/public/lockState";
import { useLockSnapshot } from "../../group-lock/public/useGroupLock";
import { loadArchivedProjects, type RecentProject } from "../../projects/public/recents";

import type { Session } from "../../sessions";
import {
  checkWorktreeRemoval,
  worktreeSessionIds,
  type RemoveWorktree,
  type Worktree,
} from "../model/worktrees";
import {
  checkRemoteWorktreeRemoval,
  remoteWorktreeRemovalBlockers,
  removeRemoteWorktree,
  reviewRemoteWorktreeRemoval,
  REMOTE_WORKTREE_REMOVAL,
  type RemoteWorktreeRemovalReview,
} from "../model/remoteWorktrees";
import { WorkspacePolicySettings } from "../../workspaces/ui/WorkspacePolicySettings";
import type { ManagedWorkspace } from "../../workspaces/model/contracts";
import {
  isBackgroundRemoval,
  runBackgroundRemoval,
  useBackgroundRemovals,
} from "../../workspaces/public/backgroundRemoval";

export function WorktreesPage({
  cwd,
  recents = [],
  liveSessions = [],
  onRemove,
  onCheckRemove = checkWorktreeRemoval,
  onDeleteSessions,
  boundary = false,
}: {
  /** Show the project picker as a settings group in Source Control. */
  boundary?: boolean;
  cwd: string;
  recents?: RecentProject[];
  liveSessions?: Session[];
  onRemove: RemoveWorktree;
  onCheckRemove?: RemoveWorktree;
  onDeleteSessions?: (sessionIds: readonly string[]) => Promise<boolean>;
}) {
  useLocale();
  const lock = useLockSnapshot();
  const projects = useMemo(() => {
    const choices: RecentProject[] = [];
    const seen = new Set<string>();
    const add = (choice: RecentProject) => {
      if (!choice.path || choice.path === "~") return;
      const key = pathKey(choice.path);
      if (seen.has(key)) return;
      seen.add(key);
      choices.push(choice);
    };
    add({ path: cwd, openedAt: Number.MAX_SAFE_INTEGER });
    recents.forEach(add);
    loadArchivedProjects().forEach((item) => add({ path: item.path, openedAt: item.archivedAt }));
    // Locked and hidden groups keep their projects out of every list, archived ones too.
    return choices.filter((choice) => !isProjectLockedIn(lock, choice.path));
  }, [cwd, recents, lock]);
  const [project, setProject] = useState(cwd === "~" ? (projects[0]?.path ?? "") : cwd);
  const { data, error: loadError, refresh } = useProjectWorktrees(project);
  const availability = useMachineAvailability(project);
  const machineHidden = machineHidesView(availability, !!data);
  const rawWorktrees = data?.worktrees.filter((tree) => !tree.isMain) ?? [];
  const [error, setError] = useState<{ title: string; details: string }>();
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState<Worktree>();
  // A project locked or hidden while it is shown leaves the page with everything open for it.
  if (project && isProjectLockedIn(lock, project)) {
    setProject(projects[0]?.path ?? "");
    setCreating(false);
    setDeleting(undefined);
  }
  const [remoteReview, setRemoteReview] = useState<{
    project: string;
    tree: Worktree;
    review: RemoteWorktreeRemovalReview;
  }>();
  const [reviewingPath, setReviewingPath] = useState<string>();
  const reviewRequest = useRef<object | undefined>(undefined);
  const [refreshing, setRefreshing] = useState(false);
  const removals = useBackgroundRemovals();
  const [revealFailure, setRevealFailure] = useState<{
    path: string;
    cause: string;
  }>();
  const remoteProject = project.startsWith(REMOTE_PATH_PREFIX);
  const remoteRemovalSupport = useRemoteSupports(project, REMOTE_WORKTREE_REMOVAL);
  const remoteRemovalPending = remoteProject && remoteRemovalSupport === undefined;
  const remoteRemovalUnsupported = remoteProject && remoteRemovalSupport === false;
  const remoteUpdateNotice = t(
    "Update bycoda Host in Settings → Devices & sharing to use this on projects on another machine.",
  );
  const [managedWorkspaces, setManagedWorkspaces] = useState<ManagedWorkspace[] | null>(null);
  const [managedStatus, setManagedStatus] = useState<"loading" | "failed" | "ready">("loading");
  const managedPaths = new Set(managedWorkspaces?.map((workspace) => pathKey(workspace.path)));
  const worktrees = rawWorktrees.filter((tree) => !managedPaths.has(pathKey(tree.path)));
  const revealWorktree = (path: string) => {
    setRevealFailure(undefined);
    void revealPath(path).catch((failure) =>
      setRevealFailure({ path, cause: presentRemoteError(failure, { explicit: true }) }),
    );
  };
  const renderHeader = (
    refreshManaged: () => Promise<void>,
    managedBusy: boolean,
    managedDisabled: boolean,
  ) => (
    <Group title={boundary ? t("Project") : null} layout="full">
      <header className={styles.header}>
        <div className={styles.toolbar}>
          <SearchableProjectPicker
            cwd={project || "~"}
            recents={projects}
            needsMachine
            className="w-fit max-w-full shrink-0"
            buttonClassName="max-w-full gap-2"
            onSelectProject={(path) => {
              setProject(path);
              setError(undefined);
              setDeleting(undefined);
              setRemoteReview(undefined);
              reviewRequest.current = undefined;
              setReviewingPath(undefined);
              setRevealFailure(undefined);
              setManagedWorkspaces(null);
              setManagedStatus("loading");
            }}
          />
          <div className={styles.actions}>
            {!machineHidden && (
              <>
                <Button
                  size="sm"
                  variant="secondary"
                  motion="none"
                  type="button"
                  disabled={!data}
                  disabledReason={
                    !project
                      ? t("Open a project first.")
                      : !data && !loadError
                        ? t("Loading worktrees…")
                        : !data && loadError
                          ? t("Worktree creation is unavailable until Refresh succeeds.")
                          : undefined
                  }
                  onClick={() => setCreating(true)}
                  startIcon={<Plus className="icon-sm" strokeWidth={1.5} />}
                >
                  {t("Create worktree")}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  motion="none"
                  type="button"
                  iconOnly
                  label={t("Refresh worktrees")}
                  disabled={
                    !project ||
                    managedDisabled ||
                    (!data && !loadError) ||
                    managedStatus === "loading"
                  }
                  disabledReason={
                    !project
                      ? t("Open a project first.")
                      : managedDisabled || (!data && !loadError) || managedStatus === "loading"
                        ? t("Wait for the current operation to finish")
                        : undefined
                  }
                  loading={
                    (refreshing || managedBusy) && Boolean(data) && managedStatus !== "loading"
                  }
                  loadingLabel={t("Refreshing…")}
                  onClick={async () => {
                    setRefreshing(true);
                    try {
                      await Promise.all([refresh(), refreshManaged()]);
                    } finally {
                      setRefreshing(false);
                    }
                  }}
                >
                  <RefreshCw className="icon-sm" strokeWidth={1.5} />
                </Button>
              </>
            )}
          </div>
        </div>
        {data && !machineHidden && (
          <Text
            as="p"
            size="caption"
            tone="muted"
            leading="inherit"
            id="setting-worktree-location"
            data-setting-id="worktree-location"
            className={styles.location}
          >
            {t("New worktrees are created in {p0}", { p0: readablePath(data.defaultRoot) })}
          </Text>
        )}
        {remoteRemovalUnsupported && !machineHidden && (
          <Text as="p" size="caption" tone="muted" leading="inherit">
            {remoteUpdateNotice}
          </Text>
        )}
      </header>
    </Group>
  );
  return (
    <div
      data-setting-id="project-worktrees"
      id="setting-project-worktrees"
      className={`${styles.page} settings-topics`}
    >
      {machineHidden ? (
        <>
          {renderHeader(async () => {}, false, true)}
          <MachineUnavailable key={project} cwd={project} size="panel" />
        </>
      ) : (
        <WorkspacePolicySettings
          key={project}
          cwd={project}
          onInventory={(inventory) => {
            setManagedStatus(inventory.status);
            if (inventory.status === "ready") setManagedWorkspaces(inventory.workspaces);
          }}
          renderHeader={renderHeader}
          liveSessions={liveSessions}
          hasAnyWorktrees={worktrees.length > 0 || Boolean(loadError) || (!data && !loadError)}
          unmanagedCount={worktrees.length}
          hasWorktreeMatches={(query) =>
            !data ||
            managedStatus !== "ready" ||
            !!error ||
            !!loadError ||
            worktrees.some((tree) =>
              `${tree.path} ${tree.branch ?? tree.head}`
                .toLocaleLowerCase()
                .includes(query.trim().toLocaleLowerCase()),
            ) ||
            !query.trim()
          }
          renderWorktrees={(query) => (
            <>
              {error && (
                <SettingsFeedback
                  state="error"
                  extra={error.details ? <ErrorDetails detail={error.details} /> : undefined}
                  onDismiss={() => setError(undefined)}
                >
                  {error.title}
                </SettingsFeedback>
              )}
              {loadError && (
                <SettingsFeedback state="error" extra={<ErrorDetails detail={loadError} />}>
                  {data
                    ? t("Couldn’t refresh {p0}. Showing last loaded data.", { p0: t("Worktrees") })
                    : t("Couldn’t load worktrees")}
                </SettingsFeedback>
              )}
              {(!data && !loadError) || managedStatus === "loading" ? (
                <LoadingText delay={false} inset="row">
                  {!data && !loadError ? t("Loading worktrees…") : t("Loading managed workspaces…")}
                </LoadingText>
              ) : null}
              {data &&
                managedStatus === "ready" &&
                !worktrees.length &&
                !managedWorkspaces?.some((item) => item.directoryState !== "removed") && (
                  <EmptyState
                    size="inline"
                    inset="row"
                    description={t(
                      "Create a worktree to work on another branch in a separate folder.",
                    )}
                  />
                )}
              {worktrees
                .filter((tree) =>
                  `${tree.path} ${tree.branch ?? tree.head}`
                    .toLocaleLowerCase()
                    .includes(query.trim().toLocaleLowerCase()),
                )
                .map((tree) => {
                  const count = worktreeSessionIds(tree, liveSessions).length;
                  const folderName = projectName(tree.path);
                  const identityHint =
                    liveSessions.find((session) =>
                      worktreeSessionIds(tree, liveSessions).includes(session.id),
                    )?.title ||
                    tree.branch ||
                    folderName;
                  const blocked = tree.locked
                    ? t("Unlock this worktree in Git first")
                    : !tree.branch
                      ? t("Create a branch before deleting this detached worktree")
                      : undefined;
                  const warning =
                    blocked ??
                    (loadError ? t("Deletion is unavailable until Refresh succeeds.") : undefined);
                  const deleteDisabledReason =
                    warning ??
                    (remoteProject
                      ? remoteRemovalPending
                        ? t("Checking worktree removal…")
                        : remoteRemovalUnsupported
                          ? remoteUpdateNotice
                          : reviewingPath === tree.path
                            ? t("Checking worktree removal…")
                            : undefined
                      : managedStatus === "loading"
                        ? t("Wait for managed workspaces to load.")
                        : managedStatus === "failed"
                          ? t("Deletion is unavailable until Refresh succeeds.")
                          : undefined);
                  return (
                    <WorktreeRow
                      key={tree.path}
                      tree={tree}
                      selected={pathKey(tree.path) === pathKey(project)}
                      sessionCount={count}
                      identityHint={identityHint}
                      warning={warning}
                      revealError={
                        revealFailure?.path === tree.path
                          ? t("Couldn't reveal this folder: {p0}", { p0: revealFailure.cause })
                          : undefined
                      }
                      deleteDisabledReason={deleteDisabledReason}
                      removing={isBackgroundRemoval(removals, tree.path)}
                      onReveal={() => revealWorktree(tree.path)}
                      onDelete={() => {
                        setError(undefined);
                        if (!remoteProject) {
                          if (managedStatus !== "ready") return;
                          setDeleting(tree);
                          return;
                        }
                        const request = {};
                        reviewRequest.current = request;
                        setReviewingPath(tree.path);
                        void reviewRemoteWorktreeRemoval(project, tree.path)
                          .then(
                            (review) => {
                              if (reviewRequest.current !== request) return;
                              // The Host refuses these removals for a remote client, so say why
                              // now instead of offering a delete that can only fail.
                              const reasons = remoteWorktreeRemovalBlockers(review);
                              if (reasons.length) {
                                // The reasons are what makes removal possible, so they are the
                                // message itself, not technical details behind a toggle.
                                setError({
                                  title: t("This worktree can’t be removed yet. {p0}", {
                                    p0: reasons.join(" "),
                                  }),
                                  details: "",
                                });
                                return;
                              }
                              setRemoteReview({
                                project,
                                review,
                                tree: {
                                  ...tree,
                                  branch: review.branch,
                                  head: review.head,
                                  dirty: !!review.status,
                                  unpushed: review.unpushed,
                                },
                              });
                            },
                            (failure) => {
                              if (reviewRequest.current === request)
                                setError({
                                  title: t("Couldn’t review the worktree for removal"),
                                  details: presentRemoteError(failure, { explicit: true }),
                                });
                            },
                          )
                          .finally(() => {
                            if (reviewRequest.current === request) setReviewingPath(undefined);
                          });
                      }}
                    />
                  );
                })}
            </>
          )}
        />
      )}
      {creating && (
        <CreateWorktreeDialog
          cwd={project}
          baseCwd={project}
          defaultRoot={data?.defaultRoot}
          onCreated={() => {
            setCreating(false);
            refresh();
          }}
          onCancel={() => setCreating(false)}
        />
      )}
      {remoteReview?.project === project && (
        <DeleteWorktreeDialog
          cwd={project}
          tree={remoteReview.tree}
          sessionCount={remoteReview.review.sessionIds.length}
          ignoredEntryCount={remoteReview.review.ignoredEntryCount}
          ignoredEntryPaths={remoteReview.review.ignoredEntryPaths}
          onRemove={async (cwd, path, force, deleteSessions, deleteBranch) => {
            checkRemoteWorktreeRemoval(remoteReview.review);
            try {
              const removed = await removeRemoteWorktree(
                cwd,
                path,
                remoteReview.review,
                force && !!(remoteReview.review.status || remoteReview.review.ignoredEntryCount),
                !deleteSessions,
                deleteBranch,
              );
              if (removed.branchNotice)
                setError({
                  title: t("The worktree was removed, but its branch was kept."),
                  details: removed.branchNotice,
                });
            } finally {
              await refresh();
            }
          }}
          onClose={() => setRemoteReview(undefined)}
          onDeleted={() => {
            setRemoteReview(undefined);
            if (isEqualOrInside(project, remoteReview.tree.path)) {
              const main = data?.worktrees.find((item) => item.isMain);
              if (main) setProject(main.path);
            }
          }}
        />
      )}
      {deleting && (
        <DeleteWorktreeDialog
          cwd={project}
          tree={deleting}
          sessionCount={worktreeSessionIds(deleting, liveSessions).length}
          onRemove={async (cwd, path, force, deleteSessions, deleteBranch) => {
            if (managedStatus !== "ready") {
              throw new Error(t("Deletion is unavailable until Refresh succeeds."));
            }
            if (managedPaths.has(pathKey(path))) throw new Error(t("This is a managed workspace."));
            // Check predictable blockers before the dialog closes; nothing is destroyed yet.
            await onCheckRemove(cwd, path, force);
            const tree = deleting;
            const sessionIds = worktreeSessionIds(tree, liveSessions);
            void runBackgroundRemoval(path, tree.branch ?? projectName(path), async () => {
              let sessionsDeleted = false;
              try {
                if (sessionIds.length && deleteSessions) {
                  if (!onDeleteSessions) {
                    throw new Error(
                      t("Sessions still use this worktree and could not be deleted."),
                    );
                  }
                  if (!(await onDeleteSessions(sessionIds))) {
                    throw new Error(
                      t("Some sessions could not be deleted, so the worktree was kept."),
                    );
                  }
                  sessionsDeleted = true;
                }
                const removed = deleteBranch
                  ? await onRemove(cwd, path, force, !deleteSessions, undefined, true)
                  : await onRemove(cwd, path, force, !deleteSessions);
                if (removed?.branchNotice)
                  setError({
                    title: t("The worktree was removed, but its branch was kept."),
                    details: removed.branchNotice,
                  });
                if (isEqualOrInside(project, path)) {
                  const main = data?.worktrees.find((item) => item.isMain);
                  if (main) setProject(main.path);
                }
              } catch (error) {
                // The cause keeps the redaction and `Error:` stripping of describeLocalError.
                const failure = sessionsDeleted
                  ? new Error(
                      describeLocalError(
                        error,
                        t("The sessions were deleted, but the worktree was kept."),
                      ),
                    )
                  : error;
                setError({
                  title: t("Couldn’t delete this worktree"),
                  details: presentRemoteError(failure, { explicit: true }),
                });
                throw failure;
              } finally {
                // The row stays blocked until a fresh listing replaces its saved session IDs.
                await refresh().catch(() => false);
              }
            });
          }}
          onClose={() => setDeleting(undefined)}
          onDeleted={() => setDeleting(undefined)}
        />
      )}
    </div>
  );
}
