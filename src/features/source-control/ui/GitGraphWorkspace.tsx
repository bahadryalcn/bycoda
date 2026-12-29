import { presentRemoteError } from "../../connections/public/remoteFailure";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { Text } from "../../../shared/ui/Text";
import { Button } from "../../../shared/ui/Button";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { t, useLocale } from "../../../shared/i18n/git";
import { useFormat } from "../../../shared/i18n";
import { fileCountLabel } from "../model/gitGraphDisplay";
import {
  gitConflicts,
  gitDiffIndex,
  gitFetch,
  gitOperationState,
  gitPull,
  gitPush,
  gitStash,
  gitStageAll,
  gitUnstageAll,
  notifyGitChanged,
  subscribeGitChanged,
  type GitFileDiffKind,
  type GitHistoryCommit,
} from "../../../platform/tauri/fs";
import {
  Archive,
  ArrowDown,
  ArrowDownCircle,
  CloudUpload,
  GitBranch,
  Minus,
  MoreHorizontal,
  PanelLeft,
  Plus,
} from "../../../shared/ui/icons";
import { DropdownMenu } from "../../../shared/ui/DropdownMenu";
import { LoadingText } from "../../../shared/ui/LoadingText";
import { PaneHeader } from "../../../shared/ui/PaneHeader";
import { Sash } from "../../../shared/ui/Sash";
import { MiddleTruncate } from "../../../shared/ui/MiddleTruncate";
import { Tooltip } from "../../../shared/ui/Tooltip";
import {
  GIT_ACTIONS,
  GIT_CONFLICTS,
  useRemoteSupports,
} from "../../connections/public/remoteCapabilities";
import { useGitResource } from "../hooks/useGitResource";
import { setGitFeedback, useGitPanelState, withGitOperation } from "../model/gitPanelState";
import { invalidateGitIndex } from "../model/gitIndexStore";
import { invalidateWatchedFiles } from "../../files/public/fileWatch";
import { confirmGitAction } from "../model/gitConfirmation";
import { discardConflictCopy } from "./gitConfirmCopy";
import { GitGraphBranches, type GraphRunOptions } from "./GitGraphBranches";
import { GitGraphCommitInspector } from "./GitGraphCommitInspector";
import { GitGraphConflictEditor } from "./GitGraphConflictEditor";
import { GitChangesPanel } from "./GitChangesPanel";
import { AheadBehindCount } from "./AheadBehindCount";
import { WorkingTreeDiff } from "./WorkingTreeDiff";
import { GitStashSection } from "./GitStashSection";
import { GitFeedback } from "./GitFeedback";
import { GitOperationBanner } from "./GitOperationBanner";

type Props = {
  cwd: string;
  commit: GitHistoryCommit | null;
  commitMode?: "changes" | "blame";
  onCommitMode?: (mode: "changes" | "blame") => void;
  onCommit: (commit: GitHistoryCommit | null) => void;
  onDirty: (dirty: boolean) => void;
  onBranch: (commit: GitHistoryCommit) => void;
  /** Lets blame jump to a commit by hash; absent when the graph cannot resolve one. */
  openCommit?: { has: (sha: string) => boolean; open: (sha: string) => void };
  graph: ReactNode;
};
const ACTION = "shrink-0";
let inspectorWidth = 520;
let branchWidth = 240;
let changesHeight = 300;

type SashPaneOptions = {
  /** `vertical` sash between columns resizes a width, `horizontal` a height. */
  orientation: "vertical" | "horizontal";
  min: number;
  max: () => number;
  initial: number;
  defaultSize: number;
  /** The pane grows when the sash moves away from it (a pane at the end edge). */
  inverse?: boolean;
  onCommit: (size: number) => void;
};

/**
 * Sizes one pane from a shared `Sash`. The drag writes the pane's style directly, so the graph
 * beside it does not re-render for every frame; the size is committed to state on release.
 */
function useSashPane({
  orientation,
  min,
  max,
  initial,
  defaultSize,
  inverse = false,
  onCommit,
}: SashPaneOptions) {
  const property = orientation === "vertical" ? "width" : "height";
  const limits = useRef({ min, max });
  limits.current = { min, max };
  const commitRef = useRef(onCommit);
  commitRef.current = onCommit;
  const clamp = useCallback((value: number) => {
    const upper = Math.max(0, limits.current.max());
    return Math.min(upper, Math.max(Math.min(limits.current.min, upper), Math.round(value)));
  }, []);
  const [size, setSize] = useState(() => clamp(initial));
  const paneRef = useRef<HTMLElement | null>(null);
  const sizeRef = useRef(size);
  const start = useRef(size);
  const apply = useCallback(
    (next: number) => {
      sizeRef.current = next;
      if (paneRef.current) paneRef.current.style[property] = `${next}px`;
    },
    [property],
  );
  const setPaneRef = useCallback(
    (element: HTMLElement | null) => {
      paneRef.current = element;
      if (element) element.style[property] = `${sizeRef.current}px`;
    },
    [property],
  );
  // The size the user chose; a smaller window narrows the pane and a larger one restores it.
  const preferred = useRef(size);
  const dragging = useRef(false);
  const commit = (next: number) => {
    const value = clamp(next);
    preferred.current = value;
    apply(value);
    setSize(value);
    commitRef.current(value);
  };
  useEffect(() => {
    const resize = () => {
      if (dragging.current) return;
      const next = clamp(preferred.current);
      if (next === sizeRef.current) return;
      apply(next);
      setSize(next);
    };
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, [apply, clamp]);
  const sashProps = {
    orientation,
    value: size,
    min,
    onResizeStart: () => {
      dragging.current = true;
      start.current = sizeRef.current;
    },
    onResize: (delta: number) => apply(clamp(start.current + (inverse ? -delta : delta))),
    onResizeEnd: (delta: number, info: { cancelled: boolean }) => {
      dragging.current = false;
      commit(info.cancelled ? start.current : start.current + (inverse ? -delta : delta));
    },
    onReset: () => commit(defaultSize),
    // Separator keys: Home/End jump to the smallest/largest size (arrows stay built in).
    onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => {
      if (event.key !== "Home" && event.key !== "End") return;
      event.preventDefault();
      event.stopPropagation();
      commit(event.key === "Home" ? 0 : limits.current.max());
    },
  };
  return { size, setPaneRef, sashProps };
}

export function GitGraphWorkspace({
  cwd,
  commit,
  commitMode = "changes",
  onCommitMode,
  onCommit,
  onBranch,
  onDirty,
  openCommit,
  graph,
}: Props) {
  useLocale();
  const format = useFormat();
  const supported = useRemoteSupports(cwd, GIT_ACTIONS) === true;
  const conflictSupported = useRemoteSupports(cwd, GIT_CONFLICTS) === true;
  const [busy] = useGitPanelState(cwd, "busy");
  const [feedback] = useGitPanelState(cwd, "feedback");
  const read = useCallback(() => gitDiffIndex(cwd), [cwd]);
  const index = useGitResource(cwd, `graph-index:${cwd}`, true, read);
  const workspaceRef = useRef<HTMLDivElement>(null);
  const [compact, setCompact] = useState(false);
  // An explicit toggle survives resizing; otherwise use the space available to this workspace.
  const [rail, setRail] = useState<boolean | null>(null);
  const railVisible = rail ?? !compact;
  useEffect(() => {
    const workspace = workspaceRef.current;
    if (!workspace) return;
    const resize = () => setCompact(workspace.clientWidth < 960);
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(workspace);
    return () => observer.disconnect();
  }, []);
  const [actionAnchor, setActionAnchor] = useState<HTMLElement | null>(null);
  const branchPane = useSashPane({
    orientation: "vertical",
    min: 180,
    max: () =>
      Math.max(180, Math.min(400, (workspaceRef.current?.clientWidth ?? window.innerWidth) - 720)),
    initial: branchWidth,
    defaultSize: 240,
    onCommit: (width) => {
      branchWidth = width;
    },
  });
  const railWidth = branchPane.size;
  const changesPane = useSashPane({
    orientation: "horizontal",
    min: 180,
    max: () => Math.max(180, window.innerHeight - 350),
    initial: changesHeight,
    defaultSize: 300,
    onCommit: (height) => {
      changesHeight = height;
    },
  });
  const inspectorPane = useSashPane({
    orientation: "vertical",
    min: 360,
    max: () =>
      Math.max(
        360,
        (workspaceRef.current?.clientWidth ?? window.innerWidth) -
          (railVisible ? railWidth : 0) -
          440,
      ),
    initial: inspectorWidth,
    defaultSize: 520,
    inverse: true,
    onCommit: (width) => {
      inspectorWidth = width;
    },
  });
  const [focus, setFocus] = useState<{
    path?: string;
    kind?: GitFileDiffKind;
    request: number;
  }>({ request: 0 });
  const [conflict, setConflict] = useState<{
    path: string;
    relative: string;
  } | null>(null);
  const [dirty, setDirty] = useState(false);
  const dirtyChanged = useCallback(
    (value: boolean) => {
      setDirty(value);
      onDirty(value);
    },
    [onDirty],
  );
  useEffect(() => subscribeGitChanged(index.refresh, { cwd }), [cwd, index.refresh]);
  const changed = () => {
    invalidateGitIndex();
    index.refresh();
    invalidateWatchedFiles();
    notifyGitChanged(cwd, "refs");
  };
  const run = async (label: string, action: () => Promise<unknown>, options?: GraphRunOptions) => {
    if (!supported || busy) return false;
    if (dirty && label !== t("Saving conflict resolution…") && label !== t("Resolving conflict…")) {
      if (!(await confirmGitAction(discardConflictCopy()))) return false;
      dirtyChanged(false);
      setConflict(null);
    }
    try {
      await withGitOperation(cwd, label, action);
      return true;
    } catch (error) {
      if (!options?.inlineError) {
        setGitFeedback(cwd, {
          kind: "error",
          // The progress label names the action that failed ("Fetching…" -> "Fetching failed").
          title: t("{p0} failed", { p0: label.replace(/…$/, "") }),
          detail: presentRemoteError(error, { explicit: true }),
          retry:
            options?.retry ??
            (options?.retryable
              ? async () => {
                  await run(label, action, options);
                }
              : undefined),
        });
      }
      if (options?.revealConflicts) {
        const [op, activeConflicts] = await Promise.all([
          gitOperationState(cwd).catch(() => null),
          gitConflicts(cwd).catch(() => []),
        ]);
        if (op || activeConflicts.length > 0) onCommit(null);
      }
      return false;
    } finally {
      changed();
    }
  };
  const leaveEditor = async () => !dirty || (await confirmGitAction(discardConflictCopy()));
  const openFile = async (path: string, kind: GitFileDiffKind) => {
    if (!(await leaveEditor())) return;
    setConflict(null);
    setFocus((previous) => ({ path, kind, request: previous.request + 1 }));
  };
  const openConflict = async (path: string) => {
    if (!(await leaveEditor())) return;
    const relative =
      index.data?.conflicts?.find((file) => file.path === path)?.relative ??
      path.slice(cwd.length + 1).replace(/\\/g, "/");
    setConflict({ path, relative });
  };
  const folder = cwd.split(/[/\\]/).filter(Boolean).slice(-1)[0];
  const showBusy =
    busy &&
    !(conflict && (busy === t("Saving conflict resolution…") || busy === t("Resolving conflict…")));
  // Prefer the action for the tracked branch, or publish a branch that has no upstream yet.
  const tracking = index.data?.upstream ? index.data : null;
  const canPublish = Boolean(index.data?.remote && index.data.branch && !tracking);
  const hostReason = !supported
    ? t(
        "Update bycoda Host in Settings → Devices & sharing to use this on projects on another machine.",
      )
    : busy
      ? t("Wait for the current operation to finish")
      : undefined;
  const operationReason = index.data?.operation
    ? t("Finish the current Git operation first.")
    : undefined;
  const runPush = () => {
    const expectedBranch = index.data?.branch ?? null;
    const expectedHead = index.data?.head ?? null;
    const label = t("Pushing…");
    const retryPush = async () => {
      if (!supported || busy) return;
      try {
        const current = await gitDiffIndex(cwd);
        if (current.branch !== expectedBranch || current.head !== expectedHead) {
          setGitFeedback(cwd, {
            kind: "error",
            title: t(
              "The active branch or HEAD changed. Review the current branch before pushing.",
            ),
          });
          changed();
          return;
        }
      } catch (error) {
        setGitFeedback(cwd, {
          kind: "error",
          title: t("{p0} failed", { p0: label.replace(/…$/, "") }),
          detail: presentRemoteError(error, { explicit: true }),
          retry: retryPush,
        });
        return;
      }
      await run(label, () => gitPush(cwd), { retry: retryPush });
    };
    void run(label, () => gitPush(cwd), { retry: retryPush });
  };
  const syncActions = {
    fetch: {
      label: t("Fetch"),
      count: 0,
      reason: hostReason ?? (index.data?.remote ? undefined : t("No remotes")),
      disabled: !supported || !!busy || !index.data?.remote,
      pending: t("Fetching…"),
      run: () => void run(t("Fetching…"), () => gitFetch(cwd), { retryable: true }),
    },
    pull: {
      label: t("Pull"),
      count: tracking?.behind ?? 0,
      reason:
        hostReason ??
        (index.data?.upstream ? operationReason : t("This branch has no upstream branch.")),
      disabled: !supported || !!busy || !index.data?.upstream || !!index.data?.operation,
      pending: t("Pulling…"),
      run: () =>
        void run(t("Pulling…"), () => gitPull(cwd), { retryable: true, revealConflicts: true }),
    },
    push: {
      label: canPublish ? t("Publish Branch") : t("Push"),
      count: tracking?.ahead ?? 0,
      reason: hostReason ?? (index.data?.remote ? operationReason : t("No remotes")),
      disabled: !supported || !!busy || !index.data?.remote || !!index.data?.operation,
      pending: t("Pushing…"),
      run: () => runPush(),
    },
  };
  const primarySync: keyof typeof syncActions = tracking?.behind
    ? "pull"
    : tracking?.ahead || canPublish
      ? "push"
      : "fetch";
  const primary = syncActions[primarySync];
  const primaryPending = !!busy && busy === primary.pending;
  return (
    <Text
      ref={workspaceRef}
      as="div"
      size="inherit"
      tone="primary"
      {...surfaceAttributes({ variant: "workspace-panel" }, "flex min-h-0 min-w-0 flex-1 flex-col")}
    >
      <PaneHeader
        leading={
          <Button
            size="sm"
            iconOnly
            label={t("Toggle branches")}
            variant="ghost"
            motion="none"
            type="button"
            aria-pressed={railVisible}
            onClick={() => setRail(!railVisible)}
          >
            <PanelLeft className="icon-sm" strokeWidth={1.5} />
          </Button>
        }
        titleAs="div"
        title={
          <Tooltip label={cwd}>
            <span>{folder}</span>
          </Tooltip>
        }
        primaryAction={
          <>
            {showBusy && !primaryPending ? (
              <LoadingText className="me-1">{busy}</LoadingText>
            ) : null}
            <Button
              size="sm"
              variant="ghost"
              motion="none"
              type="button"
              disabled={primary.disabled}
              disabledReason={primary.disabled ? primary.reason : undefined}
              onClick={primary.run}
              loading={primaryPending}
              loadingLabel={primary.pending}
              className={ACTION}
            >
              {primary.label}
              {primary.count ? <span className="ms-1 tabular-nums">{primary.count}</span> : null}
            </Button>
          </>
        }
        actions={
          <>
            <Button
              size="sm"
              variant="ghost"
              motion="none"
              type="button"
              iconOnly
              label={t("Working tree actions")}
              aria-haspopup="menu"
              aria-expanded={!!actionAnchor}
              disabled={!supported || !!busy}
              disabledReason={!supported || busy ? hostReason : undefined}
              onClick={(event) => setActionAnchor(actionAnchor ? null : event.currentTarget)}
            >
              <MoreHorizontal className="icon-sm" strokeWidth={1.5} />
            </Button>
          </>
        }
      >
        <GitBranch className="icon-sm shrink-0" tone="accent" strokeWidth={1.5} />
        <Text
          as="span"
          size="caption"
          tone="inherit"
          weight="medium"
          className="flex min-w-0 max-w-44"
        >
          <MiddleTruncate className="min-w-0">
            {index.data ? (index.data.branch ?? t("Detached HEAD")) : "…"}
          </MiddleTruncate>
        </Text>
        {tracking ? (
          <AheadBehindCount ahead={tracking.ahead ?? 0} behind={tracking.behind ?? 0} />
        ) : null}
      </PaneHeader>
      {actionAnchor ? (
        <DropdownMenu
          anchor={actionAnchor}
          label={t("Working tree actions")}
          items={[
            {
              kind: "item",
              id: "stage",
              label: t("Stage all changes"),
              icon: <Plus className="icon-sm" strokeWidth={1.5} />,
              disabled:
                !!busy ||
                !index.data?.files.some((file) => file.unstaged) ||
                !!index.data?.conflicts?.length,
            },
            {
              kind: "item",
              id: "unstage",
              label: t("Unstage All Changes"),
              icon: <Minus className="icon-sm" strokeWidth={1.5} />,
              disabled: !!busy || !index.data?.files.some((file) => file.staged),
            },
            { kind: "sep" },
            {
              kind: "item",
              id: "stash",
              label: t("Stash"),
              icon: <Archive className="icon-sm" strokeWidth={1.5} />,
              disabled: !!busy || !index.data?.files.length || !!index.data?.conflicts?.length,
            },
            { kind: "sep" },
            ...(["fetch", "pull", "push"] as const)
              .filter((id) => id !== primarySync)
              .map((id) => ({
                kind: "item" as const,
                id,
                label: syncActions[id].label,
                icon:
                  id === "fetch" ? (
                    <ArrowDownCircle className="icon-sm" strokeWidth={1.5} />
                  ) : id === "pull" ? (
                    <ArrowDown className="icon-sm" strokeWidth={1.5} />
                  ) : (
                    <CloudUpload className="icon-sm" strokeWidth={1.5} />
                  ),
                disabled: syncActions[id].disabled,
              })),
          ]}
          onClose={() => setActionAnchor(null)}
          onPick={(id) => {
            setActionAnchor(null);
            if (id === "stage") void run(t("Staging…"), () => gitStageAll(cwd));
            else if (id === "unstage") void run(t("Unstaging…"), () => gitUnstageAll(cwd));
            else if (id === "stash") void run(t("Stashing…"), () => gitStash(cwd));
            else if (id === "fetch" || id === "pull" || id === "push") syncActions[id].run();
          }}
        />
      ) : null}
      {index.error ? (
        <GitFeedback
          title={t("Couldn’t load source control")}
          detail={index.error}
          onRetry={index.refresh}
        />
      ) : null}
      {feedback && commit ? (
        <GitFeedback
          kind={feedback.kind}
          title={feedback.title}
          detail={feedback.detail}
          onRetry={feedback.retry ? () => void feedback.retry?.() : undefined}
          onDismiss={() => setGitFeedback(cwd, null)}
        />
      ) : null}
      {commit && index.data?.operation ? (
        <GitOperationBanner
          cwd={cwd}
          operation={index.data.operation}
          conflictCount={index.data.conflicts?.length ?? 0}
          onChanged={changed}
        />
      ) : null}
      <div className="flex min-h-0 flex-1 overflow-x-auto">
        {railVisible ? (
          <>
            <aside
              ref={branchPane.setPaneRef}
              className="flex max-h-full min-w-45 shrink-0 flex-col overflow-hidden"
            >
              <GitGraphBranches
                cwd={cwd}
                disabled={!supported || !!busy || !!index.data?.operation}
                run={run}
              />
              <div className="max-h-[35%] shrink-0 overflow-y-auto">
                <GitStashSection
                  cwd={cwd}
                  enabled
                  hasChanges={!!index.data?.files.length}
                  onOpenCommit={onCommit}
                />
              </div>
            </aside>
            <Sash {...branchPane.sashProps} label={t("Resize branches")} />
          </>
        ) : null}
        {/* An explicitly reopened branch rail shares narrow windows with the inspector. The
            graph can yield to its compact commit column instead of pushing the inspector offscreen. */}
        <section aria-label={t("Commit graph")} className="flex min-w-45 flex-1 flex-col">
          <div {...surfaceAttributes({ frame: "pane", edge: "bottom" }, "shrink-0")}>
            <Button
              size="sm"
              variant="item"
              motion="none"
              type="button"
              pressed={!commit}
              onClick={() => onCommit(null)}
              {...surfaceAttributes(
                { radius: "none" },
                "relative flex w-full items-center justify-between gap-3 text-left",
              )}
            >
              {commit ? null : (
                <span
                  aria-hidden
                  {...surfaceAttributes(
                    { radius: "pill", tone: "accent", toneFill: "solid" },
                    "absolute inset-y-1 start-0 w-0.5",
                  )}
                />
              )}
              <Text as="span" size="inherit" tone="inherit" weight="medium">
                {t("Working tree")}
              </Text>
              <Text size="inherit" tone="secondary">
                {fileCountLabel(index.data?.files.length ?? 0, format)}
                {index.data?.conflicts?.length
                  ? `, ${t("{p0} conflicts", { p0: format.formatNumber(index.data.conflicts.length) })}`
                  : ""}
              </Text>
            </Button>
          </div>
          {graph}
        </section>
        <Sash {...inspectorPane.sashProps} label={t("Resize inspector")} />
        <aside
          ref={inspectorPane.setPaneRef}
          aria-label={t("Git inspector")}
          className="flex min-w-90 shrink-0 flex-col"
        >
          {commit ? (
            <GitGraphCommitInspector
              disabled={!supported || !!busy || !!index.data?.operation}
              key={`${cwd}:${commit.sha}`}
              cwd={cwd}
              commit={commit}
              mode={commitMode}
              onMode={onCommitMode}
              onBranch={() => onBranch(commit)}
              openCommit={openCommit}
              onClose={() => onCommit(null)}
            />
          ) : (
            <>
              <div ref={changesPane.setPaneRef} className="min-h-0 shrink-0 overflow-hidden">
                <GitChangesPanel
                  cwd={cwd}
                  enabled
                  embedded
                  selectedPath={focus.path}
                  selectedKind={focus.kind}
                  onOpenCommit={onCommit}
                  onOpenFile={(path, kind) => void openFile(path, kind)}
                  onOpenInEditor={conflictSupported ? (path) => void openConflict(path) : undefined}
                  onOpenAllChanges={(kind) => void openFile("", kind)}
                />
              </div>
              <Sash {...changesPane.sashProps} label={t("Resize changes")} />
              <div className="flex min-h-0 flex-1 flex-col">
                {conflict ? (
                  <GitGraphConflictEditor
                    key={`${cwd}:${conflict.relative}`}
                    cwd={cwd}
                    path={conflict.path}
                    relative={conflict.relative}
                    disabled={!supported || !!busy}
                    run={run}
                    onDirty={dirtyChanged}
                    onResolved={() => {
                      dirtyChanged(false);
                      setConflict(null);
                    }}
                  />
                ) : (
                  <WorkingTreeDiff
                    cwd={cwd}
                    focusPath={focus.path}
                    focusKind={focus.kind}
                    focusRequest={focus.request}
                  />
                )}
              </div>
            </>
          )}
        </aside>
      </div>
    </Text>
  );
}
