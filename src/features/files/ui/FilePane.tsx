import { EmptyState } from "../../../shared/ui/EmptyState";
import { TextareaField } from "../../../shared/ui/TextareaField";
import { Button } from "../../../shared/ui/Button";
import { t, useLocale } from "../../../shared/i18n/technical";
import { lazySurface } from "../../../shared/ui/lazySurface";
import { SurfaceLoading } from "../../../shared/ui/SurfaceLoading";
import type { PointerEvent as ReactPointerEvent } from "react";
import { memo, useSyncExternalStore } from "react";
import { MarkdownViewShell, useMarkdownMode } from "../../sessions/public/MarkdownModeToggle";
import { SurfaceTabs } from "../../workspace/ui/SurfaceTabs";
import type { WindowMovePosition } from "../../../app/model/windowTransferPopout";
import {
  isAgentTab,
  isChangesTab,
  isCommitTab,
  isPlanTab,
  isReleaseNotesTab,
  isReviewTab,
  isSessionChangesTab,
  isSubagentTab,
  isTerminalTab,
  type EditorPane,
  type FilePaneTab,
  type PaneEdge,
  type PaneTabDropPosition,
} from "../../workspace/model/layout";
import { documentKind } from "../model/documentViewer";
import { isImagePath, needsExternalViewer } from "../model/filePreview";
import { mediaKind } from "../model/mediaPreview";
import type { TerminalMetaPatch } from "../../terminal/model/terminalTab";
import type { EditorNavigationTarget, OpenFileFn } from "../../search/model/search";
import { editorPathsEqual } from "../../search/model/search";
import type { PlanBuildTarget, Session } from "../../sessions";
import { Play } from "../../../shared/ui/icons";
import { BuildTargetButton } from "../../sessions/public/SecondOpinionButton";
import { loadDiffViewer, subscribeDiffViewer } from "../../settings/public/settings";
import { AgentTabView } from "../../sessions/public/AgentTabView";
import { SubagentTabView } from "../../sessions/public/SubagentTabView";
import { usePaneSession } from "../../sessions/public/sessionsStore";
import { MarkdownPreview } from "../../sessions/public/AgentMarkdown";
import { BinaryFileView, UnsupportedFile } from "./BinaryFileView";
import { DocumentView } from "./DocumentView";
import { ReleaseNotesSurface } from "../../../app/ui/ReleaseNotesSurface";
import { isRemoteProjectPath } from "../../projects/public/recents";
import { PlanSelection } from "./PlanSelection";
import { SurfaceSelection } from "../../sessions/public/SurfaceSelection";
import { IntegrationPageDocument } from "./IntegrationPageDocument";

/** A pane that is still loading keeps its place with an indeterminate placeholder, not a blank area. */
const paneLoading = { fallback: <SurfaceLoading /> };

const CommitDiff = lazySurface(
  async () => ({
    default: (await import("../../source-control").then((entry) => entry.loadCommitDiff()))
      .CommitDiff,
  }),
  paneLoading,
);
const FileEditor = lazySurface(
  async () => ({ default: (await import("./FileEditor")).FileEditor }),
  paneLoading,
);
const WorkItemDocument = lazySurface(
  async () => ({ default: (await import("../../inbox/public/WorkItemDocument")).WorkItemDocument }),
  paneLoading,
);
const MessageThreadDocument = lazySurface(
  async () => ({
    default: (await import("../../messaging/public/MessageThreadDocument")).MessageThreadDocument,
  }),
  paneLoading,
);
const MediaView = lazySurface(
  async () => ({ default: (await import("./MediaView")).MediaView }),
  paneLoading,
);
const DelimitedFileView = lazySurface(
  async () => ({ default: (await import("./DelimitedFileView")).DelimitedFileView }),
  paneLoading,
);
const SessionChangesDiff = lazySurface(
  async () => ({
    default: (await import("../../source-control").then((entry) => entry.loadSessionChangesDiff()))
      .SessionChangesDiff,
  }),
  paneLoading,
);
const TerminalView = lazySurface(
  async () => ({ default: (await import("../../terminal/ui/TerminalView")).TerminalView }),
  paneLoading,
);
const WorkingTreeDiff = lazySurface(
  async () => ({
    default: (await import("../../source-control").then((entry) => entry.loadWorkingTreeDiff()))
      .WorkingTreeDiff,
  }),
  paneLoading,
);

type Props = {
  pane: EditorPane;
  focused: boolean;
  /** A workspace or grouped pane can stay mounted while hidden. */
  visible?: boolean;
  /** The title bar already names a standalone file, so avoid repeating it. */
  showTabs?: boolean;
  dirtyFileIds: Set<string>;
  fileErrorCounts: Map<string, number>;
  sessions: Session[];
  onFocus: (paneId: string) => void;
  onSelectFile: (paneId: string, fileId: string) => void;
  onCloseFile: (paneId: string, fileId: string) => void;
  onCloseOtherFiles: (paneId: string, fileId: string, direction?: "left" | "right") => void;
  onOpenInNewWindow?: (paneId: string, fileId: string, position?: WindowMovePosition) => void;
  onPinFile?: (fileId: string) => void;
  onDirtyChange: (fileId: string, dirty: boolean) => void;
  onErrorCountChange: (fileId: string, count: number) => void;
  onReorderFiles: (paneId: string, ids: string[]) => void;
  onMoveFile?: (
    fileId: string,
    targetPaneId: string,
    edge: PaneEdge,
    targetFileId?: string,
    position?: PaneTabDropPosition,
  ) => void;
  onOpenFile: OpenFileFn;
  onUpdatePlan: (sessionId: string, blockId: string, text: string) => void;
  onBuildPlan: (sessionId: string, blockId: string, target?: PlanBuildTarget) => void;
  editorNavigation?: EditorNavigationTarget | null;
  onPaneDragStart?: (event: ReactPointerEvent<HTMLElement>) => void;
  onTerminalMetaChange?: (fileId: string, patch: TerminalMetaPatch) => void;
};

function FilePaneComponent({
  pane,
  focused,
  visible = true,
  showTabs = true,
  dirtyFileIds,
  fileErrorCounts,
  sessions,
  onFocus,
  onSelectFile,
  onCloseFile,
  onCloseOtherFiles,
  onOpenInNewWindow,
  onPinFile,
  onDirtyChange,
  onErrorCountChange,
  onReorderFiles,
  onMoveFile,
  onOpenFile,
  onUpdatePlan,
  onBuildPlan,
  editorNavigation,
  onPaneDragStart,
  onTerminalMetaChange,
}: Props) {
  useLocale();
  const diffViewer = useSyncExternalStore(subscribeDiffViewer, loadDiffViewer, loadDiffViewer);
  const activeFile = pane.files.find((file) => file.id === pane.activeFileId);
  const sessionReview = activeFile && isSessionChangesTab(activeFile) ? activeFile : undefined;
  const unifiedReview =
    !!activeFile &&
    !sessionReview &&
    (isChangesTab(activeFile) || (diffViewer === "unified" && isReviewTab(activeFile)));
  const commitReview = !!activeFile && isCommitTab(activeFile);

  return (
    <div
      className="flex h-full min-h-0 min-w-0 flex-1 flex-col"
      onMouseDown={() => onFocus(pane.id)}
    >
      {showTabs ? (
        <SurfaceTabs
          files={pane.files}
          activeFileId={pane.activeFileId}
          dirtyFileIds={dirtyFileIds}
          fileErrorCounts={fileErrorCounts}
          onSelectFile={(fileId) => onSelectFile(pane.id, fileId)}
          onCloseFile={(fileId) => onCloseFile(pane.id, fileId)}
          onCloseOtherFiles={(fileId, direction) => onCloseOtherFiles(pane.id, fileId, direction)}
          onOpenInNewWindow={
            onOpenInNewWindow
              ? (fileId, position) => onOpenInNewWindow(pane.id, fileId, position)
              : undefined
          }
          onPinFile={onPinFile}
          onReorder={(ids) => onReorderFiles(pane.id, ids)}
          paneId={pane.id}
          onMoveFile={onMoveFile}
          onPaneDragStart={onPaneDragStart}
        />
      ) : null}
      <div className="relative min-h-0 flex-1">
        {sessionReview ? (
          <div className="absolute inset-0 h-full">
            <SessionChangesDiff
              cwd={sessionReview.cwd}
              sessionId={sessionReview.sessionChanges.sessionId}
              focusPath={sessionReview.path}
            />
          </div>
        ) : commitReview && activeFile?.commit ? (
          <div className="absolute inset-0 h-full">
            <CommitDiff cwd={activeFile.cwd} sha={activeFile.commit.sha} />
          </div>
        ) : unifiedReview && activeFile ? (
          <div className="absolute inset-0 h-full">
            <WorkingTreeDiff
              cwd={activeFile.cwd}
              focusPath={activeFile.path}
              focusKind={activeFile.changeKind}
              focusRequest={activeFile.focusRequest}
            />
          </div>
        ) : null}
        {pane.files.map((file) => {
          const kind = documentKind(file.path);
          const delimited = kind === "csv" || kind === "tsv";
          const Editor = delimited ? DelimitedFileView : FileEditor;
          if (
            isCommitTab(file) ||
            isChangesTab(file) ||
            isSessionChangesTab(file) ||
            (unifiedReview && isReviewTab(file))
          )
            return null;
          return (
            <div
              key={file.id}
              aria-hidden={file.id !== pane.activeFileId}
              className={file.id === pane.activeFileId ? "absolute inset-0 h-full" : "hidden"}
            >
              {file.integration?.source === "integration-page" ? (
                <IntegrationPageDocument key={file.integration.url} target={file.integration} />
              ) : file.integration?.source === "message" ? (
                <MessageThreadDocument
                  target={file.integration}
                  cwd={file.cwd}
                  visible={visible && file.id === pane.activeFileId}
                />
              ) : file.integration ? (
                <WorkItemDocument
                  target={file.integration}
                  cwd={file.cwd}
                  visible={visible && file.id === pane.activeFileId}
                />
              ) : isAgentTab(file) ? (
                <AgentTabView
                  title={file.path}
                  session={sessions.find((entry) => entry.id === file.agent.sessionId)}
                  visible={visible && file.id === pane.activeFileId}
                  focused={focused && file.id === pane.activeFileId}
                  onOpenFile={onOpenFile}
                />
              ) : isSubagentTab(file) ? (
                <SubagentTabView
                  fileId={file.id}
                  target={file.subagent}
                  cwd={file.cwd}
                  projectCwd={file.projectCwd}
                  visible={visible && file.id === pane.activeFileId}
                  onOpenFile={onOpenFile}
                />
              ) : isPlanTab(file) ? (
                <PlanSurface
                  file={file}
                  active={visible && focused && file.id === pane.activeFileId}
                  visible={visible && file.id === pane.activeFileId}
                  sessions={sessions}
                  onOpenFile={onOpenFile}
                  onUpdatePlan={onUpdatePlan}
                  onBuildPlan={onBuildPlan}
                />
              ) : isReleaseNotesTab(file) ? (
                <ReleaseNotesSurface source={file.releaseNotes} />
              ) : isTerminalTab(file) ? (
                <TerminalView
                  id={file.id}
                  cwd={file.cwd}
                  profile={file.shellProfile}
                  active={focused && file.id === pane.activeFileId}
                  onMetaChange={(patch) => onTerminalMetaChange?.(file.id, patch)}
                />
              ) : !file.recoveredEditorDraft && !file.review && needsExternalViewer(file.path) ? (
                <UnsupportedFile path={file.path} />
              ) : isImagePath(file.path) && !file.recoveredEditorDraft ? (
                <BinaryFileView path={file.path} cwd={file.cwd} />
              ) : mediaKind(file.path) && !file.recoveredEditorDraft ? (
                <MediaView
                  path={file.path}
                  active={file.id === pane.activeFileId}
                  visible={visible && file.id === pane.activeFileId}
                />
              ) : kind && !delimited && !file.recoveredEditorDraft ? (
                <DocumentView
                  path={file.path}
                  cwd={file.cwd}
                  visible={visible && file.id === pane.activeFileId}
                />
              ) : (
                <Editor
                  documentId={file.id}
                  recoveredEditorDraft={file.recoveredEditorDraft}
                  path={file.path}
                  cwd={file.cwd}
                  showDiff={!!file.review}
                  changeKind={file.changeKind}
                  active={visible && focused && file.id === pane.activeFileId}
                  shown={visible && file.id === pane.activeFileId}
                  navigation={
                    editorNavigation && editorPathsEqual(file.path, editorNavigation.path)
                      ? editorNavigation
                      : null
                  }
                  onDirtyChange={(_path, dirty) => onDirtyChange(file.id, dirty)}
                  onErrorCountChange={(_path, count) => onErrorCountChange(file.id, count)}
                  onOpenFile={onOpenFile}
                />
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export const FilePane = memo(FilePaneComponent, (previous, next) => {
  if (
    previous.pane !== next.pane ||
    previous.focused !== next.focused ||
    previous.visible !== next.visible ||
    previous.showTabs !== next.showTabs ||
    previous.dirtyFileIds !== next.dirtyFileIds ||
    previous.fileErrorCounts !== next.fileErrorCounts ||
    previous.onFocus !== next.onFocus ||
    previous.onSelectFile !== next.onSelectFile ||
    previous.onCloseFile !== next.onCloseFile ||
    previous.onCloseOtherFiles !== next.onCloseOtherFiles ||
    previous.onOpenInNewWindow !== next.onOpenInNewWindow ||
    previous.onPinFile !== next.onPinFile ||
    previous.onDirtyChange !== next.onDirtyChange ||
    previous.onErrorCountChange !== next.onErrorCountChange ||
    previous.onReorderFiles !== next.onReorderFiles ||
    previous.onMoveFile !== next.onMoveFile ||
    previous.onOpenFile !== next.onOpenFile ||
    previous.onUpdatePlan !== next.onUpdatePlan ||
    previous.onBuildPlan !== next.onBuildPlan ||
    previous.editorNavigation !== next.editorNavigation ||
    Boolean(previous.onPaneDragStart) !== Boolean(next.onPaneDragStart) ||
    previous.onTerminalMetaChange !== next.onTerminalMetaChange
  ) {
    return false;
  }

  for (const file of next.pane.files) {
    // Plans, orchestration agent tabs and subagent tabs read live sessions.
    const sessionId =
      file.plan?.sessionId ??
      file.agent?.sessionId ??
      file.subagent?.childSessionId ??
      file.subagent?.parentSessionId;
    if (!sessionId) continue;
    const before = previous.sessions.find((session) => session.id === sessionId);
    const after = next.sessions.find((session) => session.id === sessionId);
    if (before !== after) return false;
  }
  return true;
});

function PlanSurface({
  file,
  active,
  visible,
  sessions,
  onOpenFile,
  onUpdatePlan,
  onBuildPlan,
}: {
  file: FilePaneTab;
  active: boolean;
  visible: boolean;
  sessions: Session[];
  onOpenFile: OpenFileFn;
  onUpdatePlan: (sessionId: string, blockId: string, text: string) => void;
  onBuildPlan: (sessionId: string, blockId: string, target?: PlanBuildTarget) => void;
}) {
  useLocale();
  const plan = file.plan;
  const [mode, setMode] = useMarkdownMode(file.path);
  // A streaming plan's text lives only in the store; the `sessions` prop lags.
  // A hidden plan tab follows the shell instead and catches up when shown.
  const liveSession = usePaneSession(plan?.sessionId, visible);
  const session =
    liveSession ?? (plan ? sessions.find((entry) => entry.id === plan.sessionId) : undefined);
  const block = plan ? session?.blocks.find((entry) => entry.id === plan.blockId) : undefined;
  const remote = !!session && isRemoteProjectPath(session.cwd);

  if (!block || !plan) {
    return (
      <div className="grid h-full place-items-center p-4">
        <EmptyState
          context="panel"
          illustration="not-found"
          title={t("This plan is no longer in the session.")}
          description={t("Open the session that created it to see the plan.")}
        />
      </div>
    );
  }

  const buildReason = session?.busy
    ? t("Wait for the current turn to finish before building the plan.")
    : !block.text.trim()
      ? t("The plan is empty.")
      : block.plan?.status === "streaming"
        ? t("Wait for the plan to finish")
        : undefined;
  const buildDisabled =
    !!session?.busy ||
    !block.text.trim() ||
    block.plan?.status === "streaming" ||
    block.plan?.status === "building" ||
    block.plan?.status === "built";
  const buildLabel =
    block.plan?.status === "building"
      ? t("Building…")
      : block.plan?.status === "built"
        ? t("Built")
        : t("Build");

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col">
      <MarkdownViewShell
        mode={mode}
        onModeChange={setMode}
        preview={
          <PlanSelection
            active={active && mode === "preview"}
            blockId={block.id}
            text={block.text}
            sessionId={plan.sessionId}
            cwd={session?.cwd ?? file.cwd}
          >
            <MarkdownPreview
              text={block.text}
              streaming={block.streaming}
              cwd={file.cwd}
              onOpenFile={onOpenFile}
            />
          </PlanSelection>
        }
        actions={
          <div className="flex items-center font-sans">
            <Button
              size="sm"
              variant="ghost"
              startIcon={<Play className="icon-sm" />}
              disabled={buildDisabled}
              disabledReason={buildReason}
              loading={block.plan?.status === "building"}
              onClick={() => onBuildPlan(plan.sessionId, block.id)}
            >
              {buildLabel}
            </Button>
            {session && !remote ? (
              <BuildTargetButton
                from={session.harness}
                model={session.model}
                settings={session.modelSettings}
                disabled={buildDisabled}
                onPick={(target) => onBuildPlan(plan.sessionId, block.id, target)}
              />
            ) : null}
          </div>
        }
        source={
          <SurfaceSelection
            className="h-full"
            active={active && mode === "source"}
            contentVersion={block.text}
            sessionId={plan.sessionId}
            cwd={session?.cwd ?? file.cwd}
          >
            <TextareaField
              label={t("Plan markdown")}
              hideLabel
              appearance="quiet"
              monospace
              fieldClassName="h-full w-full"
              data-file-editor-source-active={active && mode === "source" ? "true" : "false"}
              spellCheck={false}
              value={block.text}
              disabled={
                remote ||
                block.plan?.status === "streaming" ||
                block.plan?.status === "building" ||
                block.plan?.status === "built"
              }
              onChange={(event) =>
                onUpdatePlan(plan.sessionId, block.id, event.currentTarget.value)
              }
              leading="snug"
              resize="none"
              className="overflow-auto"
            />
          </SurfaceSelection>
        }
      />
    </div>
  );
}
