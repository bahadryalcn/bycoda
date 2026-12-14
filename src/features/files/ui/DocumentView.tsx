import { Button } from "../../../shared/ui/Button";
import { Progress } from "../../../shared/ui/Progress";
import { Text as UiText } from "../../../shared/ui/Text";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { Tooltip } from "../../../shared/ui/Tooltip";
import { Lock, LockOpen, Save, ShieldCheck, ShieldOff } from "../../../shared/ui/icons";
import { t, useLocale } from "../../../shared/i18n/technical";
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
  prepareLocalFile,
  readBinaryFile,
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
  | { status: "ready"; path: string; bytes: Uint8Array; unlocked?: boolean }
  | { status: "error"; problem: DocumentProblem };

/**
 * Document preview with opt-in editing for Word and UDF. Reads the bytes the same way
 * the image viewer does, then hands them to a lazily loaded format viewer.
 */
export function DocumentView({
  path,
  cwd,
  readBytes,
  externalPath = path,
  fitContent = false,
  visible = true,
}: Props) {
  useLocale();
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
    save: () => void;
  } | null>(null);
  const [udfSigned, setUdfSigned] = useState<boolean | null>(null);
  const richEditable = kind === "docx" || kind === "udf";
  const { surfaceTheme, effectiveTheme, toggle: toggleSurfaceTheme } = useSurfaceTheme(path);
  const canSave = !readBytes && !fitContent;
  const editing =
    richEditable && canSave && state.status === "ready" && state.path === path && !!state.unlocked;
  const format = kind === "udf" ? "UDF" : "Word";
  const lockLabel = editing ? t("Lock {p0}", { p0: format }) : t("Unlock {p0}", { p0: format });
  const saveBytes = useCallback(
    async (nextBytes: Uint8Array) => {
      await writeBinaryFile(path, nextBytes);
      setState({ status: "ready", path, bytes: nextBytes });
    },
    [path],
  );
  // The open action belongs to the file it came from; a different file starts clean.
  const actionOwner = useMemo(() => ({ path, externalPath }), [path, externalPath]);
  const openAction = useDefaultAppOpen(actionOwner, externalPath ?? path);
  const reload = useCallback(() => setReloadKey((value) => value + 1), []);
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

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Loads bytes for the displayed file and cancels superseded transfers.
  useEffect(() => {
    // Legacy .doc has nothing to parse; a viewer never shown has no reader yet.
    if (!kind || kind === "doc" || !opened) return;
    // This read supersedes any change noticed before it started.
    changedWhileHidden.current = false;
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
        setState(problem ? { status: "error", problem } : { status: "ready", path, bytes });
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
    if (cancelledPath.current !== path) reload();
  }, [shown, path, reload]);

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
        else if (cancelledPath.current !== path) reload();
      }, 50);
    });
    return () => {
      window.clearTimeout(timer);
      stop();
    };
  }, [path, reload, readBytes]);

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
            {richEditable &&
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
                  kind === "udf" && udfSigned && !editing
                    ? [
                        t(
                          "This UDF file contains an electronic signature. Saving edits will remove the signature.",
                        ),
                      ]
                    : undefined
                }
                disabled={documentSaveState?.saving}
                disabledReason={t("Saving…")}
                onClick={() =>
                  setState((current) =>
                    current === state ? { ...state, unlocked: !editing } : current,
                  )
                }
              >
                {editing ? <LockOpen className="icon-sm" /> : <Lock className="icon-sm" />}
              </Button>
            ) : null}
            {richEditable && documentSaveState ? (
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
                    disabled={!documentSaveState.dirty || documentSaveState.saving}
                    disabledReason={
                      documentSaveState.saving ? t("Saving…") : t("No unsaved changes")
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
  path: string;
  displayFilePath: string;
  fitContent?: boolean;
  shown: boolean;
  surfaceTheme?: "light" | "dark";
  onDocumentSaveStateChange?: (
    state: { dirty: boolean; saving: boolean; save: () => void } | null,
  ) => void;
  onUdfSignatureChange?: (signed: boolean | null) => void;
  unlocked: boolean;
  onSaveBytes?: (nextBytes: Uint8Array) => Promise<void>;
}) {
  useLocale();
  if (kind === "pdf") return <PdfViewer bytes={bytes} />;
  if (kind === "docx")
    return (
      <FilePreviewSearch active={shown} contentVersion={path}>
        <DocxViewer
          unlocked={unlocked}
          bytes={bytes}
          active={shown}
          displayFilePath={displayFilePath}
          surfaceTheme={surfaceTheme}
          onSaveStateChange={onDocumentSaveStateChange}
          onSaveBytes={onSaveBytes}
        />
      </FilePreviewSearch>
    );
  if (kind === "udf")
    return (
      <FilePreviewSearch active={shown} contentVersion={path}>
        <UdfViewer
          unlocked={unlocked}
          bytes={bytes}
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
  useLocale();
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
