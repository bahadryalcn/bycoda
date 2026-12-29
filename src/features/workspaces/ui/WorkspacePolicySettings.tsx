import { surfaceAttributes } from "../../../shared/ui/Surface";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { ScrollArea } from "../../../shared/ui/ScrollArea";
import { Text } from "../../../shared/ui/Text";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { t, useLocale } from "../../../shared/i18n";
import { WorkspacePolicyEditor } from "./WorkspacePolicyEditor";
import styles from "./WorkspacePolicySettings.module.css";
import {
  workspacePolicyDiskErrors,
  lifecycleLabel,
  matchesRosterFilter,
  workspaceRemovalAction,
  workspaceRosterFacts,
  type RosterFilter,
} from "../model/workspacePresentation";
import { Button } from "../../../shared/ui/Button";
import { Heading } from "../../../shared/ui/Heading";
import { WorkspaceManagedRow } from "./WorkspaceManagedRow";
import { WorkspaceStorageSummary } from "./WorkspaceStorageSummary";
import { WorkspaceRosterFilter } from "./WorkspaceRosterFilter";
import { revealPath } from "../../../platform/tauri/fs";
import type { Session } from "../../sessions/model/session";
import { WorkspaceDirectoryRemoval } from "./WorkspaceDirectoryRemoval";
import { WorkspaceReview } from "./WorkspaceReview";
import { InlineMessage } from "../../../shared/ui/InlineError";
import { SettingsFeedback } from "../../../shared/ui/settings";
import { ErrorDetails } from "../../../shared/ui/ErrorDetails";
import { CollectionToolbar } from "../../settings/ui/SettingsCollection";
import type {
  ManagedWorkspace,
  WorkspacePolicy,
  WorkspacePolicyOverride,
  WorkspaceRpcResponse,
  WorkspaceStorageStatus,
} from "../model/contracts";
import {
  getWorkspaceCapabilities,
  resolveWorkspaceContext,
  workspaceRequest,
} from "../model/workspaceClient";
import { setWorkspacePinned, WORKSPACE_PINNING_CAPABILITY } from "../model/workspacePinning";
import { isBackgroundRemoval } from "../model/backgroundRemoval";
import {
  describeRemoteError,
  presentRemoteError,
  type RemoteErrorView,
} from "../../connections/public/remoteFailure";
import { useBackgroundRemovals } from "../hooks/useBackgroundRemovals";

type Stage = "inventory" | "policy" | "storage";
const samePolicy = (a: WorkspacePolicy, b: WorkspacePolicy) =>
  JSON.stringify(a) === JSON.stringify(b);
export {
  workspacePolicyDiskErrors,
  workspaceStorageSize,
  type PolicyDiskErrors,
} from "../model/workspacePresentation";

/** Policy lives on the execution Host. No local preference can authorize cleanup. */
export function WorkspacePolicySettings({
  cwd,
  environmentId,
  onInventory,
  renderWorktrees,
  hasWorktreeMatches,
  hasAnyWorktrees,
  unmanagedCount,
  liveSessions = [],
  renderHeader,
}: {
  renderHeader?: (refresh: () => Promise<void>, busy: boolean, disabled: boolean) => ReactNode;
  hasWorktreeMatches?: (query: string) => boolean;
  /** Whether unmanaged worktrees exist (hides search/empty shell when both lists are empty or failed). */
  hasAnyWorktrees?: boolean;
  /** Unmanaged worktrees listed after the managed ones, for the heading count. */
  unmanagedCount?: number;
  renderWorktrees?: (query: string) => ReactNode;
  liveSessions?: Session[];
  cwd: string;
  environmentId?: string;
  onInventory?: (
    inventory:
      | { status: "loading" | "failed" }
      | { status: "ready"; workspaces: ManagedWorkspace[] },
  ) => void;
}) {
  useLocale();
  const [capabilities, setCapabilities] = useState<string[]>();
  const [policy, setPolicy] = useState<WorkspaceRpcResponse<"projects.workspacePolicy.get">>();
  const [draft, setDraft] = useState<WorkspacePolicy>();
  const [storage, setStorage] = useState<WorkspaceStorageStatus>();
  const [workspaces, setWorkspaces] = useState<ManagedWorkspace[]>([]);
  const [inventoryLoaded, setInventoryLoaded] = useState(false);
  const [loading, setLoading] = useState(false);
  /** Per-section read outcome: a failed stage keeps its last good data and says so. */
  const [stageError, setStageError] = useState<Partial<Record<Stage, RemoteErrorView>>>({});
  const [stageBusy, setStageBusy] = useState<Partial<Record<Stage, boolean>>>({});
  /** Host policy changed while the draft held unsaved edits. */
  const [policyConflict, setPolicyConflict] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string>();
  const [saveError, setSaveError] = useState<string>();
  const [cleanup, setCleanup] = useState<ManagedWorkspace>();
  const [cleanupMode, setCleanupMode] = useState({
    closeFirst: false,
    missing: false,
  });
  const [review, setReview] = useState<ManagedWorkspace>();
  const [pinning, setPinning] = useState<string>();
  const [pinError, setPinError] = useState<{ id: string; message: string }>();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<RosterFilter>("all");
  const [revealError, setRevealError] = useState<string>();
  const backgroundRemovals = useBackgroundRemovals();
  const workspaceTitle = (workspace: ManagedWorkspace) =>
    (workspace.owner.kind === "session" &&
      liveSessions.find((session) => session.id === workspace.owner.id)?.title) ||
    workspace.branchRef.replace(/^refs\/heads\//, "");
  const removing = !!cleanup;
  const epoch = useRef(0);
  const saveAttempt = useRef<{ fingerprint: string; key: string } | undefined>(undefined);
  const resolvedContext = useRef<
    | {
        cwd: string;
        projectId: string;
        environmentId: string;
        machineId?: string;
      }
    | undefined
  >(undefined);
  const capabilitiesRef = useRef<string[] | undefined>(undefined);
  const policyRef = useRef<WorkspaceRpcResponse<"projects.workspacePolicy.get"> | undefined>(
    undefined,
  );
  const draftRef = useRef<WorkspacePolicy | undefined>(undefined);
  const inventoryCallback = useRef(onInventory);
  const inventoryRead = useRef(0);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- syncs in-flight async inventory reads with the latest parent callback ref
  useEffect(() => {
    inventoryCallback.current = onInventory;
  }, [onInventory]);
  const scope = useCallback(
    () => resolvedContext.current ?? { cwd, environmentId },
    [cwd, environmentId],
  );
  const commitPolicy = (next: WorkspaceRpcResponse<"projects.workspacePolicy.get"> | undefined) => {
    policyRef.current = next;
    setPolicy(next);
  };
  const commitDraft = (next: WorkspacePolicy | undefined) => {
    draftRef.current = next;
    setDraft(next);
  };
  /** Takes a freshly read Host policy without discarding unsaved edits. */
  const adoptPolicy = (next: WorkspaceRpcResponse<"projects.workspacePolicy.get">) => {
    const previous = policyRef.current;
    const editing = draftRef.current;
    const hasEdits = !!previous && !!editing && !samePolicy(previous.resolved.policy, editing);
    commitPolicy(next);
    if (!hasEdits) {
      commitDraft(next.resolved.policy);
      setPolicyConflict(false);
    } else if (
      previous &&
      (next.revision !== previous.revision ||
        !samePolicy(next.resolved.policy, previous.resolved.policy))
    ) {
      setPolicyConflict(true);
    }
  };
  const runStage = useCallback(
    async (stage: Stage, requestEpoch: number) => {
      const context = resolvedContext.current;
      const caps = capabilitiesRef.current;
      if (!context || !caps || epoch.current !== requestEpoch) return;
      const args = {
        projectId: context.projectId,
        environmentId: context.environmentId,
      };
      const read = stage === "inventory" ? ++inventoryRead.current : undefined;
      const isCurrent = () =>
        epoch.current === requestEpoch && (read === undefined || read === inventoryRead.current);
      setStageBusy((busy) => ({ ...busy, [stage]: true }));
      if (read !== undefined) inventoryCallback.current?.({ status: "loading" });
      try {
        if (stage === "inventory") {
          const inventory = caps.includes("workspaces.managed.v1")
            ? await workspaceRequest("workspaces.list", args, scope())
            : [];
          if (!isCurrent()) return;
          setWorkspaces(inventory);
          setInventoryLoaded(true);
          inventoryCallback.current?.({ status: "ready", workspaces: inventory });
        } else if (stage === "policy") {
          if (!caps.includes("workspaces.policy.v1")) return;
          const next = await workspaceRequest("projects.workspacePolicy.get", args, scope());
          if (epoch.current !== requestEpoch) return;
          adoptPolicy(next);
        } else {
          if (!caps.includes("workspaces.lifecycle.v1")) return;
          const next = await workspaceRequest("workspaces.storage.status", args, scope());
          if (epoch.current !== requestEpoch) return;
          setStorage(next);
        }
        setStageError((errors) => ({ ...errors, [stage]: undefined }));
      } catch (failure) {
        if (isCurrent()) {
          setStageError((errors) => ({
            ...errors,
            [stage]: describeRemoteError(failure),
          }));
          if (stage === "inventory") inventoryCallback.current?.({ status: "failed" });
        }
      } finally {
        if (isCurrent()) setStageBusy((busy) => ({ ...busy, [stage]: false }));
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- adoptPolicy only touches refs and state setters
    [scope],
  );
  const refresh = useCallback(async () => {
    const requestEpoch = ++epoch.current;
    setLoading(true);
    setError(undefined);
    inventoryCallback.current?.({ status: "loading" });
    try {
      const context = await resolveWorkspaceContext(cwd);
      if (epoch.current !== requestEpoch) return;
      resolvedContext.current = context;
      const caps = await getWorkspaceCapabilities(scope());
      if (epoch.current !== requestEpoch) return;
      capabilitiesRef.current = caps;
      setCapabilities(caps);
      // Each section keeps its last good data and reports its own failure, so one
      // failed read never hides or freezes the others.
      await Promise.all(
        (["inventory", "policy", "storage"] as const).map((stage) => runStage(stage, requestEpoch)),
      );
    } catch (failure) {
      if (epoch.current === requestEpoch) {
        setError(presentRemoteError(failure, { explicit: true }));
        inventoryCallback.current?.({ status: "failed" });
      }
    } finally {
      if (epoch.current === requestEpoch) setLoading(false);
    }
  }, [cwd, scope, runStage]);
  /** Roster and storage change after a review or cleanup; the policy draft is left alone. */
  const refreshRoster = useCallback(async () => {
    const requestEpoch = epoch.current;
    await Promise.all([runStage("inventory", requestEpoch), runStage("storage", requestEpoch)]);
  }, [runStage]);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- syncs Host workspace inventory, policy and storage reads with the selected project cwd and invalidates stale async requests on unmount
  useEffect(() => {
    const activeEpoch = epoch;
    setPolicy(undefined);
    policyRef.current = undefined;
    draftRef.current = undefined;
    setDraft(undefined);
    setStorage(undefined);
    setCapabilities(undefined);
    capabilitiesRef.current = undefined;
    setCleanup(undefined);
    setReview(undefined);
    setWorkspaces([]);
    setInventoryLoaded(false);
    setStageError({});
    setStageBusy({});
    setPolicyConflict(false);
    setQuery("");
    setFilter("all");
    setPinning(undefined);
    setPinError(undefined);
    setSaved(false);
    saveAttempt.current = undefined;
    resolvedContext.current = undefined;
    if (cwd && cwd !== "~") void refresh();
    return () => {
      ++activeEpoch.current;
    };
  }, [cwd, refresh]);

  /** True only once the Host acknowledged the policy for the context that was open. */
  const save = async (override?: WorkspacePolicyOverride): Promise<boolean> => {
    if (!policy || !draft || saving) return false;
    const requestEpoch = epoch.current;
    setSaving(true);
    setSaveError(undefined);
    setSaved(false);
    const fingerprint = JSON.stringify({
      revision: policy.revision,
      override: override ?? draft,
    });
    if (saveAttempt.current?.fingerprint !== fingerprint) {
      saveAttempt.current = { fingerprint, key: crypto.randomUUID() };
    }
    try {
      const next = await workspaceRequest(
        "projects.workspacePolicy.update",
        {
          projectId: resolvedContext.current?.projectId ?? cwd,
          environmentId: resolvedContext.current?.environmentId ?? environmentId ?? "",
          expectedRevision: policy.revision,
          idempotencyKey: saveAttempt.current.key,
          policy: override ?? draft,
        },
        scope(),
      );
      // The project changed while saving: this draft no longer exists here, so nothing is acknowledged.
      if (epoch.current !== requestEpoch) return false;
      commitPolicy(next);
      commitDraft(next.resolved.policy);
      setPolicyConflict(false);
      setSaved(true);
      saveAttempt.current = undefined;
      // Storage limits just changed. The policy draft is already settled, so a storage
      // failure is reported on its own section with a local retry.
      void runStage("storage", requestEpoch);
      return true;
    } catch (failure) {
      if (epoch.current === requestEpoch)
        setSaveError(presentRemoteError(failure, { explicit: true }));
      return false;
    } finally {
      setSaving(false);
    }
  };
  const update = (next: WorkspacePolicy) => {
    commitDraft(next);
    setSaved(false);
  };
  const discardDraft = () => {
    if (!policy) return;
    commitDraft(policy.resolved.policy);
    setPolicyConflict(false);
    setSaveError(undefined);
    setSaved(false);
    saveAttempt.current = undefined;
  };
  const pinWorkspace = async (workspace: ManagedWorkspace) => {
    if (pinning) return;
    const requestEpoch = epoch.current;
    setPinning(workspace.id);
    setPinError(undefined);
    try {
      const next = await setWorkspacePinned(workspace, !workspace.pinned, scope());
      if (epoch.current === requestEpoch)
        setWorkspaces((items) => items.map((item) => (item.id === next.id ? next : item)));
    } catch (failure) {
      if (epoch.current === requestEpoch)
        setPinError({ id: workspace.id, message: String(failure) });
    } finally {
      if (epoch.current === requestEpoch) setPinning(undefined);
    }
  };
  const dirty = !!policy && !!draft && !samePolicy(policy.resolved.policy, draft);
  const diskErrors = draft ? workspacePolicyDiskErrors(draft.disk) : {};
  const search = query.trim().toLocaleLowerCase();
  const rosterFacts = (workspace: ManagedWorkspace) =>
    workspaceRosterFacts(workspace, storage?.missingPaths ?? [], policy?.resolved.policy);
  // A removed directory is no longer a worktree; its record stays on the Host so the session can resume.
  const onDisk = workspaces.filter((workspace) => workspace.directoryState !== "removed");
  const visibleWorkspaces = onDisk.filter(
    (workspace) =>
      matchesRosterFilter(filter, workspace, rosterFacts(workspace)) &&
      (!search ||
        [
          workspaceTitle(workspace),
          workspace.branchRef,
          workspace.path,
          lifecycleLabel(workspace.state),
          `${workspace.owner.kind} ${workspace.owner.id}`,
        ]
          .join(" ")
          .toLocaleLowerCase()
          .includes(search)),
  );
  const rosterCount = onDisk.length + (unmanagedCount ?? 0);
  const showUnmanaged = filter === "all"; // unmanaged worktrees have no lifecycle to filter
  const rosterHasItems = onDisk.length > 0 || (hasAnyWorktrees ?? false);
  const showToolbar = rosterHasItems || Boolean(query.trim()) || filter !== "all";
  const showRoster =
    (!!renderWorktrees && (!error || rosterHasItems)) ||
    !!onDisk.length ||
    (!error && inventoryLoaded && !!capabilities?.includes("workspaces.managed.v1"));
  /** A failed read keeps the last good data visible, labelled stale, with a local retry. */
  const stageNotice = (stage: Stage, label: string, hasData: boolean) => {
    const notice = stageError[stage];
    if (!notice) return null;
    const { message: sentence, details } = notice;
    const title = hasData
      ? t("Couldn’t refresh {p0}. Showing last loaded data.", { p0: label })
      : t("Couldn’t refresh {p0}. Data has not been verified.", { p0: label });
    const guidance = details && details !== sentence ? sentence : undefined;
    const detail = details || sentence;
    return (
      <SettingsFeedback
        state="warning"
        extra={<ErrorDetails title={title} detail={detail} />}
        action={{
          label: t("Retry"),
          pending: !!stageBusy[stage],
          disabled: loading || saving || removing,
          onClick: () => void runStage(stage, epoch.current),
        }}
      >
        {guidance ? `${title} ${guidance}` : title}
      </SettingsFeedback>
    );
  };
  // An older Host lacks some controls; one notice names the most consequential gap, not three.
  const hostUpdateNotice = !capabilities
    ? undefined
    : !capabilities.includes("workspaces.policy.v1")
      ? t("Update the execution Host to configure worktree defaults and retention.")
      : !capabilities.includes("workspaces.lifecycle.v1")
        ? t("Update the execution Host to inspect storage and safely remove managed directories.")
        : !capabilities.includes(WORKSPACE_PINNING_CAPABILITY)
          ? t("Update the execution Host to pin or unpin individual workspaces.")
          : undefined;
  if (!cwd || cwd === "~") {
    const header = renderHeader?.(async () => {}, false, true);
    return (
      <div className={`${styles.root} settings-topics`}>
        {header}
        <EmptyState context="panel" description={t("Open a project first.")} />
      </div>
    );
  }

  return (
    <div
      role="group"
      aria-label={t("Managed workspaces")}
      className={`${styles.root} settings-topics`}
      data-testid="workspace-policy-settings"
    >
      {renderHeader ? (
        renderHeader(refresh, loading, saving || removing)
      ) : (
        <div className="flex justify-end">
          <Button
            variant="ghost"
            loading={loading}
            loadingLabel={t("Refreshing…")}
            disabled={saving || removing}
            disabledReason={t("Wait for the current operation to finish")}
            onClick={() => void refresh()}
          >
            {t("Refresh workspace status")}
          </Button>
        </div>
      )}
      {error && (
        <SettingsFeedback
          state="error"
          details={error}
          action={{ label: t("Retry"), pending: loading, onClick: () => void refresh() }}
        >
          {t("Could not load workspace settings.")}
        </SettingsFeedback>
      )}
      {stageNotice("inventory", t("Managed workspace directories"), inventoryLoaded)}
      {hostUpdateNotice ? (
        <SettingsFeedback state="warning">{hostUpdateNotice}</SettingsFeedback>
      ) : null}
      {showRoster && (
        <section aria-label={t("Worktrees")} className="flex min-w-0 flex-col gap-2">
          <div className={styles.rosterHeading}>
            <Heading size={renderHeader ? "page" : "item"} level={renderHeader ? 3 : 4}>
              {renderHeader ? t("Existing worktrees") : t("Worktrees")}
            </Heading>
            {rosterCount ? (
              <Text
                as="span"
                size="caption"
                tone="muted"
                leading="inherit"
                className="tabular-nums"
              >
                {rosterCount}
              </Text>
            ) : null}
          </div>
          {!onDisk.length && !renderWorktrees ? (
            <InlineMessage tone="neutral" icon={null}>
              {t(
                "No managed workspace directories yet. Workspaces created by sessions appear here.",
              )}
            </InlineMessage>
          ) : (
            <div
              {...surfaceAttributes(
                { variant: "card", frame: "card", radius: "card" },
                "settings-collection",
              )}
            >
              {showToolbar ? (
                <CollectionToolbar
                  label={t("Search worktrees")}
                  query={query}
                  onQueryChange={setQuery}
                  count={
                    renderWorktrees || visibleWorkspaces.length === onDisk.length
                      ? undefined
                      : t("Showing {p0} of {p1} workspaces", {
                          p0: visibleWorkspaces.length,
                          p1: onDisk.length,
                        })
                  }
                >
                  <WorkspaceRosterFilter value={filter} onValueChange={setFilter} />
                </CollectionToolbar>
              ) : null}
              {!visibleWorkspaces.length &&
              !(showUnmanaged && (hasWorktreeMatches?.(query) ?? !!renderWorktrees)) ? (
                <Text
                  as="div"
                  size="caption"
                  tone="secondary"
                  leading="normal"
                  className="settings-collection-empty"
                >
                  <EmptyState size="inline" kind="filtered" description={t("No results")} />
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setQuery("");
                      setFilter("all");
                    }}
                  >
                    {filter === "all" ? t("Clear search") : t("Clear filters")}
                  </Button>
                </Text>
              ) : (
                <ScrollArea
                  gutter="stable"
                  as="div"
                  role="list"
                  aria-label={t("Worktrees")}
                  {...surfaceAttributes({ separator: "block" }, "settings-collection-list")}
                >
                  {visibleWorkspaces.map((workspace) => {
                    const facts = rosterFacts(workspace);
                    const action = workspaceRemovalAction(
                      workspace,
                      facts,
                      !!capabilities?.includes("workspaces.lifecycle.v1"),
                    );
                    return (
                      <WorkspaceManagedRow
                        key={workspace.id}
                        workspace={workspace}
                        title={workspaceTitle(workspace)}
                        {...facts}
                        reviewDisabledReason={
                          loading
                            ? t("Wait for managed workspaces to load.")
                            : removing
                              ? t("Another removal is open.")
                              : !capabilities?.includes("workspaces.delivery.v1")
                                ? t("Update bycoda Host to review and deliver workspace changes.")
                                : undefined
                        }
                        pinning={pinning === workspace.id}
                        pinError={pinError?.id === workspace.id ? pinError.message : undefined}
                        removing={isBackgroundRemoval(backgroundRemovals, workspace.path)}
                        onReview={() => setReview(workspace)}
                        onReveal={() => {
                          setRevealError(undefined);
                          void revealPath(workspace.path).catch((failure) =>
                            setRevealError(String(failure)),
                          );
                        }}
                        pin={{
                          disabledReason: !capabilities?.includes(WORKSPACE_PINNING_CAPABILITY)
                            ? t("Update the execution Host to pin or unpin individual workspaces.")
                            : loading || removing || !!pinning
                              ? t("Wait for the current change to finish.")
                              : undefined,
                          onToggle: () => void pinWorkspace(workspace),
                        }}
                        remove={{
                          label: action.label,
                          disabledReason:
                            action.disabledReason ??
                            (removing ? t("Another removal is open.") : undefined),
                          onRemove: () => {
                            setCleanupMode({
                              closeFirst: action.closeFirst,
                              missing: facts.missing,
                            });
                            setCleanup(workspace);
                          },
                        }}
                      />
                    );
                  })}
                  {showUnmanaged && renderWorktrees?.(query)}
                </ScrollArea>
              )}
            </div>
          )}
        </section>
      )}
      {revealError && (
        <SettingsFeedback
          state="error"
          extra={<ErrorDetails title={t("Could not open the folder.")} detail={revealError} />}
          onDismiss={() => setRevealError(undefined)}
        >
          {t("Could not open the folder.")}
        </SettingsFeedback>
      )}
      {stageNotice("storage", t("Workspace storage"), !!storage)}
      {storage && <WorkspaceStorageSummary storage={storage} />}
      {stageNotice("policy", t("Workspace policy"), !!policy)}
      {/* No wrapper: the editor's Group and Rows carry the settings-search anchors. */}
      {draft && policy && (
        <WorkspacePolicyEditor
          draft={draft}
          policy={policy}
          saving={saving}
          saved={saved}
          saveError={saveError}
          dirty={dirty}
          loading={loading}
          policyConflict={policyConflict}
          diskErrors={diskErrors}
          discardDraft={discardDraft}
          save={save}
          update={update}
          onKeepEdits={() => setPolicyConflict(false)}
        />
      )}
      {cleanup && (
        <WorkspaceDirectoryRemoval
          workspace={cleanup}
          {...cleanupMode}
          context={{ cwd, environmentId }}
          onClose={() => setCleanup(undefined)}
          onWorkspaceChange={(next) => {
            setWorkspaces((items) => items.map((item) => (item.id === next.id ? next : item)));
            // Directory removal changes usage and free space; re-read storage on its own so
            // the summary is never left at its pre-removal numbers.
            if (next.directoryState === "removed" || next.directoryState === "removing")
              void runStage("storage", epoch.current);
          }}
        />
      )}
      {review && (
        <WorkspaceReview
          workspace={review}
          context={scope()}
          onClose={() => {
            setReview(undefined);
            // Only the roster and storage can have changed; an unsaved policy draft stays.
            void refreshRoster();
          }}
          onWorkspaceChange={(next) => {
            setReview(next);
            setWorkspaces((items) => items.map((item) => (item.id === next.id ? next : item)));
          }}
        />
      )}
    </div>
  );
}
