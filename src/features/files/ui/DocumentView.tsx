import { Alert } from "../../../shared/ui/Alert";
import { Button } from "../../../shared/ui/Button";
import { Progress } from "../../../shared/ui/Progress";
import { Text as UiText } from "../../../shared/ui/Text";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { Tooltip } from "../../../shared/ui/Tooltip";
import { Lock, LockOpen, Save, ShieldCheck, ShieldOff } from "../../../shared/ui/icons";
import { useT } from "../../../shared/i18n";
import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useContext,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { MediaVisibilityContext } from "../model/mediaVisibility";
import { parseRemotePath } from "../../connections/public/remoteProjects";
import {
  basename,
  isFileChangedError,
  prepareLocalFile,
  readBinaryFile,
  readRemoteFileVersion,
  writeBinaryFile,
} from "../../../platform/tauri/fs";
import { displayPath } from "../../../shared/lib/paths";
import { localExplorerPath } from "../../../shared/lib/remoteExplorerPaths";
import {
  documentKind,
  documentProblem,
  documentProblemDetail,
  documentSizeProblem,
  MAX_DOCUMENT_BYTES,
  type DocumentKind,
  type DocumentProblem,
} from "../model/documentViewer";
import { documentProblemParts } from "../model/documentProblemText";
import { DocumentMessage } from "./DocumentMessage";
import { FileActionError } from "./FileActionError";
import { FilePathLabel } from "./FilePathLabel";
import { FilePreviewSearch } from "./FilePreviewSearch";
import { FileTransferProgress } from "./FileTransferProgress";
import { SurfaceThemeToggle, useSurfaceTheme } from "./SurfaceThemeToggle";
import { OpenInDefaultAppButton, ViewerFooter } from "./ViewerFooter";
import { useDefaultAppOpen } from "./useDefaultAppOpen";
import { useConnectionErrorShownCentrally } from "../../../shared/ui/connectionErrorGate";
import { formatFileSize } from "../model/filePreview";
import { watchFile } from "../model/fileWatch";
import { SurfaceSelection } from "../../sessions/public/SurfaceSelection";

// The parsers are big; each loads on first use so none reach the main bundle.
const PdfViewer = lazy(() => import("./PdfViewer"));
const DocxViewer = lazy(() => import("./DocxViewer"));
const UdfViewer = lazy(() => import("./UdfViewer"));
const SheetViewer = lazy(() => import("./SheetViewer"));

type Props = {
  path: string;
  cwd: string;
  readBytes?: () => Promise<Uint8Array>;
  externalPath?: string | null;
  /** Content-sized attachment previews; the editor keeps its full-height viewport. */
  fitContent?: boolean;
  /**
   * False while a tab or pane keeps this viewer mounted but covered. It stays mounted (page,
   * zoom and scroll survive), but its first read waits for the first show and a file change
   * seen while covered reloads once when shown again. Combined with the owning pane's visibility.
   */
  visible?: boolean;
};

type LoadState =
  | { status: "loading"; received?: number; total?: number }
  | { status: "cancelled" }
  | { status: "ready"; path: string; bytes: Uint8Array; loadId: number; unlocked?: boolean }
  | { status: "error"; problem: DocumentProblem };

type SaveOptions = { hasNewerEdits?: () => boolean };

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a === b) return true;
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

async function sha256Hex(bytes: Uint8Array): Promise<string | undefined> {
  if (typeof crypto === "undefined" || !crypto.subtle) return undefined;
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest("SHA-256", copy);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Document preview with opt-in editing for UDF and direct editing for sheets; Word is
 * view only. Reads the bytes the same way the image viewer does, then hands them to a
 * lazily loaded format viewer.
 */
export function DocumentView({
  path,
  cwd,
  readBytes,
  externalPath = path,
  fitContent = false,
  visible = true,
}: Props) {
  const t = useT();
  const paneVisible = useContext(MediaVisibilityContext);
  const shown = visible && paneVisible;
  // A viewer that was never shown has nothing to display yet; the first show latches the load.
  const [opened, setOpened] = useState(shown);
  if (shown && !opened) setOpened(true);
  const shownRef = useRef(shown);
  // A change noticed while covered; the next show reloads once instead of polling in the background.
  const changedWhileHidden = useRef(false);
  const kind = documentKind(path);
  const [state, setState] = useState<LoadState>({ status: "loading" });
  const [reloadKey, setReloadKey] = useState(0);
  const [documentSaveState, setDocumentSaveState] = useState<{
    dirty: boolean;
    saving: boolean;
    mounting?: boolean;
    save: () => void;
  } | null>(null);
  const [udfSigned, setUdfSigned] = useState<boolean | null>(null);
  const [diskConflict, setDiskConflict] = useState(false);
  const loadSeqRef = useRef(0);
  const currentPathRef = useRef(path);
  const activeLoadRef = useRef<{ path: string; loadId: number } | null>(null);
  const readyBytesRef = useRef<Uint8Array | null>(null);
  const saveStateRef = useRef(documentSaveState);
  const manualReloadRef = useRef(false);
  const pendingSaveBytesRef = useRef<Map<string, Set<Uint8Array>>>(new Map());
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- syncs latest ready load identity, path, save state, and bytes for async save callbacks
  useEffect(() => {
    currentPathRef.current = path;
    saveStateRef.current = documentSaveState;
    if (state.status === "ready" && state.path === path) {
      readyBytesRef.current = state.bytes;
      activeLoadRef.current = { path: state.path, loadId: state.loadId };
    } else {
      readyBytesRef.current = null;
      activeLoadRef.current = null;
    }
  }, [state, path, documentSaveState]);
  const { surfaceTheme, effectiveTheme, toggle: toggleSurfaceTheme } = useSurfaceTheme(path);
  const canSave = !readBytes && !fitContent;
  const editing =
    kind === "udf" &&
    canSave &&
    state.status === "ready" &&
    state.path === path &&
    !!state.unlocked;
  const lockLabel = editing ? t("Lock {p0}", { p0: "UDF" }) : t("Unlock {p0}", { p0: "UDF" });
  const saveBytes = useCallback(
    async (nextBytes: Uint8Array, options?: SaveOptions): Promise<boolean> => {
      const expectedPath = path;
      const started = activeLoadRef.current;
      const expectedLoadId = started?.path === expectedPath ? started.loadId : null;
      const originalBytes = readyBytesRef.current;
      // Ignore completions belonging to a different file after switching tabs/files.
      if (currentPathRef.current !== expectedPath) return false;
      setDiskConflict(false);

      // Compare current on-disk content with the loaded baseline right before overwriting, so a
      // file changed meanwhile is never overwritten with stale memory bytes.
      const isSameFile = () => currentPathRef.current === expectedPath;
      const isSameLoad = () =>
        isSameFile() &&
        (expectedLoadId === null ||
          (activeLoadRef.current?.path === expectedPath &&
            activeLoadRef.current?.loadId === expectedLoadId));
      const isRemote = Boolean(parseRemotePath(expectedPath));
      let remoteBaseVersion: string | undefined;
      if (originalBytes) {
        if (isRemote) {
          const versionBefore = await readRemoteFileVersion(expectedPath);
          if (!isSameFile()) return false;
          const diskBytes = await prepareLocalFile(expectedPath, {
            maxBytes: MAX_DOCUMENT_BYTES,
          }).then((local) => readBinaryFile(local));
          if (!isSameFile()) return false;
          const versionAfter = await readRemoteFileVersion(expectedPath);
          if (!isSameFile()) return false;
          if (!isSameLoad()) {
            setDiskConflict(true);
            return false;
          }
          if (
            !bytesEqual(diskBytes, originalBytes) ||
            (versionBefore !== undefined && versionAfter !== versionBefore)
          ) {
            setDiskConflict(true);
            return false;
          }
          remoteBaseVersion = versionBefore;
        } else {
          const diskBytes = await readBinaryFile(expectedPath);
          if (!isSameFile()) return false;
          if (!isSameLoad()) {
            setDiskConflict(true);
            return false;
          }
          if (!bytesEqual(diskBytes, originalBytes)) {
            setDiskConflict(true);
            return false;
          }
        }
      }

      const expectedSha256 =
        originalBytes && !isRemote ? await sha256Hex(originalBytes) : undefined;
      if (!isSameFile()) return false;
      if (!isSameLoad()) {
        setDiskConflict(true);
        return false;
      }
      let pendingForPath = pendingSaveBytesRef.current.get(expectedPath);
      if (!pendingForPath) {
        pendingForPath = new Set();
        pendingSaveBytesRef.current.set(expectedPath, pendingForPath);
      }
      pendingForPath.add(nextBytes);
      try {
        try {
          await writeBinaryFile(expectedPath, nextBytes, {
            expectedSha256,
            baseVersion: remoteBaseVersion,
          });
        } catch (error) {
          if (isFileChangedError(error)) {
            if (isSameFile()) setDiskConflict(true);
            return false;
          }
          throw error;
        }
        // Ignore obsolete save completions if the file or load identity changed while writing.
        if (!isSameLoad()) {
          return false;
        }
        const keepUnlocked = options?.hasNewerEdits?.() ?? false;
        setState((current) => {
          if (
            current.status !== "ready" ||
            current.path !== expectedPath ||
            (expectedLoadId !== null && current.loadId !== expectedLoadId)
          ) {
            return current;
          }
          return {
            ...current,
            bytes: nextBytes,
            unlocked: keepUnlocked ? current.unlocked : false,
          };
        });
        return true;
      } finally {
        pendingForPath.delete(nextBytes);
        if (pendingForPath.size === 0) {
          pendingSaveBytesRef.current.delete(expectedPath);
        }
      }
    },
    [path],
  );
  const handleToggleLock = () =>
    setState((current) =>
      current.status === "ready" && current.path === path
        ? { ...current, unlocked: !editing }
        : current,
    );
  // The open action belongs to the file it came from; a different file starts clean.
  const actionOwner = useMemo(() => ({ path, externalPath }), [path, externalPath]);
  const openAction = useDefaultAppOpen(actionOwner, externalPath ?? path);
  const reload = useCallback(() => {
    manualReloadRef.current = true;
    setReloadKey((value) => value + 1);
  }, []);
  const watchReload = useCallback(() => {
    manualReloadRef.current = false;
    setReloadKey((value) => value + 1);
  }, []);
  const name = basename(path);
  // Only a copy from a connected machine has a transfer to abort; local reads and attachments do not.
  const transferable = !readBytes && !!parseRemotePath(path);
  // `cancelledPath` keeps a file change from restarting a transfer the owner cancelled.
  const transfer = useRef<AbortController | null>(null);
  const cancelledPath = useRef<string | null>(null);
  const cancelTransfer = () => {
    cancelledPath.current = path;
    transfer.current?.abort();
    setState({ status: "cancelled" });
  };
  const retry = () => {
    cancelledPath.current = null;
    reload();
  };

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Clears the conflict notice when switching to a different file.
  useEffect(() => {
    setDiskConflict(false);
  }, [path]);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Loads bytes for the displayed file and cancels superseded transfers.
  useEffect(() => {
    // Legacy .doc has nothing to parse; a viewer never shown has no reader yet.
    if (!kind || kind === "doc" || !opened) return;
    // This read supersedes any change noticed before it started.
    changedWhileHidden.current = false;
    const isManualReload = manualReloadRef.current;
    manualReloadRef.current = false;
    let cancelled = false;
    const controller = new AbortController();
    transfer.current = controller;
    // A reload of the same file keeps the viewer mounted (page and scroll stay).
    setState((current) =>
      current.status === "ready" && current.path === path ? current : { status: "loading" },
    );
    (readBytes
      ? readBytes()
      : parseRemotePath(path)
        ? prepareLocalFile(path, {
            signal: controller.signal,
            maxBytes: MAX_DOCUMENT_BYTES,
            onProgress: (received, total) => {
              if (controller.signal.aborted) return;
              // A reload of a shown document must not replace it with the progress bar.
              setState((current) =>
                current.status === "loading" ? { status: "loading", received, total } : current,
              );
            },
          }).then((local) => {
            if (controller.signal.aborted) throw new DOMException("Cancelled", "AbortError");
            return readBinaryFile(local);
          })
        : readBinaryFile(path)
    ).then(
      (bytes) => {
        if (cancelled) return;
        const problem = documentSizeProblem(bytes.byteLength);
        if (problem) {
          setState({ status: "error", problem });
          return;
        }
        const matchesPendingSave = (() => {
          const pending = pendingSaveBytesRef.current.get(path);
          if (!pending) return false;
          for (const snapshot of pending) {
            if (bytesEqual(snapshot, bytes)) return true;
          }
          return false;
        })();
        // Never overwrite an active draft or in-flight save on an automatic watcher reload;
        // surface the changed-on-disk notice so the user can keep their draft or reload explicitly.
        if (
          !isManualReload &&
          activeLoadRef.current?.path === path &&
          readyBytesRef.current !== null &&
          !bytesEqual(readyBytesRef.current, bytes) &&
          !matchesPendingSave &&
          (saveStateRef.current?.dirty || saveStateRef.current?.saving)
        ) {
          setDiskConflict(true);
          return;
        }
        setState((current) => {
          // Ignore file-watcher echoes of bytes we already committed in-place or of an
          // in-flight save whose write reached disk before its IPC response returned.
          if (
            current.status === "ready" &&
            current.path === path &&
            (bytesEqual(current.bytes, bytes) || matchesPendingSave)
          ) {
            return current;
          }
          return { status: "ready", path, bytes, loadId: ++loadSeqRef.current };
        });
      },
      (cause: unknown) => {
        // The Cancel button already showed its own state.
        if (!cancelled && !controller.signal.aborted) {
          setState({ status: "error", problem: documentProblem(cause) });
        }
      },
    );
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [path, kind, reloadKey, readBytes, opened]);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Resumes deferred file reads when the pane becomes visible.
  useEffect(() => {
    // Follow the shell's visibility; a covered viewer is reloaded on show, never in the background.
    shownRef.current = shown;
    if (!shown || !changedWhileHidden.current) return;
    changedWhileHidden.current = false;
    if (cancelledPath.current !== path) watchReload();
  }, [shown, path, watchReload]);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Subscribes to external changes of the open file.
  useEffect(() => {
    if (readBytes) return;
    let timer = 0;
    const stop = watchFile(path, () => {
      if (!shownRef.current) {
        changedWhileHidden.current = true;
        return;
      }
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        // Covered during the debounce: leave the reload for the next show.
        if (!shownRef.current) changedWhileHidden.current = true;
        else if (cancelledPath.current !== path) watchReload();
      }, 50);
    });
    return () => {
      window.clearTimeout(timer);
      stop();
    };
  }, [path, watchReload, readBytes]);

  const loadShownCentrally = useConnectionErrorShownCentrally(
    state.status === "error" ? documentProblemDetail(state.problem) : undefined,
  );
  const remote = !!parseRemotePath(externalPath ?? path);
  const localCopy = remote && !localExplorerPath(externalPath ?? path);
  const detail = (
    <span className="ui-caption-text mt-1 block break-all font-mono">{displayPath(path, cwd)}</span>
  );

  const openButton = externalPath ? (
    <OpenInDefaultAppButton
      localCopy={localCopy}
      loading={openAction.opening}
      onOpen={openAction.open}
    />
  ) : null;

  let body: ReactNode;
  if (kind === "doc") {
    body = (
      <DocumentMessage title={t("{p0} can’t be previewed", { p0: name })}>
        {t(
          "Legacy .doc files aren’t supported. Convert it to .docx, or open it in the default app.",
        )}
        {detail}
      </DocumentMessage>
    );
  } else if (state.status === "error" && loadShownCentrally) {
    body = null;
  } else if (state.status === "error") {
    const parts = documentProblemParts(state.problem);
    // A short one-line library or size detail is the reason itself; without one the plain reason explains.
    body = (
      <DocumentMessage
        title={t("Couldn’t open {p0}", { p0: name })}
        error
        detail={parts.detail}
        onRetry={reload}
      >
        {parts.detail ? null : parts.reason}
      </DocumentMessage>
    );
  } else if (state.status === "cancelled") {
    body = (
      <DocumentMessage title={t("Opening cancelled")} onRetry={retry}>
        {name}
        {detail}
      </DocumentMessage>
    );
  } else if (state.status === "loading") {
    body = (
      <Loading
        name={name}
        received={state.received}
        total={state.total}
        onCancel={transferable ? cancelTransfer : undefined}
      />
    );
  } else {
    body = (
      <Suspense fallback={<Loading name={name} />}>
        <FormatViewer
          kind={kind as DocumentKind}
          bytes={state.bytes}
          loadId={state.loadId}
          path={path}
          displayFilePath={displayPath(path, cwd)}
          fitContent={fitContent}
          shown={shown}
          surfaceTheme={surfaceTheme}
          onDocumentSaveStateChange={canSave ? setDocumentSaveState : undefined}
          onUdfSignatureChange={kind === "udf" ? setUdfSigned : undefined}
          unlocked={editing}
          onSaveBytes={canSave ? saveBytes : undefined}
        />
      </Suspense>
    );
  }

  return (
    <div className={`flex min-h-0 flex-col ${fitContent ? "" : "h-full"}`}>
      {!fitContent ? (
        <UiText
          as="header"
          size="caption"
          tone="muted"
          {...surfaceAttributes(
            { frame: "pane", edge: "bottom" },
            "flex min-h-(--ui-control-height-compact) shrink-0 items-center gap-2 px-2.5",
          )}
        >
          <FilePathLabel displayPath={displayPath(path, cwd)} fullPath={path} />
          <div className="flex shrink-0 items-center gap-1">
            {kind === "udf" && udfSigned !== null ? (
              <Tooltip
                label={udfSigned ? t("Electronically signed UDF") : t("Unsigned UDF")}
                details={[
                  udfSigned
                    ? t(
                        "This UDF file contains an electronic signature. Saving edits will remove the signature.",
                      )
                    : t("This UDF file does not contain an electronic signature."),
                ]}
                wide
                asChild
              >
                <UiText
                  as="span"
                  tone={udfSigned ? "warning" : "muted"}
                  role="img"
                  aria-label={udfSigned ? t("Electronically signed UDF") : t("Unsigned UDF")}
                  data-udf-signature={udfSigned ? "signed" : "unsigned"}
                  className="inline-flex shrink-0 items-center px-0.5"
                >
                  {udfSigned ? (
                    <ShieldCheck className="icon-sm" strokeWidth={1.5} aria-hidden="true" />
                  ) : (
                    <ShieldOff className="icon-sm" strokeWidth={1.5} aria-hidden="true" />
                  )}
                </UiText>
              </Tooltip>
            ) : null}
            {kind === "udf" &&
            canSave &&
            documentSaveState &&
            state.status === "ready" &&
            state.path === path ? (
              <Button
                size="sm"
                variant="ghost"
                iconOnly
                label={lockLabel}
                tooltip={lockLabel}
                tooltipDetails={
                  udfSigned && !editing
                    ? [
                        t(
                          "This UDF file contains an electronic signature. Saving edits will remove the signature.",
                        ),
                      ]
                    : undefined
                }
                disabled={documentSaveState?.saving || documentSaveState?.mounting}
                disabledReason={
                  documentSaveState?.mounting ? t("Converting document…") : t("Saving…")
                }
                onClick={handleToggleLock}
              >
                {editing ? <LockOpen className="icon-sm" /> : <Lock className="icon-sm" />}
              </Button>
            ) : null}
            {kind === "udf" && documentSaveState ? (
              <>
                {documentSaveState.dirty ? (
                  <UiText size="caption" tone="muted" className="me-1">
                    {t("Unsaved changes")}
                  </UiText>
                ) : null}
                {editing ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    tone={documentSaveState.dirty ? "accent" : "neutral"}
                    iconOnly
                    label={t("Save")}
                    tooltip={t("Save")}
                    shortcut="Mod+S"
                    disabled={
                      !documentSaveState.dirty ||
                      documentSaveState.saving ||
                      documentSaveState.mounting
                    }
                    disabledReason={
                      documentSaveState.mounting
                        ? t("Converting document…")
                        : documentSaveState.saving
                          ? t("Saving…")
                          : t("No unsaved changes")
                    }
                    loading={documentSaveState.saving}
                    onClick={documentSaveState.save}
                  >
                    <Save className="icon-sm" strokeWidth={1.5} />
                  </Button>
                ) : null}
              </>
            ) : null}
            <SurfaceThemeToggle effectiveTheme={effectiveTheme} onToggle={toggleSurfaceTheme} />
          </div>
        </UiText>
      ) : null}
      <div data-surface-theme={surfaceTheme} className="flex min-h-0 flex-1 flex-col">
        {diskConflict ? (
          <Alert
            tone="warning"
            className="mx-2.5 mt-2 shrink-0"
            action={{
              label: t("Reload from disk"),
              onClick: () => {
                setDiskConflict(false);
                reload();
              },
            }}
            onDismiss={() => setDiskConflict(false)}
          >
            {t("This file changed on disk since you opened it. Your draft was kept.")}
          </Alert>
        ) : null}
        <SurfaceSelection
          active={shown && !editing}
          className="min-h-0 flex-1"
          context={`@${displayPath(path, cwd)}`}
          cwd={cwd}
          contentVersion={state}
        >
          {body}
        </SurfaceSelection>
      </div>
      <ViewerFooter name={name}>
        {state.status === "ready" ? (
          <span className="shrink-0 tabular-nums">{formatFileSize(state.bytes.byteLength)}</span>
        ) : null}
        {openButton}
      </ViewerFooter>
      {openAction.error ? (
        <FileActionError details={openAction.error} onDismiss={openAction.dismiss} />
      ) : null}
    </div>
  );
}

function FormatViewer({
  kind,
  bytes,
  loadId,
  path,
  displayFilePath,
  fitContent,
  shown,
  surfaceTheme,
  onDocumentSaveStateChange,
  onUdfSignatureChange,
  unlocked,
  onSaveBytes,
}: {
  kind: DocumentKind;
  bytes: Uint8Array;
  loadId: number;
  path: string;
  displayFilePath: string;
  fitContent?: boolean;
  shown: boolean;
  surfaceTheme?: "light" | "dark";
  onDocumentSaveStateChange?: (
    state: { dirty: boolean; saving: boolean; mounting?: boolean; save: () => void } | null,
  ) => void;
  onUdfSignatureChange?: (signed: boolean | null) => void;
  unlocked: boolean;
  onSaveBytes?: (nextBytes: Uint8Array, options?: SaveOptions) => Promise<boolean | void>;
}) {
  if (kind === "pdf") return <PdfViewer bytes={bytes} />;
  if (kind === "docx")
    return (
      <FilePreviewSearch active={shown} contentVersion={path}>
        <DocxViewer
          bytes={bytes}
          active={shown}
          displayFilePath={displayFilePath}
          surfaceTheme={surfaceTheme}
        />
      </FilePreviewSearch>
    );
  if (kind === "udf")
    return (
      <FilePreviewSearch active={shown} contentVersion={path}>
        <UdfViewer
          unlocked={unlocked}
          bytes={bytes}
          loadId={loadId}
          active={shown}
          displayFilePath={displayFilePath}
          surfaceTheme={surfaceTheme}
          onSaveStateChange={onDocumentSaveStateChange}
          onSignatureChange={onUdfSignatureChange}
          onSaveBytes={onSaveBytes}
        />
      </FilePreviewSearch>
    );
  return (
    <SheetViewer
      bytes={bytes}
      loadId={loadId}
      path={path}
      format={kind === "csv" || kind === "tsv" ? kind : undefined}
      fitContent={fitContent}
      onSaveBytes={onSaveBytes}
    />
  );
}

function Loading({
  name,
  received,
  total,
  onCancel,
}: {
  name: string;
  received?: number;
  total?: number;
  onCancel?: () => void;
}) {
  const t = useT();
  return (
    <div className="grid h-full place-items-center p-3">
      {onCancel ? (
        <FileTransferProgress
          label={t("Opening {p0}…", { p0: name })}
          received={received}
          total={total}
          onCancel={onCancel}
        />
      ) : (
        <Progress label={t("Opening {p0}…", { p0: name })} compact />
      )}
    </div>
  );
}
