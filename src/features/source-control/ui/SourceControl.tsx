import type { HarnessId } from "../../sessions";
import type { GitFileDiffKind, GitHistoryCommit } from "../../../platform/tauri/fs";
import { GitChangesPanel } from "./GitChangesPanel";
import { WorkspaceSourceControl } from "./WorkspaceSourceControl";
import type { RepositoryReviewRequest } from "../model/workspaceRepositories";
import { useProjectWorktrees } from "../hooks/useProjectWorktrees";
import { t, useLocale } from "../../../shared/i18n/git";
import { pathKey } from "../../../shared/lib/paths";
import { useWorktreeFocus } from "../model/worktreeFocus";
import { isListedWorktree } from "../model/worktreeRows";
import { sessionCheckout } from "../model/checkoutSelection";
import type { Worktree } from "../model/worktrees";
import { InlineError } from "../../../shared/ui/InlineError";
import { useConnectionErrorShownCentrally } from "../../../shared/ui/connectionErrorGate";
import { MachineGate } from "../../connections/public/MachineUnavailable";
import { peekDiffIndex } from "../hooks/useDiffIndex";

type Props = {
  repositoryPaths?: readonly string[];
  onOpenRepository?: (request: RepositoryReviewRequest) => void;
  cwd: string;
  /** The active session's working copy; anchors the worktree overview (see SourceControl). */
  sessionCwd?: string;
  enabled: boolean;
  textHarness?: HarnessId;
  selectedPath?: string;
  selectedKind?: GitFileDiffKind;
  selectedSha?: string;
  onOpenFile: (path: string, kind: GitFileDiffKind) => void;
  onOpenInEditor?: (path: string, pin?: boolean) => void;
  onOpenAllChanges: (kind: GitFileDiffKind) => void;
  onOpenCommit: (commit: GitHistoryCommit) => void;
};

/** Source control of a project, or the shared notice while its machine cannot be asked: no
 * repository, change, branch or history read starts until the machine is available. An
 * offline machine keeps what was loaded (worktrees or changes) with its reconnect notice. */
export function SourceControl(props: Props) {
  const { cwd, sessionCwd, enabled, repositoryPaths, onOpenRepository } = props;
  const listing = enabled && !repositoryPaths?.length && !!onOpenRepository;
  // A file focused in another worktree of the session's repository must not reorder or reset
  // the worktree overview: it stays anchored to the session's checkout.
  const sessionTrees = useProjectWorktrees(sessionCwd ?? "", listing && !!sessionCwd);
  const anchored =
    !!sessionCwd &&
    pathKey(sessionCwd) !== pathKey(cwd) &&
    (sessionTrees.data?.worktrees ?? []).some(
      (tree) => isListedWorktree(tree) && pathKey(tree.path) === pathKey(cwd),
    );
  const ownTrees = useProjectWorktrees(cwd, listing && !anchored);
  const worktrees = anchored ? sessionTrees : ownTrees;
  return (
    <MachineGate cwd={cwd} hasData={() => !!worktrees.data || peekDiffIndex(cwd) !== null}>
      <SourceControlContent
        {...props}
        cwd={anchored ? sessionCwd : cwd}
        selectedCwd={cwd}
        worktrees={worktrees}
      />
    </MachineGate>
  );
}

function SourceControlContent({
  repositoryPaths,
  onOpenRepository,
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
  selectedCwd,
  worktrees: { data, error, loading, refresh },
}: Props & { selectedCwd: string; worktrees: ReturnType<typeof useProjectWorktrees> }) {
  useLocale();
  // The sidebar header is the only worktree selector; its focus is keyed by the project folder.
  const focus = useWorktreeFocus(data?.worktrees.find((tree) => tree.isMain)?.path ?? cwd);
  // A plain folder has no worktrees to list; the panel below says so once.
  const connectionShownCentrally = useConnectionErrorShownCentrally(error);
  const discoveryNotice =
    error && !connectionShownCentrally && !/not a git repository/i.test(error) ? (
      <InlineError
        inset="row"
        className="shrink-0"
        details={error}
        retry={{
          onRetry: () => void refresh(),
          pending: loading,
          disabled: !enabled,
          label: t("Retry"),
        }}
      >
        {data
          ? t("Could not refresh worktrees. Showing the last available list.")
          : t("Couldn’t load worktrees")}
      </InlineError>
    ) : null;
  const checkouts = (() => {
    const paths: string[] = [];
    const byPath: Record<string, Worktree> = {};
    for (const tree of data?.worktrees ?? []) {
      if (!isListedWorktree(tree)) continue;
      if (paths.some((path) => pathKey(path) === pathKey(tree.path))) continue;
      paths.push(tree.path);
      byPath[tree.path] = tree;
    }
    return { paths, worktrees: byPath };
  })();
  if (!repositoryPaths?.length && onOpenRepository && checkouts.paths.length > 1) {
    const activeCheckout =
      (focus && checkouts.paths.find((path) => pathKey(path) === pathKey(focus.path))) ??
      sessionCheckout(cwd, checkouts.paths) ??
      checkouts.paths[0] ??
      cwd;
    return (
      <div className="flex h-full min-h-0 flex-1 flex-col overflow-clip">
        {discoveryNotice}
        <WorkspaceSourceControl
          key={cwd}
          cwd={cwd}
          paths={checkouts.paths}
          worktrees={checkouts.worktrees}
          checkouts
          focusPath={activeCheckout}
          singleRepository
          enabled={enabled}
          textHarness={textHarness}
          selectedCwd={selectedCwd}
          selectedPath={selectedPath}
          selectedKind={selectedKind}
          selectedSha={selectedSha}
          onOpen={onOpenRepository}
          onRefresh={() => void refresh()}
        />
      </div>
    );
  }
  if (repositoryPaths?.length && onOpenRepository)
    return (
      <WorkspaceSourceControl
        key={cwd}
        cwd={cwd}
        paths={repositoryPaths}
        enabled={enabled}
        textHarness={textHarness}
        onOpen={onOpenRepository}
      />
    );
  if (onOpenRepository)
    return (
      <div className="flex h-full min-h-0 flex-1 flex-col overflow-clip">
        {discoveryNotice}
        <WorkspaceSourceControl
          key={cwd}
          cwd={cwd}
          paths={[cwd]}
          singleRepository
          enabled={enabled}
          textHarness={textHarness}
          selectedPath={selectedPath}
          selectedKind={selectedKind}
          selectedSha={selectedSha}
          onOpen={onOpenRepository}
        />
      </div>
    );
  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden">
      <GitChangesPanel
        key={cwd}
        cwd={cwd}
        enabled={enabled}
        textHarness={textHarness}
        selectedPath={selectedPath}
        selectedKind={selectedKind}
        selectedSha={selectedSha}
        onOpenFile={onOpenFile}
        onOpenInEditor={onOpenInEditor}
        onOpenAllChanges={onOpenAllChanges}
        onOpenCommit={onOpenCommit}
      />
    </div>
  );
}
