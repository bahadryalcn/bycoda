import { surfaceAttributes } from "../../../shared/ui/Surface";
import { errorText } from "../../../shared/lib/errors";
import { GitCommitActions } from "./GitCommitActions";
import { Text } from "../../../shared/ui/Text";
import { SearchInput } from "../../../shared/ui/SearchInput";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { Popover } from "../../../shared/ui/Popover";
import { FileSection } from "./FileSection";
export { FileSection } from "./FileSection";
import { useRetainedState } from "../../../shared/hooks/useRetainedState";
import { useOwnedTimeout } from "../../../shared/hooks/useOwnedTimeout";
import { observeResize } from "../../../shared/lib/observeResize";
import { t, useLocale, useT } from "../../../shared/i18n/git";
import { useT as useAppT } from "../../../shared/i18n";
import {
  amendPushedCopy,
  defaultBranchCopy,
  discardSelectedCopy,
  discardUnstagedCopy,
} from "./gitConfirmCopy";
import { openExternal } from "../../../platform/tauri/openExternal";
import {
  CheckCircle,
  FileDiff,
  GitBranch,
  ListFilter,
  FolderTree,
  Minus,
  Plus,
  PanelLeft,
  PanelRight,
  RefreshCw,
  Undo2,
} from "../../../shared/ui/icons";
import {
  Suspense,
  lazy,
  useContext,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type RefObject,
} from "react";
// Loaded on demand: it brings the diff view and CodeMirror with it.
const GitConflictCompare = lazy(() =>
  import("./GitConflictCompare").then((module) => ({
    default: module.GitConflictCompare,
  })),
);
import { GitConflictRows } from "./GitConflictRows";
import { useDeferredGitDialog } from "../hooks/useDeferredGitDialog";
import { GitOperationBanner } from "./GitOperationBanner";
import { GitPanelSections, usePanelPreferencesMenu } from "./GitPanelSections";
import { openPullRequestLink, PullRequestOpenContext } from "./PullRequestOpenContext";
import { GitActionsMenu, type ChangesActions } from "./GitActionsMenu";
import { isMissingPathError } from "../model/checkoutSelection";
import { isAgentWorktree, worktreeRowFolder } from "../model/worktreeRows";
import { BranchPicker } from "./BranchPicker";
import { applyCommit, applyIndexAction, applySync } from "../model/optimisticIndex";
import { ACTION_LABEL, busyLabel } from "../model/gitBusyLabel";
import {
  AUTO_FETCH_MS,
  loadAutoFetch,
  saveAutoFetch,
  subscribeAutoFetch,
} from "../model/autoFetch";
import {
  basename,
  gitCommit,
  gitDiffIndex,
  gitDiscardAll,
  gitDiscardFile,
  gitFetch,
  gitInit,
  gitHeadMessage,
  gitPrCreate,
  gitPull,
  gitPush,
  gitStageAll,
  gitStageFile,
  gitStageFiles,
  gitDiscardFiles,
  gitUnstageFiles,
  gitSync,
  gitUnstageAll,
  gitUnstageFile,
  type GitChangedFile,
  type GitChangeScope,
  type GitDiffIndex,
  type GitFileDiffKind,
  type GitHistoryCommit,
} from "../../../platform/tauri/fs";
import type { HarnessId } from "../../sessions";
import { pullRequestsServed, readPullRequestForBranch } from "../../pull-requests/public/snapshot";
import { recordInboxSelfActivity } from "../../inbox/model/inboxSelfActivity";
import { loadChangesView, saveChangesView } from "../../settings/public/appearance";
import type { ChangesView } from "../../settings";
import { generatePrContent, prContentFromCommits } from "../model/gitTextGeneration";
import { PrGenerationError } from "../model/prGenerationError";
import { invalidateWatchedFiles } from "../../files/public/fileWatch";
import { MOD } from "../../../platform/tauri/platform";
import { useLockOverscroll } from "../../../shared/hooks/useLockOverscroll";
import { shortSha } from "../../../shared/lib/shortSha";
import {
  GIT_ACTIONS,
  GIT_CONFLICTS,
  useRemoteSupports,
} from "../../connections/public/remoteCapabilities";
import { remotePollDue, useRemoteLoadFailure } from "../../connections/public/remoteHealth";
import { RemoteLoadError } from "../../connections/public/RemoteLoadError";
import { presentRemoteError } from "../../connections/public/remoteFailure";
import type { CommitMenuOptions } from "../model/gitActionsMenu";
import {
  commitBlockedMessage,
  needsLegacyConflictPoll,
  resolveConflictState,
  type ConflictRow,
} from "../model/conflictSection";
import { useConflictActions } from "../hooks/useConflictActions";
import {
  gitPanelRuntime,
  useGitPanelState,
  useGitPanelRuntime,
  withGitPanelRuntime,
  setGitFeedback,
  withGitOperation,
  withGitBackgroundFetch,
} from "../model/gitPanelState";
import { useLegacyConflictStatus } from "../hooks/useLegacyConflictStatus";
import { confirmGitAction, confirmDiscardFile } from "../model/gitConfirmation";
import { confirmTrustRepository } from "../model/trustRepository";
import { invalidateGitIndex } from "../model/gitIndexStore";

import { GitCommitGenerationNotice, GitFeedback } from "./GitFeedback";
import { usePrStatus } from "../hooks/usePrStatus";
import { ACTIVE_PROJECT_REFRESH_MS } from "../model/gitRefreshPolicy";
import { Button } from "../../../shared/ui/Button";
import { LiveText } from "../../../shared/ui/LiveText";
import { LoadingText } from "../../../shared/ui/LoadingText";
import { InlineError, InlineMessage } from "../../../shared/ui/InlineError";
import type { Worktree } from "../model/worktrees";
import { requestWorktreeManagement } from "../model/worktreeManagement";
import styles from "./CheckoutHeader.module.css";
import { CheckoutIdentity, CheckoutStatus, checkoutBranch } from "./CheckoutIdentity";
import { TextareaField } from "../../../shared/ui/TextareaField";
import { GitCommitGenerationActions } from "./GitGenerationSettings";
import { ChangeList } from "./GitChangesList";
import { useDiffIndex, announceGitChange } from "../hooks/useDiffIndex";
import { useCommitDraft } from "../hooks/useCommitDraft";
import { useSubmodulePointers, type SubmoduleListing } from "../hooks/useSubmodulePointers";
import {
  buildGitAssistDraft,
  DecisionAssistTrigger,
} from "../../decision-assist/public/decisionAssist";
import {
  newComposerDraft,
  newTaskDraft,
  saveTask,
  WorkComposerDialog,
  type WorkComposerDraft,
} from "../../tasks/public/taskCreation";
import { useRemoteMachines } from "../../connections/public/connections";
import { loadRecents } from "../../projects/public/recents";
import { defaultSessionChoice } from "../../sessions/public/models";

export { ChangeList };

export const GIT_POLL_MS = ACTIVE_PROJECT_REFRESH_MS;

let stagedOpen = true;
let changesOpen = true;
let conflictsOpen = true;
let changesView: ChangesView = loadChangesView();

type Props = {
  /** Embedded in the graph workspace; its own history and stash rail stay outside. */
  embedded?: boolean;
  /** A compact row in the workspace's normal Source Control panel. */
  repository?: {
    name: string;
    checkout?: Worktree;
    current?: boolean;
    /** A separate repository found inside the listed worktree, not a worktree itself. */
    nested?: boolean;
    expanded?: boolean;
    onToggle: (expanded: boolean) => void;
    /** This repository's gitlink change in its parent, shown beside its name. */
    pointer?: ReactNode;
    /** Narrows the Changes list to this repository (VS Code's single-repository mode) or shows all again. */
    scope?: { only: boolean; onToggle: () => void };
  };
  /** Repositories listed below this one: their gitlinks leave this list. */
  submodules?: SubmoduleListing;
  cwd: string;
  enabled: boolean;
  textHarness?: HarnessId;
  selectedPath?: string;
  selectedKind?: GitFileDiffKind;
  selectedSha?: string;
  onOpenFile: (path: string, kind: GitFileDiffKind, pin?: boolean) => void;
  /** Opens a conflicted file in the editor, where its blocks can be resolved. */
  onOpenInEditor?: (path: string, pin?: boolean) => void;
  onOpenAllChanges: (kind: GitFileDiffKind) => void;
  onOpenCommit: (commit: GitHistoryCommit, pin?: boolean) => void;
  /** The target header above already offers refresh: keep one refresh control. */
  refreshInTarget?: boolean;
  /** The target header above already offers worktree management. */
  worktreesInTarget?: boolean;
  /** The panel is one worktree's own view: its branch picker leads the single header row. */
  checkout?: { onRefresh: () => void; onMissing?: () => Promise<boolean> };
  /** Submodule pointer action in the parent repository when reviewing a nested submodule. */
  pointer?: ReactNode;
  /** Compact repository control rendered before the branch picker on the single header row. */
  headerBeforeBranch?: ReactNode;
  /** Compact sibling repository pills rendered after the branch picker on the single header row. */
  headerAfterBranch?: ReactNode;
  /** Optional compact strip rendered directly below the single header row (e.g. dirty-repo jump bar). */
  belowHeader?: ReactNode;
  /** Hides Stashes and Graph when the parent Master-Detail view renders them once below. */
  hideSections?: boolean;
};

export function GitChangesPanel({
  embedded = false,
  repository,
  submodules,
  cwd,
  enabled,
  textHarness,
  selectedPath,
  selectedKind,
  selectedSha,
  onOpenFile,
  onOpenInEditor,
  onOpenAllChanges,
  onOpenCommit,
  refreshInTarget = false,
  worktreesInTarget = false,
  checkout,
  pointer,
  headerBeforeBranch,
  headerAfterBranch,
  belowHeader,
  hideSections = false,
}: Props) {
  "use memo";
  const t = useT();
  const paneRef = useRef<HTMLDivElement>(null);
  const [compactHeader, setCompactHeader] = useState(false);
  const grouped = !!repository;
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- keeps header action placement in sync with the resizable Git pane
  useLayoutEffect(() => {
    const pane = paneRef.current;
    if (!pane || grouped) return;
    const measure = (width: number) => {
      if (width > 0) setCompactHeader(width < 300);
    };
    measure(pane.clientWidth);
    return observeResize(pane, (entry) => measure(entry.contentRect.width));
  }, [grouped]);
  const {
    index,
    fileIndex,
    reload,
    recheck,
    showOptimistic,
    error: reportedError,
    loading,
    checking,
  } = useDiffIndex(cwd, enabled, !repository || repository.expanded === true, paneRef, true);
  // A checkout deleted from elsewhere fails every read with not-found: the owner confirms it is
  // gone and falls back to the default checkout, so no error is shown for the vanished path.
  // A not-found read of a folder that still exists is a genuine failure and stays visible.
  const onMissing = checkout?.onMissing;
  const [stillThere, setStillThere] = useState(false);
  const vanished = !!onMissing && !stillThere && isMissingPathError(reportedError);
  const loadError = vanished ? null : reportedError;
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- asks the filesystem whether the read folder still exists after a not-found Git read
  useEffect(() => {
    if (vanished) void onMissing().then((deleted) => setStillThere(!deleted));
  }, [vanished, onMissing]);
  // Fetch, and the merge status of a host that predates conflict info, need
  // this computer or a host with `git.actions`.
  const gitActions = useRemoteSupports(cwd, GIT_ACTIONS) === true;
  const legacyConflicts = useLegacyConflictStatus(
    cwd,
    enabled && gitActions && needsLegacyConflictPoll(index),
  );
  const conflictState = useMemo(
    () => resolveConflictState(cwd, fileIndex, legacyConflicts),
    [cwd, fileIndex, legacyConflicts],
  );
  const { files, conflicts, operation } = conflictState;
  // A collapsed repository row shows only its summary; its hidden list stays
  // mounted for the header menu but does no background work.
  const detailsOpen = !repository || (repository.expanded ?? !!operation);
  // A plain folder has nothing to stage, commit, stash or graph.
  const notRepository = index?.repository === false;
  const [initError, setInitError] = useState<string | null>(null);
  // Lets the header menu drive the commit box and bulk stage actions below.
  const changesRef = useRef<ChangesActions | null>(null);
  // Shared across the header and the changed-files list so no two Git
  // mutations ever run against the same checkout at once.
  const [busy, setBusy] = useGitPanelState(cwd, "busy");
  const busyReason = busy ? t("Wait for the current operation to finish") : undefined;
  const [status, setStatus] = useGitPanelState(cwd, "status");
  // The step a running action is on ("Pushing…"), shown beside the spinner.
  const [pending, setPending] = useGitPanelState(cwd, "pending");
  // Keep one progress cue while its action is visible; collapsed repositories
  // and operations launched from menus still need the header's status.
  const localProgressVisible =
    detailsOpen &&
    (busy === "commit" || busy === "pr" || (busy === "sync" && Boolean(index?.remote)));
  const [feedback] = useGitPanelState(cwd, "feedback");
  const [fetchError, setFetchError] = useState<string | null>(null);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- owns the window timer that expires transient status.
  useEffect(() => {
    if (!status) return;
    const timer = window.setTimeout(() => setStatus(null), 4000);
    return () => window.clearTimeout(timer);
  }, [status, setStatus]);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- owns the timer that clears the same repository feedback if no newer result replaced it.
  useEffect(() => {
    if (feedback?.kind !== "success") return;
    const timer = window.setTimeout(() => {
      if (gitPanelRuntime(cwd).state.feedback === feedback) setGitFeedback(cwd, null);
    }, 5000);
    return () => window.clearTimeout(timer);
  }, [cwd, feedback]);

  const canFetch = gitActions && Boolean(index?.remote);
  // Shared preference: every repository panel and window follows the saved value.
  const autoFetch = useSyncExternalStore(subscribeAutoFetch, loadAutoFetch);
  const toggleAutoFetch = () => {
    saveAutoFetch(!autoFetch);
  };
  const preferences = usePanelPreferencesMenu({
    autoFetch,
    canFetch,
    onToggleAutoFetch: toggleAutoFetch,
  });

  const deferInvalidation = useOwnedTimeout();
  const onMutated = (paths?: string[], scope: GitChangeScope = "refs") => {
    // Our own action: the reload must not be answered from a shared result
    // read before it.
    invalidateGitIndex();
    reload();
    announceGitChange(cwd, scope, scope === "index" ? { paths } : {});
    invalidateWatchedFiles(paths);
    deferInvalidation(() => invalidateWatchedFiles(paths), 150);
  };

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- owns the background Git fetch interval while the current repository is visible and eligible.
  useEffect(() => {
    if (!enabled || !autoFetch || !canFetch || !detailsOpen) return;
    let cancelled = false;
    const timer = window.setInterval(() => {
      if (document.hidden || !remotePollDue(cwd) || gitPanelRuntime(cwd).state.busy) return;
      // Quiet: a failed background fetch should not interrupt with a dialog.
      void withGitBackgroundFetch(cwd, () => gitFetch(cwd)).then(
        () => {
          // Ignore results that settle after cleanup (repository or setting changed).
          if (cancelled) return;
          setFetchError(null);
          // Most fetches bring nothing: a "refs" broadcast here dropped every checkout's
          // Git state each interval. The fresh read announces a sync change it finds.
          recheck();
        },
        (error) => {
          if (cancelled) return;
          // A dropped link is covered by the shared connection notice; the next poll retries.
          setFetchError(presentRemoteError(error) ?? null);
        },
      );
    }, AUTO_FETCH_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [autoFetch, canFetch, cwd, detailsOpen, enabled, recheck]);

  if (!cwd || cwd === "~") {
    return (
      <EmptyState size="inline" kind="empty" inset="row" description={t("No project folder")} />
    );
  }

  // The one branch control: leads the header of the single panel and sits with the actions in
  // every repository row, open or collapsed (as in VS Code), so each worktree switches its own
  // branch from the overview just as from its focused panel.
  const worktreeSection = !!repository?.checkout && !repository.checkout.isMain;
  const branchControl = (
    repository
      ? !!index?.branch
      : detailsOpen && (checkout || (index?.repository !== false && index?.branch))
  ) ? (
    <div className={repository ? styles.branchControl : styles.branchPicker}>
      <BranchPicker
        key={cwd}
        cwd={cwd}
        branch={index?.branch ?? undefined}
        compact={compactHeader}
        enabled={enabled && !busy && !loading}
        popoverSide="bottom"
        onChange={() => {
          onMutated();
          changesRef.current?.refreshPr?.();
        }}
      />
    </div>
  ) : null;
  const runAlternate = () => {
    const failed = feedback;
    void failed?.alternate?.run().catch((error) =>
      setGitFeedback(cwd, {
        kind: "error",
        get title() {
          return t("Couldn’t create pull request");
        },
        detail: presentRemoteError(error, { explicit: true }),
        retry: failed.retry,
        alternate: failed.alternate,
      }),
    );
  };
  // Operation results sit next to the actions that produced them (below the commit
  // and sync controls); a collapsed repository row shows them in place.
  const notices = (
    <>
      {feedback ? (
        <>
          <GitFeedback
            cwd={cwd}
            kind={feedback.kind}
            title={feedback.title}
            detail={feedback.detail}
            onDismiss={() => setGitFeedback(cwd, null)}
            onRetry={
              feedback.retry && !busy
                ? () =>
                    void feedback.retry?.().catch((error) =>
                      setGitFeedback(cwd, {
                        kind: "error",
                        get title() {
                          return t("Retry failed");
                        },
                        detail: presentRemoteError(error, { explicit: true }),
                        retry: feedback.retry,
                        alternate: feedback.alternate,
                      }),
                    )
                : undefined
            }
            alternate={
              feedback.alternate && !busy
                ? { label: feedback.alternate.label, onClick: runAlternate }
                : undefined
            }
          />
          {feedback.alternate && !busy ? (
            <Button
              variant="link"
              size="sm"
              className="mx-3 mb-2 self-start"
              onClick={runAlternate}
            >
              {feedback.alternate.label}
            </Button>
          ) : null}
          {feedback.url ? (
            <Button
              variant="link"
              size="sm"
              className="mx-3 mb-2 self-start"
              onClick={() =>
                void openExternal(feedback.url!).catch((error) =>
                  setGitFeedback(cwd, {
                    ...feedback,
                    detail: presentRemoteError(error, { explicit: true }),
                  }),
                )
              }
            >
              {t("Open pull request")}
            </Button>
          ) : null}
        </>
      ) : null}
      {fetchError ? (
        <GitFeedback
          kind="warning"
          title={t("Automatic fetch failed; sync counts may be outdated")}
          detail={fetchError}
          onDismiss={() => setFetchError(null)}
        />
      ) : null}
    </>
  );
  // One row format: a worktree reads "branch · folder · This session"; a repository reads
  // "name · branch". The branch picker beside an open header already shows the branch.
  const liveBranch = checkoutBranch({ index, checkout: repository?.checkout });
  const branchLabel =
    liveBranch ??
    ((index ? index.head : repository?.checkout?.head)
      ? `${t("Detached HEAD")} · ${shortSha((index ? index.head : repository?.checkout?.head) ?? "")}`
      : undefined);
  // One row format, no text markers: icon, bold name (project, branch or repository folder) and
  // a muted branch. Where the row lives (session, separate repository) is only the tooltip.
  const identity = repository ? (
    <CheckoutIdentity
      repository={!repository.checkout}
      worktree={worktreeSection}
      agent={!!repository.checkout && isAgentWorktree(repository.checkout)}
      // The picker carries the branch icon; worktrees, agent worktrees and separate repositories keep their own.
      icon={
        !branchControl ||
        !repository.checkout ||
        worktreeSection ||
        isAgentWorktree(repository.checkout)
      }
      // The branch picker beside it names the branch; a worktree reads as its folder.
      title={
        worktreeSection && branchControl
          ? worktreeRowFolder(repository.checkout!)
          : worktreeSection
            ? (branchLabel ?? repository.name)
            : repository.name
      }
      detail={branchControl || worktreeSection ? undefined : branchLabel}
    />
  ) : null;
  // An untracked branch's counters compare it with the default branch for PR eligibility.
  const upstreamCounts = !detailsOpen && index?.upstream ? index : null;
  const foldActions = compactHeader && !repository && !!index && !notRepository;
  const refresh = () => {
    onMutated();
    checkout?.onRefresh();
    changesRef.current?.refreshPr?.();
  };
  const manage = () => requestWorktreeManagement(cwd);
  return (
    <div
      ref={paneRef}
      data-git-repository={repository ? cwd : undefined}
      className={`@container/changes flex min-h-0 flex-col ${repository ? "shrink-0" : "h-full flex-1 overflow-hidden"}`}
      onContextMenu={embedded ? undefined : preferences.onContextMenu}
    >
      {preferences.menu}
      <header
        className={repository ? styles.header : styles.branchHeader}
        data-current-checkout={repository?.current || undefined}
        data-expanded={detailsOpen ? "true" : undefined}
      >
        <Text
          as="div"
          size="inherit"
          tone={repository ? "primary" : "inherit"}
          className="contents"
        >
          {repository ? (
            <Button
              size="sm"
              variant="item"
              motion="none"
              expanded={detailsOpen}
              chevron="start"
              onClick={() => repository.onToggle(!detailsOpen)}
              // The row shows names; the hint adds where the folder is.
              tooltip={repository.nested ? t("Separate repository · {p0}", { p0: cwd }) : cwd}
              className={styles.disclosure}
            >
              {identity}
            </Button>
          ) : (
            <>
              {headerBeforeBranch}
              {branchControl ?? (
                <Text
                  as="span"
                  size="secondary"
                  tone="primary"
                  weight="medium"
                  className="shrink-0"
                >
                  {index?.repository === false || !index
                    ? t("Changes")
                    : `${t("Detached HEAD")} · ${shortSha(index.head ?? "")}`}
                </Text>
              )}
              {headerAfterBranch}
            </>
          )}
          {repository?.pointer ?? pointer}
          {busy && !localProgressVisible ? (
            <LoadingText size="caption" tone="secondary" className="wrap-anywhere">
              {pending ?? busyLabel(busy)}
            </LoadingText>
          ) : !busy && status ? (
            <LiveText
              size="caption"
              tone="secondary"
              className="min-w-0 wrap-anywhere"
              text={status}
            />
          ) : null}
          <div className={repository ? styles.actions : "ms-auto flex shrink-0 items-center gap-1"}>
            {repository ? (
              <>
                <CheckoutStatus
                  changes={index ? files.length + conflicts.length : undefined}
                  dirty={repository.checkout?.dirty}
                  ahead={upstreamCounts?.ahead}
                  behind={upstreamCounts?.behind}
                />
                {conflicts.length > 0 ? (
                  <Text size="caption" tone="warning" className={styles.conflicts}>
                    {t("Merge conflicts")}: {conflicts.length}
                  </Text>
                ) : null}
              </>
            ) : null}
            {repository ? branchControl : null}
            {/* Always shown: the branch label gives way first when the panel narrows. */}
            <div className={styles.branchSlots}>
              {detailsOpen && !refreshInTarget && !foldActions ? (
                <Button
                  variant="ghost"
                  size="sm"
                  iconOnly
                  label={t("Refresh source control")}
                  disabled={!enabled || !!busy}
                  disabledReason={busyReason}
                  loading={loading}
                  loadingLabel={t("Refreshing…")}
                  onClick={refresh}
                >
                  <RefreshCw aria-hidden className="icon-sm" strokeWidth={1.5} />
                </Button>
              ) : null}
              {foldActions ||
              worktreesInTarget ||
              notRepository ||
              (repository && !detailsOpen) ? null : (
                <Button
                  size="sm"
                  variant="ghost"
                  iconOnly
                  label={t("Manage worktrees…")}
                  disabled={!enabled || !!busy}
                  disabledReason={busyReason}
                  onClick={manage}
                >
                  <FolderTree aria-hidden className="icon-sm" strokeWidth={1.5} />
                </Button>
              )}
              {index && !notRepository ? (
                <GitActionsMenu
                  onRefresh={foldActions && !refreshInTarget ? refresh : undefined}
                  onManageWorktrees={foldActions && !worktreesInTarget ? manage : undefined}
                  headerDisabled={!enabled || loading}
                  cwd={cwd}
                  index={index}
                  busy={busy}
                  setBusy={setBusy}
                  autoFetch={autoFetch}
                  onToggleAutoFetch={toggleAutoFetch}
                  changes={changesRef}
                  onStatus={setStatus}
                  onPending={setPending}
                  onMutated={onMutated}
                  onOpenCommit={onOpenCommit}
                  toolbar={false}
                  onRevealChanges={repository ? () => repository.onToggle(true) : undefined}
                  repositoryScope={repository?.scope}
                />
              ) : null}
            </div>
          </div>
        </Text>
      </header>
      {belowHeader}
      {repository && operation && !detailsOpen ? (
        <InlineMessage tone="warning" live="off" inset="row">
          {operation}
        </InlineMessage>
      ) : null}
      {repository && loadError && !detailsOpen ? (
        <InlineError inset="row" details={loadError} />
      ) : null}
      {loadError?.includes("dubious ownership") ? (
        <Button
          variant="ghost"
          size="sm"
          disabled={!enabled || !!busy}
          disabledReason={busyReason}
          onClick={async () => {
            try {
              if (await confirmTrustRepository(cwd, () => setBusy("trust"))) onMutated();
            } catch (error) {
              setGitFeedback(cwd, {
                kind: "error",
                title: t("Could not trust repository"),
                detail: presentRemoteError(error, { explicit: true }),
              });
            } finally {
              setBusy(null);
            }
          }}
        >
          {t("Trust this repository")}
        </Button>
      ) : null}
      {!detailsOpen ? notices : null}
      {detailsOpen && operation && gitActions ? (
        <GitOperationBanner
          cwd={cwd}
          operation={operation}
          conflictCount={conflicts.length}
          onChanged={() => onMutated()}
        />
      ) : null}
      {notRepository ? (
        detailsOpen ? (
          <>
            <EmptyState
              context="panel"
              kind="empty"
              illustration="no-projects"
              className="min-h-0 flex-1"
              title={t("This folder is not a Git repository")}
              description={t("Initialize a repository to track changes, commit and branch.")}
              action={{
                label: t("Initialize Repository"),
                variant: "primary",
                pending: busy === "init",
                disabled: !enabled || (!!busy && busy !== "init"),
                onClick: async () => {
                  setBusy("init");
                  setInitError(null);
                  try {
                    await gitInit(cwd);
                    onMutated();
                  } catch (error) {
                    setInitError(presentRemoteError(error, { explicit: true }));
                  } finally {
                    setBusy(null);
                  }
                },
              }}
            />
            {initError ? (
              <GitFeedback
                title={t("Could not initialize the repository")}
                detail={initError}
                onDismiss={() => setInitError(null)}
              />
            ) : null}
          </>
        ) : null
      ) : (
        <div className={detailsOpen ? "contents" : "hidden"}>
          <ChangedFiles
            cwd={cwd}
            textHarness={textHarness}
            index={index}
            loadError={loadError}
            localPreview={!!fileIndex && !index && fileIndex.repository !== false}
            checking={checking}
            files={files}
            submodules={submodules}
            conflicts={conflicts}
            selected={selectedPath}
            selectedKind={selectedKind}
            enabled={enabled}
            fill={!repository}
            compactHeader={compactHeader}
            busy={busy}
            setBusy={setBusy}
            pending={pending}
            setPending={setPending}
            showOptimistic={showOptimistic}
            actionsRef={changesRef}
            onOpenFile={onOpenFile}
            onOpenInEditor={onOpenInEditor}
            onOpenAllChanges={onOpenAllChanges}
            active={detailsOpen}
            onMutated={onMutated}
            notices={notices}
          />
        </div>
      )}
      {/* An overview row leaves Stashes and Graph to the one shared set below the rows. */}
      {!embedded && !repository && !hideSections && index && !notRepository ? (
        <GitPanelSections
          cwd={cwd}
          enabled={enabled}
          hasChanges={files.length > 0 || conflicts.length > 0}
          selectedSha={selectedSha}
          onOpenCommit={onOpenCommit}
          paneRef={paneRef}
          pullRequestBranch={index.branch ?? undefined}
          hasRemote={Boolean(index.remote)}
          canCreatePr={Boolean(
            index.remote &&
            index.branch &&
            index.defaultBranch &&
            index.branch !== index.defaultBranch &&
            files.length === 0 &&
            conflicts.length === 0 &&
            (index.aheadOfDefault ?? 0) > 0 &&
            (index.behind ?? 0) === 0 &&
            !busy,
          )}
          onCreatePr={() => void changesRef.current?.createPr?.()}
        />
      ) : null}
    </div>
  );
}

function ChangedFiles({
  cwd,
  textHarness,
  index,
  loadError,
  localPreview,
  checking,
  files,
  submodules,
  conflicts,
  selected,
  selectedKind,
  fill,
  compactHeader,
  busy,
  setBusy,
  pending,
  setPending,
  showOptimistic,
  actionsRef,
  onOpenFile,
  onOpenInEditor,
  onOpenAllChanges,
  active,
  onMutated,
  notices,
}: {
  cwd: string;
  textHarness?: HarnessId;
  index: GitDiffIndex | null;
  loadError: string | null;
  localPreview: boolean;
  /** The entry read is still running; an empty cached list may not be final. */
  checking: boolean;
  files: GitChangedFile[];
  submodules?: SubmoduleListing;
  /** Unmerged files, listed first and never as ordinary changes. */
  conflicts: ConflictRow[];
  selected?: string;
  selectedKind?: GitFileDiffKind;
  enabled: boolean;
  fill: boolean;
  compactHeader: boolean;
  busy: string | null;
  setBusy: (value: string | null) => void;
  pending: string | null;
  setPending: (value: string | null) => void;
  /** Shows the index an action is about to produce, ahead of the reload. */
  showOptimistic: ReturnType<typeof useDiffIndex>["showOptimistic"];
  /** Filled with the handlers the header menu calls into. */
  actionsRef: RefObject<ChangesActions | null>;
  onOpenFile: (path: string, kind: GitFileDiffKind, pin?: boolean) => void;
  onOpenInEditor?: (path: string, pin?: boolean) => void;
  onOpenAllChanges: (kind: GitFileDiffKind) => void;
  /** False while a repository row is collapsed: skip the pull request lookup. */
  active: boolean;
  onMutated: (paths?: string[], scope?: GitChangeScope) => void;
  /** Operation feedback, shown beside the commit and sync actions. */
  notices?: ReactNode;
}) {
  useLocale();
  const lockOverscroll = useLockOverscroll<HTMLDivElement>();
  const openPullRequest = useContext(PullRequestOpenContext);
  const failure = useRemoteLoadFailure(cwd, "changes");
  const messageRef = useRef<HTMLTextAreaElement>(null);
  const runtime = useGitPanelRuntime(cwd);
  const generateAbortRef = runtime.generateAbort;
  const generationMutation = runtime.generationIndex;
  const fileActions = runtime.fileActions;
  const [menuOpen, setMenuOpen] = useState(false);
  const [stagedExpanded, setStagedExpanded] = useState(stagedOpen);
  const [changesExpanded, setChangesExpanded] = useState(changesOpen);
  const [conflictsExpanded, setConflictsExpanded] = useState(conflictsOpen);
  const comparison = useDeferredGitDialog<string>();
  const [gitTaskDraft, setGitTaskDraft] = useState<WorkComposerDraft | null>(null);
  const [gitTaskDraftCwd, setGitTaskDraftCwd] = useState(cwd);
  if (gitTaskDraftCwd !== cwd) {
    setGitTaskDraftCwd(cwd);
    if (gitTaskDraft) setGitTaskDraft(null);
  }
  const canCompare = useRemoteSupports(cwd, GIT_CONFLICTS) === true;
  const conflictActions = useConflictActions({ cwd, busy, setBusy, onMutated });
  // Git refuses to commit with unmerged paths; say which, instead of its error.
  const appT = useAppT();
  const blockedMessage = commitBlockedMessage(conflicts);
  const [view, setView] = useState<ChangesView>(changesView);
  const [fileQuery, setFileQuery] = useRetainedState(`git-file-filter:${cwd}`, "");
  const [filterAnchor, setFilterAnchor] = useState<HTMLElement | null>(null);
  const deferredFileQuery = useDeferredValue(fileQuery).trim().toLowerCase();
  const {
    pr,
    reload: reloadPr,
    loading: prLoading,
    error: prError,
  } = usePrStatus(cwd, index?.branch, active && !!index?.remote);
  // Gitlinks of submodules listed below show on their own rows, not twice.
  const [listed, pointers] = useSubmodulePointers(files, submodules, (...args) => run(...args));
  const staged = useMemo(() => listed.filter((file) => file.staged), [listed]);
  const unstaged = useMemo(() => listed.filter((file) => file.unstaged), [listed]);
  const visibleStaged = useMemo(
    () => staged.filter((file) => file.relative.toLowerCase().includes(deferredFileQuery)),
    [staged, deferredFileQuery],
  );
  const visibleUnstaged = useMemo(
    () => unstaged.filter((file) => file.relative.toLowerCase().includes(deferredFileQuery)),
    [unstaged, deferredFileQuery],
  );
  // Repository-wide staging state includes submodule pointers shown on their own rows.
  const hasStaged = files.some((file) => file.staged);
  const hasUnstaged = files.some((file) => file.unstaged);
  // The file filter only applies while a listed section renders its control.
  const activeFileQuery = staged.length > 0 || unstaged.length > 0 ? deferredFileQuery : "";
  const fileFilter = (
    <Button
      size="xs"
      variant="ghost"
      motion="none"
      iconOnly
      label={t("Filter changed files")}
      aria-haspopup="dialog"
      aria-expanded={!!filterAnchor}
      aria-pressed={!!fileQuery.trim()}
      onClick={(event) => setFilterAnchor(filterAnchor ? null : event.currentTarget)}
    >
      <ListFilter className="icon-sm" strokeWidth={1.5} />
    </Button>
  );
  const hasRemote = Boolean(index?.remote);
  const hasOpenPr = pr?.state === "open";
  const diverged = (index?.ahead ?? 0) > 0 && (index?.behind ?? 0) > 0;
  const divergedUpstream = diverged ? index?.upstream : null;
  const onDefault =
    !!index?.branch && !!index.defaultBranch && index.branch === index.defaultBranch;
  const committing = busy === "commit" || busy === "pr";
  const canGenerate = files.length > 0 && !committing;
  const fail = (error: unknown, operation = t("Git operation failed")) => {
    setGitFeedback(cwd, {
      kind: "error",
      title: operation,
      detail: presentRemoteError(error, { explicit: true }),
    });
  };
  const {
    message,
    setMessage,
    generating,
    generationResult,
    dismissGenerationResult,
    useGeneratedMessage,
    amend,
    generationChoice,
    commitGenerationChoice,
    setCommitGenerationChoice,
    generate,
    cancelGenerate,
    toggleAmend: toggleAmendDraft,
    clearDraft,
  } = useCommitDraft({ cwd, index, textHarness, canGenerate, fail });
  // Cancels a running PR description (provider call) when the list unmounts or moves to another repository (#1369).
  const prGeneration = useRef<AbortController | null>(null);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Abort the active pull request description request when its repository changes or unmounts.
  useEffect(() => () => prGeneration.current?.abort(), [cwd]);
  // Nothing staged: Commit takes every change, as the header menu's Commit does.
  const canCommit =
    (hasStaged || amend || hasUnstaged) &&
    message.trim().length > 0 &&
    !busy &&
    !generating &&
    !blockedMessage;
  const canCreatePr =
    hasRemote &&
    !!index?.branch &&
    !!index.defaultBranch &&
    !hasOpenPr &&
    !prLoading &&
    !prError &&
    !onDefault &&
    !diverged &&
    files.length === 0 &&
    conflicts.length === 0 &&
    (index?.aheadOfDefault ?? 0) > 0 &&
    (index?.behind ?? 0) === 0;
  const canViewPr = hasOpenPr && !!pr?.url;
  const canPublish = hasRemote && !!index?.branch && !index?.upstream;
  const canSync =
    hasRemote && Boolean(index?.upstream) && ((index?.ahead ?? 0) > 0 || (index?.behind ?? 0) > 0);
  const pushPossible = hasRemote && !diverged && (!amend || !index?.headPushed);
  const canCommitPush = canCommit && pushPossible;
  // Anything to commit: Commit leads and sync stays its own direct action; otherwise sync/PR leads.
  const commitIntent = files.length > 0 || amend;
  const canCommitPushPr = canCommitPush && !hasOpenPr && !prLoading && !prError && !onDefault;
  // Drafting is independent of staging. Commit and generation retain their
  // own eligibility checks and every checkout retains its own message.
  const canEditMessage = !committing && !generating;

  const canOpenMenu = !!index?.branch && !busy;

  const toggleView = () => {
    changesView = view === "tree" ? "list" : "tree";
    saveChangesView(changesView);
    setView(changesView);
  };

  const recordPrActivity = (number = pr?.number) => {
    if (!number) return;
    recordInboxSelfActivity({
      provider: "github",
      kind: "pr",
      number,
      projectPath: cwd,
    });
  };

  const confirmDefault = async (kind: "push" | "pr") => {
    return withGitPanelRuntime(cwd, async () => {
      if (!onDefault || !index?.branch) return true;
      const branch = index.branch;
      return confirmGitAction(defaultBranchCopy(kind, branch));
    });
  };

  const run = async (
    file: GitChangedFile,
    action: "stage" | "unstage" | "discard",
    confirmed = false,
    optimisticIndex?: GitDiffIndex,
  ) => {
    return withGitPanelRuntime(cwd, async () => {
      const queue = fileActions.current;
      // File actions queue behind each other; any other action holds them off.
      if (gitPanelRuntime(cwd).state.busy && queue.size === 0) return;
      if (action === "discard" && !confirmed) {
        const ok = await confirmDiscardFile(file);
        if (!ok) return;
      }
      if (gitPanelRuntime(cwd).state.busy && queue.size === 0) return;
      if (queue.size === 0) setGitFeedback(cwd, null);
      queue.size += 1;
      queue.paths.push(file.path);
      generationMutation.version++;
      setBusy(file.relative);
      setPending(ACTION_LABEL[action]);
      // The row moves at once; the reload below confirms it or puts it back.
      if (index) showOptimistic(optimisticIndex ?? applyIndexAction(index, action, file.relative));
      // One git command at a time: two would fight over the index lock.
      const task = queue.tail.then(async () => {
        try {
          if (action === "stage") await gitStageFile(cwd, file.relative);
          else if (action === "unstage") await gitUnstageFile(cwd, file.relative);
          else await gitDiscardFile(cwd, file.relative);
        } catch (error) {
          fail(
            error,
            action === "stage"
              ? t("Couldn’t stage changes")
              : action === "unstage"
                ? t("Couldn’t unstage changes")
                : t("Couldn’t discard changes"),
          );
        }
      });
      queue.tail = task;
      await task;
      queue.size -= 1;
      if (queue.size > 0) return;
      // Reloading earlier would put back the rows of actions still queued.
      onMutated(queue.paths.splice(0), "index");
      setBusy(null);
      setPending(null);
    });
  };

  const runSelection = async (
    selectedFiles: GitChangedFile[],
    action: "stage" | "unstage" | "discard",
  ) => {
    return withGitPanelRuntime(cwd, async () => {
      if (!selectedFiles.length) return;
      if (selectedFiles.length === 1) return run(selectedFiles[0], action);
      const queue = fileActions.current;
      if (gitPanelRuntime(cwd).state.busy && queue.size === 0) return;
      if (action === "discard") {
        const ok = await confirmGitAction(discardSelectedCopy(selectedFiles.length));
        if (!ok || (gitPanelRuntime(cwd).state.busy && queue.size === 0)) return;
      }
      if (queue.size === 0) setGitFeedback(cwd, null);
      queue.size += 1;
      queue.paths.push(...selectedFiles.map((file) => file.path));
      generationMutation.version++;
      setBusy(action);
      setPending(ACTION_LABEL[action]);
      if (index) {
        showOptimistic(
          applyIndexAction(index, action, new Set(selectedFiles.map((file) => file.relative))),
        );
      }
      const task = queue.tail.then(async () => {
        try {
          const paths = selectedFiles.map((file) => file.relative);
          if (action === "stage") await gitStageFiles(cwd, paths);
          else if (action === "unstage") await gitUnstageFiles(cwd, paths);
          else await gitDiscardFiles(cwd, paths);
        } catch (error) {
          fail(
            error,
            action === "stage"
              ? t("Couldn’t stage changes")
              : action === "unstage"
                ? t("Couldn’t unstage changes")
                : t("Couldn’t discard changes"),
          );
        }
      });
      queue.tail = task;
      await task;
      queue.size -= 1;
      if (queue.size > 0) return;
      onMutated(queue.paths.splice(0), "index");
      setBusy(null);
      setPending(null);
    });
  };

  const runAll = async (action: "stage" | "unstage" | "discard") => {
    return withGitPanelRuntime(cwd, async () => {
      if (gitPanelRuntime(cwd).state.busy) return;
      // A filter limits every bulk action to the rows on screen; otherwise bulk
      // actions cover the whole repository, including submodule pointers.
      const targets = activeFileQuery
        ? action === "unstage"
          ? visibleStaged
          : visibleUnstaged
        : files.filter((file) => (action === "unstage" ? file.staged : file.unstaged));
      if (activeFileQuery && targets.length === 0) return;
      if (action === "discard") {
        const n = targets.length;
        if (n === 0) return;
        const only = targets[0];
        const untrackedOnly = n === 1 && only?.status === "untracked";
        const ok = await confirmGitAction(
          discardUnstagedCopy(n, only && basename(only.relative), untrackedOnly),
        );
        if (!ok) return;
      }
      if (gitPanelRuntime(cwd).state.busy) return;
      setGitFeedback(cwd, null);
      setBusy(action);
      const discarded = action === "discard" ? targets.map((file) => file.path) : undefined;
      const shown = activeFileQuery ? targets.map((file) => file.relative) : undefined;
      generationMutation.version++;
      if (index) showOptimistic(applyIndexAction(index, action, shown && new Set(shown)));
      try {
        if (shown) {
          if (action === "stage") await gitStageFiles(cwd, shown);
          else if (action === "unstage") await gitUnstageFiles(cwd, shown);
          else await gitDiscardFiles(cwd, shown);
        } else if (action === "stage") await gitStageAll(cwd);
        else if (action === "unstage") await gitUnstageAll(cwd);
        else await gitDiscardAll(cwd);
        onMutated(discarded, "index");
      } catch (error) {
        onMutated(discarded, "index");
        fail(
          error,
          action === "stage"
            ? t("Couldn’t stage changes")
            : action === "unstage"
              ? t("Couldn’t unstage changes")
              : t("Couldn’t discard changes"),
        );
      } finally {
        setBusy(null);
      }
    });
  };

  const runFolder = async (relative: string, action: "stage" | "unstage") => {
    return withGitPanelRuntime(cwd, async () => {
      const queue = fileActions.current;
      if (gitPanelRuntime(cwd).state.busy && queue.size === 0) return;
      if (queue.size === 0) setGitFeedback(cwd, null);
      queue.size += 1;
      generationMutation.version++;
      queue.paths.push(
        ...files
          .filter((file) => file.relative.startsWith(`${relative}/`))
          .map((file) => file.path),
      );
      setBusy(`folder:${action}:${relative}`);
      setPending(ACTION_LABEL[action]);
      // Share the existing index mutation queue with single-file actions.
      const task = queue.tail.then(async () => {
        try {
          if (action === "stage") await gitStageFile(cwd, relative);
          else await gitUnstageFile(cwd, relative);
        } catch (error) {
          fail(
            error,
            action === "stage" ? t("Couldn’t stage changes") : t("Couldn’t unstage changes"),
          );
        }
      });
      queue.tail = task;
      await task;
      queue.size -= 1;
      if (queue.size > 0) return;
      // Also refresh after failure: Git may have partially changed the index.
      onMutated(queue.paths.splice(0), "index");
      setBusy(null);
      setPending(null);
    });
  };

  const toggleAmend = async () => {
    return withGitPanelRuntime(cwd, async () => {
      setMenuOpen(false);
      await toggleAmendDraft();
    });
  };

  const confirmAmend = async (amending: boolean) => {
    return withGitPanelRuntime(cwd, async () => {
      if (!amending || !index?.headPushed) return true;
      return confirmGitAction(amendPushedCopy());
    });
  };

  /**
   * `options` come from the header menu, which picks what to stage, whether to
   * amend, and whether to sign off. Without them this is the Commit button.
   */
  const commit = async (push: boolean, createPr = false, options?: CommitMenuOptions) => {
    return withGitPanelRuntime(cwd, async () => {
      const amending = options ? options.amend : amend;
      if (runtime.state.generating || generateAbortRef.current) return;
      if (options ? busy : !canCommit) return;
      if (blockedMessage) return;
      if (!message.trim() && !amending) {
        messageRef.current?.focus();
        return;
      }
      if ((push || createPr) && !(await confirmDefault(createPr ? "pr" : "push"))) {
        return;
      }
      if (!(await confirmAmend(amending))) return;
      // Nothing staged: Commit takes everything, but amending never sweeps in
      // files the user did not stage.
      const stageAll =
        options?.scope === "all" ||
        ((options?.scope ?? "smart") === "smart" && !amending && !hasStaged);
      if (runtime.state.busy || runtime.state.generating || generateAbortRef.current) return;
      setGitFeedback(cwd, null);
      setBusy(createPr ? "pr" : "commit");
      setPending(t("Committing…"));
      setMenuOpen(false);
      let committed = false;
      let pushed = false;
      try {
        // A filter keeps the hidden files out of the commit.
        const shown = activeFileQuery ? visibleUnstaged.map((file) => file.relative) : undefined;
        if (stageAll) {
          if (!shown) await gitStageAll(cwd);
          else if (shown.length > 0) await gitStageFiles(cwd, shown);
        }
        // Amending with an empty box keeps the message the commit already has.
        const text = message.trim() || (await gitHeadMessage(cwd));
        await gitCommit(cwd, text, amending, options?.signoff ?? false);
        committed = true;
        // Update the list and its tab totals together once the commit succeeds.
        const committedIndex =
          index &&
          (shown && stageAll
            ? applyCommit(applyIndexAction(index, "stage", new Set(shown)), false, amending)
            : applyCommit(index, stageAll, amending));
        if (committedIndex) showOptimistic(committedIndex, { publishStats: true });
        clearDraft();
        if (push || createPr) {
          setPending(t("Pushing…"));
          await gitPush(cwd);
          pushed = true;
          recordPrActivity();
          if (committedIndex) showOptimistic(applySync(committedIndex));
        }
        onMutated();
        if (createPr) {
          setPending(t("Creating pull request…"));
          await openCreatedPr();
        }
      } catch (error) {
        if (committed)
          setGitFeedback(cwd, {
            kind: "warning",
            title: pushed
              ? t("Commit pushed; pull request creation failed")
              : t("Commit created; push failed"),
            detail: presentRemoteError(error, { explicit: true }),
            retry: () =>
              retryPublication(!pushed && (push || createPr), createPr, index?.branch ?? null),
          });
        else fail(error, t("Couldn’t commit changes"));
        onMutated();
      } finally {
        setBusy(null);
        setPending(null);
      }
    });
  };

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- publishes the committed Git operations to the imperative menu caller.
  useLayoutEffect(() => {
    actionsRef.current = {
      refreshPr: reloadPr,
      createPr,
      commit: (options) => commit(false, false, options),
      runAll,
    };
  });

  const sync = async () => {
    return withGitPanelRuntime(cwd, async () => {
      if (!index || !(canSync || canPublish)) return;
      const pushesCommits = index.ahead > 0;
      if (gitPanelRuntime(cwd).state.busy) return;
      setGitFeedback(cwd, null);
      setBusy("sync");
      try {
        if (canPublish || index.behind === 0) await gitPush(cwd);
        else if (pushesCommits) await gitSync(cwd);
        else await gitPull(cwd);
        if (pushesCommits) recordPrActivity();
        // The counts are settled now: the action must not offer the same push
        // again while the reload reads.
        showOptimistic(applySync(index));
        onMutated();
        reloadPr();
      } catch (error) {
        fail(error, canPublish ? t("Couldn’t publish branch") : t("Couldn’t synchronize changes"));
        onMutated();
      } finally {
        setBusy(null);
      }
    });
  };

  // `commitSummary` is the owner's explicit choice after generation failed; it is never a silent fallback.
  async function openCreatedPr(commitSummary = false) {
    return withGitPanelRuntime(cwd, async () => {
      let content;
      if (commitSummary) content = await prContentFromCommits(cwd);
      else {
        const controller = new AbortController();
        prGeneration.current = controller;
        content = await generatePrContent(
          cwd,
          textHarness,
          generationChoice,
          undefined,
          controller.signal,
        );
      }
      if (!content) throw new PrGenerationError(new Error("No text provider returned content"));
      const url = await gitPrCreate(cwd, content.title, content.body, content.base, content.head);
      const number = Number(/\/pull\/(\d+)(?:[/?#]|$)/.exec(url)?.[1]);
      if (Number.isInteger(number) && number > 0) recordPrActivity(number);
      reloadPr();
      try {
        await openExternal(url.trim());
        setGitFeedback(cwd, {
          kind: "success",
          get title() {
            return t("Pull request created");
          },
          url: url.trim(),
        });
      } catch (error) {
        setGitFeedback(cwd, {
          kind: "warning",
          get title() {
            return t("Pull request created; couldn’t open the link");
          },
          detail: presentRemoteError(error, { explicit: true }),
          url: url.trim(),
        });
      }
    });
  }

  /** A failed description is explained without provider text and offers the commit summary as an explicit choice. */
  function publicationFailure(error: unknown, again: (commitSummary: boolean) => Promise<void>) {
    if (!(error instanceof PrGenerationError))
      return { detail: presentRemoteError(error, { explicit: true }) };
    return {
      detail: t(
        "The pull request description couldn’t be generated. Retry, choose another model, or create it from the commit summary.",
      ),
      alternate: { label: t("Create with commit summary"), run: () => again(true) },
    };
  }

  async function retryPublication(
    push: boolean,
    createPr: boolean,
    branch: string | null,
    commitSummary = false,
  ) {
    return withGitPanelRuntime(cwd, async () => {
      let remainingPush = push;
      try {
        await withGitOperation(
          cwd,
          push ? t("Pushing…") : t("Creating pull request…"),
          async () => {
            const current = await gitDiffIndex(cwd);
            if (current.branch !== branch)
              throw new Error(
                t("The branch changed. Review the current branch before publishing."),
              );
            if (remainingPush) {
              await gitPush(cwd);
              remainingPush = false;
            }
            if (createPr) {
              // A Host without the pull request service cannot tell; creating stays allowed.
              const existing = (await pullRequestsServed(cwd))
                ? await readPullRequestForBranch(cwd)
                : null;
              if (existing?.state === "open")
                setGitFeedback(cwd, {
                  kind: "success",
                  get title() {
                    return t("Pull request already exists");
                  },
                  url: existing.url,
                });
              else await openCreatedPr(commitSummary);
            }
          },
        );
      } catch (error) {
        setGitFeedback(cwd, {
          kind: "warning",
          title: remainingPush ? t("Commit created; push failed") : t("Publication incomplete"),
          ...publicationFailure(error, (summary) =>
            retryPublication(remainingPush, createPr, branch, summary),
          ),
          retry: () => retryPublication(remainingPush, createPr, branch),
        });
      } finally {
        onMutated();
        reloadPr();
      }
    });
  }

  const createPr = async () => {
    return withGitPanelRuntime(cwd, async () => {
      if (!canCreatePr) return;
      if (!(await confirmDefault("pr"))) return;
      if (gitPanelRuntime(cwd).state.busy) return;
      setGitFeedback(cwd, null);
      setBusy("pr");
      let pushed = false;
      try {
        if ((index?.ahead ?? 0) > 0) {
          setPending(t("Pushing…"));
          await gitPush(cwd);
          pushed = true;
          if (index) showOptimistic(applySync(index));
        }
        setPending(t("Creating pull request…"));
        await openCreatedPr();
        onMutated();
      } catch (error) {
        setGitFeedback(cwd, {
          kind: pushed ? "warning" : "error",
          title: pushed
            ? t("Branch pushed; pull request creation failed")
            : t("Couldn’t create pull request"),
          ...publicationFailure(error, (summary) =>
            retryPublication(
              !pushed && (index?.ahead ?? 0) > 0,
              true,
              index?.branch ?? null,
              summary,
            ),
          ),
          retry: () =>
            retryPublication(!pushed && (index?.ahead ?? 0) > 0, true, index?.branch ?? null),
        });
        onMutated();
      } finally {
        setBusy(null);
        setPending(null);
      }
    });
  };

  const hasCommitDraftOrChanges =
    files.length > 0 ||
    conflicts.length > 0 ||
    amend ||
    Boolean(message.trim()) ||
    generating ||
    Boolean(generationResult);
  const hasSecondaryAction = canSync || canPublish || canCreatePr || canViewPr;
  const compactClean =
    !fill &&
    !!index &&
    index.repository !== false &&
    !hasCommitDraftOrChanges &&
    !checking &&
    !divergedUpstream &&
    !hasSecondaryAction &&
    !busy;
  const showActionBar = !!index && index.repository !== false && !compactClean;
  const canPreview = canGenerate && conflicts.length === 0 && !generating;
  const preview = () => void generate("preview");
  // When an idle clean branch leads with Publish/Push/Create PR, hide the empty commit textarea
  // so the user isn't shown an unused commit form above a clean branch action.
  const showMessageField = hasCommitDraftOrChanges || committing || !hasSecondaryAction;

  const commitBar = showActionBar ? (
    <div
      {...surfaceAttributes(
        fill ? { frame: "pane", edge: "top" } : {},
        fill ? styles.commitBar : "shrink-0",
      )}
      data-git-commit-bar=""
    >
      {/* No repository data yet or a failed first read: there is nothing to commit, so no form. */}
      <div className="flex flex-col gap-1.5 p-2">
        {showMessageField ? (
          <div className="relative min-w-0">
            <TextareaField
              label={t("Commit message")}
              hideLabel
              fieldClassName={styles.messageField}
              textSize="caption"
              ref={messageRef}
              fieldSize="sm"
              minRows={1}
              maxRows={8}
              autosize
              value={message}
              placeholder={
                amend
                  ? t("Amend message ({p0}↩ to amend)", { p0: MOD })
                  : compactHeader
                    ? appT("Message")
                    : t("Commit message")
              }
              disabled={!canEditMessage}
              onChange={(event) => setMessage(event.target.value)}
              onKeyDown={(event) => {
                if ((event.metaKey || event.ctrlKey) && event.key === "Enter" && canCommit) {
                  event.preventDefault();
                  void commit(false);
                }
              }}
              className={styles.message}
              endAdornment={
                <GitCommitGenerationActions
                  key={cwd}
                  cwd={cwd}
                  preferred={textHarness}
                  choice={commitGenerationChoice}
                  onChange={setCommitGenerationChoice}
                  canGenerate={canGenerate}
                  generating={generating}
                  generate={() => void generate()}
                  cancel={cancelGenerate}
                />
              }
            />
          </div>
        ) : null}
        <div className="flex min-w-0 items-center gap-1">
          <div className="min-w-0 flex-1">
            <GitCommitActions
              index={index ?? null}
              pr={pr}
              busy={busy}
              pending={pending}
              hasRemote={hasRemote}
              hasOpenPr={hasOpenPr}
              onDefault={onDefault}
              amend={amend}
              commitIntent={commitIntent}
              canCommit={canCommit}
              blockedReason={blockedMessage}
              canCommitPush={canCommitPush}
              canCommitPushPr={canCommitPushPr}
              canSync={canSync}
              canPublish={canPublish}
              canCreatePr={canCreatePr}
              canViewPr={canViewPr}
              canOpenMenu={canOpenMenu}
              menuOpen={menuOpen}
              onMenuOpenChange={setMenuOpen}
              onCommit={(push, createPr) => void commit(push, createPr)}
              onToggleAmend={() => void toggleAmend()}
              onSummarize={fill && canPreview ? preview : undefined}
              onSync={() => void sync()}
              onCreatePr={() => void createPr()}
              onViewPr={() => {
                if (pr?.url) openPullRequestLink(cwd, pr.url, openPullRequest);
              }}
            />
          </div>
          {files.length > 0 || conflicts.length > 0 ? (
            <DecisionAssistTrigger<{
              cwd: string;
              branchName: string;
              message: string;
              conflicts: string[];
              files: { status: string; relative: string }[];
            }>
              kind="git"
              iconOnly
              size="sm"
              label={appT("Suggest task from changes")}
              cwd={cwd}
              scopeKey={`${cwd}:${index?.branch ?? ""}`}
              buildDraft={() => ({
                ...buildGitAssistDraft({
                  branch: index?.branch,
                  ahead: index?.ahead,
                  behind: index?.behind,
                  files,
                  conflicts: conflicts.map((c) => c.relative),
                  commitDraft: message,
                  labels: {
                    createFixTask: appT("Create fix task"),
                    createReviewTask: appT("Create review task"),
                    createFollowupTask: appT("Create follow-up task"),
                    commitDirectly: appT("Commit directly"),
                  },
                }),
                snapshot: {
                  cwd,
                  branchName: index?.branch ?? "",
                  message: message.trim(),
                  conflicts: conflicts.map((c) => c.relative),
                  files: files
                    .slice(0, 25)
                    .map((f) => ({ status: f.status, relative: f.relative })),
                },
              })}
              onApply={(choiceId, snap) => {
                if (choiceId === "commit_directly") {
                  messageRef.current?.focus();
                  return;
                }
                if (!snap || snap.cwd !== cwd) return;
                const choice = defaultSessionChoice();
                const branchName = snap.branchName;
                const prefix =
                  choiceId === "create_fix_task"
                    ? appT("Fix changes")
                    : choiceId === "create_review_task"
                      ? appT("Review changes")
                      : appT("Follow up on changes");
                const titleText = branchName ? `${prefix}: ${branchName}` : prefix;
                const changedList = [
                  ...snap.conflicts.map((relative) => `- [conflict] ${relative}`),
                  ...snap.files.map((f) => `- [${f.status}] ${f.relative}`),
                ].join("\n");
                const body = [
                  branchName ? `${appT("Branch")}: ${branchName}` : "",
                  snap.message ? `${appT("Summary")}: ${snap.message}` : "",
                  changedList,
                ]
                  .filter(Boolean)
                  .join("\n\n");
                setGitTaskDraft(
                  newComposerDraft({
                    ...newTaskDraft(snap.cwd, choice.harness, choice.model),
                    title: titleText,
                    prompt: body,
                    request: body,
                    origin: { kind: "board" },
                  }),
                );
              }}
            />
          ) : null}
        </div>
      </div>
      {notices}
    </div>
  ) : notices ? (
    <div {...surfaceAttributes({ frame: fill ? "pane" : undefined, edge: "bottom" }, "shrink-0")}>
      {notices}
    </div>
  ) : null;
  return (
    <aside className={`flex min-h-0 min-w-0 flex-col ${fill ? "flex-1" : "shrink-0"}`}>
      {!fill ? commitBar : null}
      {prLoading ? null : prError ? (
        <GitFeedback title={t("Couldn’t check pull request")} detail={prError} onRetry={reloadPr} />
      ) : null}
      {loadError && !failure && !(!index && isMissingPathError(loadError)) ? (
        <GitFeedback
          title={t("Couldn’t load Git changes")}
          detail={loadError}
          stale={!!index}
          onRetry={() => onMutated()}
        />
      ) : null}
      {failure ? (
        <RemoteLoadError cwd={cwd} failure={failure} stale={!!index} onRetry={() => onMutated()} />
      ) : null}
      {filterAnchor ? (
        <Popover
          anchor={filterAnchor}
          side="bottom"
          align="end"
          width={280}
          kind="dialog"
          aria-label={t("Filter changed files")}
          onDismiss={(reason) => {
            if (reason === "escape") filterAnchor.focus({ preventScroll: true });
            setFilterAnchor(null);
          }}
          variant="panel"
        >
          <SearchInput
            type="search"
            appearance="field"
            standalone
            autoFocus
            value={fileQuery}
            aria-label={t("File or folder name")}
            placeholder={t("File or folder name")}
            onChange={(event) => setFileQuery(event.target.value)}
            containerClassName="w-full"
          />
          <Button
            size="sm"
            variant="ghost"
            motion="none"
            disabled={!fileQuery}
            disabledReason={fileQuery ? undefined : t("No file filter is applied.")}
            onClick={() => setFileQuery("")}
            className="mt-2"
          >
            {t("Reset filters")}
          </Button>
        </Popover>
      ) : null}
      <div
        // A grouped repository's files scroll within at most the visible overview height, so
        // a long list never pushes the other repositories out of reach; wheel gestures chain
        // to the overview list at either end.
        ref={fill ? lockOverscroll : undefined}
        data-git-file-list=""
        className={`min-h-0 py-1 ${fill ? "flex-1 overflow-y-auto overscroll-none" : `shrink-0 ${styles.sectionFiles}`} ${failure ? "opacity-60" : ""}`}
      >
        {generationResult ? (
          <GitCommitGenerationNotice
            result={generationResult}
            onUse={useGeneratedMessage}
            onDismiss={dismissGenerationResult}
            disabled={!canEditMessage}
            onRetry={canPreview ? preview : undefined}
          />
        ) : null}
        {files.length === 0 &&
        conflicts.length === 0 &&
        index?.repository !== false &&
        !failure &&
        !loadError &&
        !localPreview &&
        (!index || checking) ? (
          // A cached empty list may be stale until the entry read answers.
          <LoadingText delay={!index} inset="row">
            {t("Loading changes…")}
          </LoadingText>
        ) : files.length === 0 && conflicts.length === 0 ? (
          localPreview || (index && index.repository !== false) ? (
            <div className="flex items-center gap-1.5 px-2.5 py-2">
              {divergedUpstream ? (
                <GitBranch aria-hidden className="icon-xs shrink-0" tone="warning" />
              ) : (
                <CheckCircle aria-hidden className="icon-xs shrink-0" tone="success" />
              )}
              <Text size="caption" tone="secondary" truncate>
                {divergedUpstream
                  ? t("Diverged from {p0}", { p0: divergedUpstream })
                  : t("No uncommitted changes")}
              </Text>
              {index?.head && !amend ? (
                <Button
                  size="xs"
                  variant="ghost"
                  motion="none"
                  className="ms-auto shrink-0"
                  onClick={() => void toggleAmend()}
                >
                  {t("Amend")}
                </Button>
              ) : null}
            </div>
          ) : null
        ) : (
          <>
            {conflicts.length > 0 ? (
              <FileSection
                title={t("Merge conflicts")}
                count={conflicts.length}
                open={conflictsExpanded}
                onToggle={() => {
                  conflictsOpen = !conflictsExpanded;
                  setConflictsExpanded(conflictsOpen);
                }}
                headerActions={[
                  {
                    get title() {
                      return t("Accept All Current");
                    },
                    icon: <PanelLeft className="icon-sm" strokeWidth={1.5} />,
                    onClick: () => void conflictActions.acceptAll(conflicts, "ours"),
                  },
                  {
                    get title() {
                      return t("Accept All Incoming");
                    },
                    icon: <PanelRight className="icon-sm" strokeWidth={1.5} />,
                    onClick: () => void conflictActions.acceptAll(conflicts, "theirs"),
                  },
                ]}
              >
                <GitConflictRows
                  rows={conflicts}
                  selected={selected}
                  busy={busy}
                  canCompare={canCompare}
                  onOpen={(row, pin) =>
                    (onOpenInEditor ?? ((path, pinned) => onOpenFile(path, "unstaged", pinned)))(
                      row.path,
                      pin,
                    )
                  }
                  pendingComparison={comparison.pending}
                  onCompare={(row) => comparison.request(row.relative)}
                  onChoose={(row, choice) => void conflictActions.choose(row, choice)}
                  onMarkResolved={(row) => void conflictActions.markResolved(row)}
                />
              </FileSection>
            ) : null}
            {staged.length > 0 ? (
              <FileSection
                title={fill ? appT("Staged") : t("Staged Changes")}
                count={staged.length}
                countLabel={
                  deferredFileQuery ? `${visibleStaged.length} / ${staged.length}` : undefined
                }
                headerExtra={fileFilter}
                open={stagedExpanded}
                onToggle={() => {
                  stagedOpen = !stagedExpanded;
                  setStagedExpanded(stagedOpen);
                }}
                view={view}
                onToggleView={toggleView}
                headerActions={[
                  {
                    get title() {
                      return t("Open All Changes");
                    },
                    icon: <FileDiff className="icon-sm" strokeWidth={1.5} />,
                    onClick: () => onOpenAllChanges("staged"),
                  },
                  {
                    get title() {
                      return deferredFileQuery
                        ? t("Unstage {p0} shown", { p0: visibleStaged.length })
                        : t("Unstage All Changes");
                    },
                    icon: <Minus className="icon-sm" strokeWidth={1.5} />,
                    onClick: () => void runAll("unstage"),
                  },
                ]}
              >
                <ChangeList
                  files={visibleStaged}
                  onOpenInEditor={onOpenInEditor}
                  view={view}
                  kind="staged"
                  selected={selected}
                  selectedKind={selectedKind}
                  busy={busy}
                  onOpenFile={onOpenFile}
                  onAction={run}
                  onSelectionAction={runSelection}
                  key={`${cwd}:staged`}
                  onFolderAction={runFolder}
                />
              </FileSection>
            ) : null}
            {unstaged.length > 0 ? (
              <FileSection
                title={fill ? appT("Unstaged") : t("Changes")}
                count={unstaged.length}
                countLabel={
                  deferredFileQuery ? `${visibleUnstaged.length} / ${unstaged.length}` : undefined
                }
                headerExtra={staged.length === 0 ? fileFilter : undefined}
                open={changesExpanded}
                onToggle={() => {
                  changesOpen = !changesExpanded;
                  setChangesExpanded(changesOpen);
                }}
                view={view}
                onToggleView={staged.length === 0 ? toggleView : undefined}
                headerActions={[
                  {
                    get title() {
                      return t("Open All Changes");
                    },
                    icon: <FileDiff className="icon-sm" strokeWidth={1.5} />,
                    onClick: () => onOpenAllChanges("unstaged"),
                  },
                  {
                    get title() {
                      return deferredFileQuery
                        ? t("Discard {p0} shown", { p0: visibleUnstaged.length })
                        : t("Discard All Changes");
                    },
                    icon: <Undo2 className="icon-sm" strokeWidth={1.5} />,
                    onClick: () => void runAll("discard"),
                  },
                  {
                    get title() {
                      return deferredFileQuery
                        ? t("Stage {p0} shown", { p0: visibleUnstaged.length })
                        : t("Stage all changes");
                    },
                    icon: <Plus className="icon-sm" strokeWidth={1.5} />,
                    onClick: () => void runAll("stage"),
                  },
                ]}
              >
                <ChangeList
                  files={visibleUnstaged}
                  onOpenInEditor={onOpenInEditor}
                  view={view}
                  kind="unstaged"
                  selected={selected}
                  selectedKind={selectedKind}
                  busy={busy}
                  onOpenFile={onOpenFile}
                  onAction={run}
                  onSelectionAction={runSelection}
                  key={`${cwd}:unstaged`}
                  onFolderAction={runFolder}
                />
              </FileSection>
            ) : null}
            {pointers.length > 0 ? (
              <InlineMessage tone="info" inset="row">
                {t("Submodule pointer changes: {p0}, shown on their submodule rows.", {
                  p0: pointers.length,
                })}
              </InlineMessage>
            ) : null}
          </>
        )}
      </div>
      {fill ? commitBar : null}
      <Suspense fallback={null}>
        {comparison.open ? (
          <GitConflictCompare
            cwd={cwd}
            relative={comparison.open}
            onClose={() => comparison.request(null)}
          />
        ) : null}
      </Suspense>
      {gitTaskDraft ? (
        <GitTaskComposerDialog
          draft={gitTaskDraft}
          onClose={() => setGitTaskDraft(null)}
          onSaved={(title) => {
            setGitTaskDraft(null);
            setGitFeedback(cwd, {
              kind: "success",
              title: appT("Created task: {p0}", { p0: title }),
            });
          }}
        />
      ) : null}
    </aside>
  );
}

function GitTaskComposerDialog({
  draft,
  onClose,
  onSaved,
}: {
  draft: WorkComposerDraft;
  onClose: () => void;
  onSaved: (title: string) => void;
}) {
  const { machines } = useRemoteMachines(true);
  const [recents] = useState(loadRecents);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const aliveRef = useRef(true);
  const saveSeqRef = useRef(0);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Drops in-flight task-save callbacks after cancel or unmount.
  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      saveSeqRef.current += 1;
    };
  }, []);
  const handleClose = () => {
    saveSeqRef.current += 1;
    onClose();
  };
  return (
    <WorkComposerDialog
      draft={draft}
      recents={recents}
      machines={machines}
      saving={saving}
      notice={notice}
      onClose={handleClose}
      onSaveTask={(mode, nextDraft) => {
        const seq = ++saveSeqRef.current;
        setSaving(true);
        setNotice(null);
        void saveTask(machines, nextDraft, mode === "todo" ? "todo" : "queued").then(
          (saved) => {
            if (!aliveRef.current || saveSeqRef.current !== seq) return;
            setSaving(false);
            onSaved(saved.title);
          },
          (error) => {
            if (!aliveRef.current || saveSeqRef.current !== seq) return;
            setSaving(false);
            setNotice(presentRemoteError(error, { explicit: true }) ?? errorText(error));
          },
        );
      }}
      onComposed={(_, nextDraft) => {
        if (!aliveRef.current) return;
        onSaved(nextDraft.title || draft.title);
      }}
    />
  );
}
