import { subscribeAppForeground } from "../../../shared/lib/foregroundPolling";
import { errorText } from "../../../shared/lib/errors";
import { isUnsupportedRemoteRoute } from "../../connections/public/remoteFailure";
import { useGracedFailure } from "../../connections/public/transientFailure";
import { useReloadOnReconnect } from "../../connections/public/useReloadOnReconnect";
import { Text as UiText } from "../../../shared/ui/Text";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { t, useLocale } from "../../../shared/i18n/technical";
import { ExternalLink, Folder, Save } from "../../../shared/ui/icons";
import { Button } from "../../../shared/ui/Button";
import { Divider } from "../../../shared/ui/Divider";
import { LiveText } from "../../../shared/ui/LiveText";
import { SkeletonBar } from "../../../shared/ui/Skeleton";
import { SurfaceLoading } from "../../../shared/ui/SurfaceLoading";
import { Alert } from "../../../shared/ui/Alert";
import { ErrorDetails } from "../../../shared/ui/ErrorDetails";
import { InlineError } from "../../../shared/ui/InlineError";
import { reportFailure } from "../../../shared/ui/reportFailure";
import { hasActiveOverlay } from "../../../shared/ui/overlay";
import { isImeComposition } from "../../../shared/lib/keyboard";
import { IS_MAC } from "../../../platform/tauri/platform";
import { revealLabel } from "./explorerMenuItems";
import { isRemoteProjectPath } from "../../projects/public/recents";

import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { isTauri } from "@tauri-apps/api/core";
import type { Text } from "@codemirror/state";
import type { RecoveredEditorDraft } from "../model/editorDraftRecovery";
import { readEditorDraftRecovery } from "../data/editorDraftRecovery";
import {
  bindEditorDraftDocument,
  type EditorDraftDocument,
  type NativeCaptureState,
} from "../data/editorDraftPersistence";
import { MarkdownViewShell, useMarkdownMode } from "../../sessions/public/MarkdownModeToggle";

import {
  basename,
  gitDiffFiles,
  gitFileDiff,
  gitStageContents,
  notifyGitChanged,
  openHtmlInChrome,
  isConnectedMachinePath,
  isFileChangedError,
  readTextFileVersioned,
  writtenTextVersion,
  subscribeGitChanged,
  writeTextFileChecked,
  type GitFileDiffKind,
} from "../../../platform/tauri/fs";
import { syncWatchedMtime, watchFile } from "../model/fileWatch";
import { diffInputs, diffInputsUnchanged, type DiffInputs } from "../model/diffInputs";
import { recallReviewDiff, rememberReviewDiff, reviewCacheEpoch } from "../model/reviewCache";

/** The part of a review diff a reopened editor needs to show it again. */
type ReviewBase = {
  original: string;
  originalRaw: string;
  lineEnding: LineEnding;
  eolDiffers: boolean;
};
import { displayPath } from "../../../shared/lib/paths";
import type { EditorNavigation, OpenFileFn } from "../../search/model/search";
import { FilePathLabel } from "./FilePathLabel";
import { MarkdownEditablePreview } from "./MarkdownEditablePreview";
import { SurfaceThemeToggle, useSurfaceTheme } from "./SurfaceThemeToggle";

import {
  detectLineEnding,
  type LineEnding,
  normalizeLineBreaks,
  restoreMixedLineEndings,
  restoreLineEnding,
} from "../editor/editorDoc";

import { FilePreviewSearch } from "./FilePreviewSearch";
import { JsonFileView } from "./JsonFileView";
import { LogFileView } from "./LogFileView";
import { fileViewKind } from "./fileViews";
import { InlineBlameToggle, useInlineBlameUnavailableReason } from "./InlineBlameToggle";
import { useRemoteFolderBrowser } from "./useRemoteFolderBrowser";

import { hasConflictMarkers } from "../../source-control/public/conflictMarkers";
import { CodeMirrorEditor, type EditorCarry } from "./CodeMirrorEditor";
import {
  fileSourceEditorKey,
  fileSourceEditorProps,
  type FileSourceEditorContract,
} from "./fileSourceEditorProps";
import {
  exactMountedEditorDraftReceipt,
  useMountedEditorClosure,
  type EditorWorkTicket,
  type MountedEditorObserver,
} from "./useMountedEditorClosure";
import { HtmlPreview } from "./HtmlPreview";
import { DocumentMessage } from "./DocumentMessage";
import { FileLoadError } from "./FileLoadError";
export { CodeMirrorEditor } from "./CodeMirrorEditor";
type EditorNavigationRequest = EditorNavigation & { token: number };

export { FILE_EDITOR_AUTOSAVE_DELAY_MS } from "../editor/editorTiming";

/** A baseVersion no file stamp equals, so a save before a pending re-read is refused. */
const UNVERIFIED_DISK_VERSION = "unverified";

type Props = {
  path: string;
  /** Stable tab identity; filesystem relocation changes the path, not this document. */
  documentId?: string;
  recoveredEditorDraft?: RecoveredEditorDraft;
  cwd: string;
  active: boolean;
  /** False while another tab of the pane, or the hidden pane itself, covers this
   * editor: git and disk reloads wait and run once when it is shown again. */
  shown?: boolean;
  showDiff?: boolean;
  /** The side the Changes panel opened; saves looking it up before the first diff. */
  changeKind?: GitFileDiffKind;
  navigation?: EditorNavigationRequest | null;
  onDirtyChange: (path: string, dirty: boolean) => void;
  onErrorCountChange?: (path: string, count: number) => void;
  onOpenFile?: OpenFileFn;
};

type LoadState =
  | { status: "loading" }
  | { status: "ready"; content: string }
  | { status: "error"; error: unknown };

type SaveState = { status: "idle" | "saving" | "saved" } | { status: "error"; message: string };

/** Disk changed under a draft: block saving, bump the change stamp and show the conflict bar. */
function raiseDiskConflict(
  pending: { current: boolean },
  version: { current: number },
  show: (value: boolean) => void,
) {
  pending.current = true;
  version.current += 1;
  show(true);
}

export function FileEditor({
  path,
  documentId: suppliedDocumentId,
  recoveredEditorDraft,
  cwd,
  active,
  shown = true,
  showDiff = false,
  changeKind,
  navigation,
  onDirtyChange,
  onErrorCountChange,
  onOpenFile,
}: Props) {
  useLocale();
  const { revealInFileManager, folderBrowser } = useRemoteFolderBrowser(onOpenFile);
  const fallbackDocument = useRef({ path, id: crypto.randomUUID() });
  if (!suppliedDocumentId && fallbackDocument.current.path !== path)
    fallbackDocument.current = { path, id: crypto.randomUUID() };
  const documentId = suppliedDocumentId ?? fallbackDocument.current.id;
  const shownRef = useRef(shown);
  shownRef.current = shown;
  /** Work skipped while hidden, replayed once on show. */
  const deferred = useRef({ git: false, disk: false, load: false });
  // The path whose "before" side has been looked up, found or not. Until then
  // the editor is not drawn: showing it plain first means tearing it down and
  // building the side-by-side pair a moment later.
  const [gitSettledPath, setGitSettledPath] = useState<string | null>(null);
  const changeKindRef = useRef(changeKind);
  changeKindRef.current = changeKind;
  const reloadGitRef = useRef<(() => void) | null>(null);
  const [loadState, setLoadState] = useState<LoadState>({ status: "loading" });
  const [saveState, setSaveState] = useState<SaveState>({ status: "idle" });
  // The HTML preview portals its Reload action into the document toolbar row.
  const [htmlToolbar, setHtmlToolbar] = useState<HTMLElement | null>(null);
  const [diffToolbar, setDiffToolbar] = useState<HTMLElement | null>(null);
  const [diffStat, setDiffStat] = useState<HTMLElement | null>(null);
  const [conflictToolbar, setConflictToolbar] = useState<HTMLElement | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [draft, setDraft] = useState("");
  const [dirty, setDirty] = useState(false);
  const [diskConflict, setDiskConflict] = useState(false);
  const [diskVerificationError, setDiskVerificationError] = useState<unknown>(null);
  const [editorRevision, setEditorRevision] = useState(0);
  const retainedEditor = useMemo(
    () => ({ current: null as EditorCarry | null }),
    [documentId, reloadKey, editorRevision],
  );
  const [recoveredText, setRecoveredText] = useState<string | undefined>();
  const recoveryReviewRef = useRef(false);
  const draftHandleRef = useRef<EditorDraftDocument | null>(null);
  const [draftPersistence, setDraftPersistence] = useState<NativeCaptureState | null>(null);
  const [draftAction, setDraftAction] = useState<"restore" | "replace" | null>(null);
  const draftActionRef = useRef(false);
  const draftViewGeneration = useRef(0);
  const [draftActionNotice, setDraftActionNotice] = useState<string | null>(null);
  const editorRootRef = useRef<HTMLDivElement>(null);
  const manualSaveRef = useRef(false);
  const [gitBase, setGitBase] = useState<
    | { path: string; kind: "disk" }
    | {
        path: string;
        original: string;
        originalRaw: string;
        kind: GitFileDiffKind;
        lineEnding: LineEnding;
        eolOnly: boolean;
      }
    | null
  >(null);
  const markdown = isMarkdownPath(path);
  const svg = isSvgPath(path);
  const html = /\.html?$/i.test(basename(path));
  const viewKind = fileViewKind(path);
  const saveRequestRef = useRef<((parent?: EditorWorkTicket) => Promise<boolean>) | null>(null);
  const replaceRangeRef = useRef<((from: number, to: number, insert: string) => void) | null>(null);
  const { surfaceTheme, effectiveTheme, toggle: toggleSurfaceTheme } = useSurfaceTheme(documentId);
  const applyPreviewRange = useCallback((from: number, to: number, insert: string) => {
    replaceRangeRef.current?.(from, to, insert);
  }, []);
  const editorAdmissionRef = useRef<MountedEditorObserver | null>(null);
  const requestSave = useCallback(async () => {
    if (manualSaveRef.current || !saveRequestRef.current) return;
    const ticket = editorAdmissionRef.current?.operation("manual-save");
    if (editorAdmissionRef.current && !ticket) return;
    manualSaveRef.current = true;
    try {
      await saveRequestRef.current(ticket ?? undefined);
    } finally {
      manualSaveRef.current = false;
      ticket?.();
    }
  }, []);
  useEffect(() => {
    if (!active) return;
    const onKey = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        isImeComposition(event) ||
        hasActiveOverlay() ||
        event.altKey ||
        event.shiftKey ||
        !(IS_MAC ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) ||
        (event.key.toLowerCase() !== "s" && event.code !== "KeyS")
      )
        return;
      const target = event.target instanceof Element ? event.target : null;
      // Leave other editors, composers and dialogs in charge of their own saves.
      const inEditor = !!target && editorRootRef.current?.contains(target);
      const inExplorer = !!target?.closest('[role="tree"], [data-explorer-root]');
      if (!inEditor && !inExplorer && target !== document.body) return;
      if (!saveRequestRef.current) return;
      event.preventDefault();
      if (!event.repeat) void requestSave();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, requestSave]);
  const openingRef = useRef(false);
  const [openingChrome, setOpeningChrome] = useState(false);
  // The message belongs to the path it was raised for, so another file shows none.
  const [chromeFailure, setChromeFailure] = useState<{
    path: string;
    title: string;
    details?: string;
  } | null>(null);
  const chromeError = chromeFailure?.path === path ? chromeFailure : null;
  const setChromeError = (failure: { title: string; details?: string } | null) =>
    setChromeFailure(failure === null ? null : { path, ...failure });
  const goLive = async () => {
    if (openingRef.current) return;
    openingRef.current = true;
    setOpeningChrome(true);
    setChromeError(null);
    try {
      if (pendingDiskRef.current) {
        throw new Error(t("This file changed on disk. Reload or save it before opening Chrome."));
      }
      if (dirtyRef.current && !(await saveRequestRef.current?.())) {
        throw new Error(t("Save the file successfully before opening Chrome."));
      }
      await saveQueue.current;
      await openHtmlInChrome(path);
    } catch (error) {
      await reportFailure(error, {
        toast: {
          show: ({ message }) =>
            setChromeError({ title: t("Couldn’t open Chrome"), details: message }),
        },
      });
    } finally {
      openingRef.current = false;
      setOpeningChrome(false);
    }
  };
  // Review tabs keep their own preference and expose the diff gutter by default.
  const [mode, setMode] = useMarkdownMode(
    showDiff ? `review:${path}` : path,
    showDiff ? "source" : "preview",
  );
  const setLoadedMode = useRef(setMode);
  useLayoutEffect(() => {
    setLoadedMode.current = setMode;
  }, [setMode]);
  const keepMarkdownView = markdown && navigation?.keepMarkdownView;
  const sourceNavigationToken = useRef<number | undefined>(undefined);
  // Source navigation switches panes unless a chat link keeps the Markdown view.
  useEffect(() => {
    if (
      !navigation ||
      keepMarkdownView ||
      (!markdown && !svg && !html && !viewKind) ||
      sourceNavigationToken.current === navigation.token
    )
      return;
    sourceNavigationToken.current = navigation.token;
    setMode("source");
  }, [keepMarkdownView, markdown, svg, html, viewKind, navigation, setMode]);
  const saveQueue = useRef<Promise<unknown>>(Promise.resolve());
  const saveGeneration = useRef(0);
  const loadGeneration = useRef(0);
  const dirtyRef = useRef(false);
  const pendingDiskRef = useRef(false);
  const diskChangeVersion = useRef(0);
  const overwriteVersion = useRef<number | null>(null);
  const editVersion = useRef(0);
  const currentIdentity = useRef({ path, documentId });
  currentIdentity.current = { path, documentId };
  /** The file's text as last read or written; tells real disk changes from no-op events. */
  const diskTextRef = useRef<string | null>(null);
  /** The Host's stamp of that text (connected machines only); a save sends it as `baseVersion`. */
  const diskVersionRef = useRef<string | undefined>(undefined);
  /**
   * Modification time of that text as `statFiles` reports it, when the read could attest it.
   * A watcher sample with this time is the text already held, so it reloads nothing.
   */
  const diskStampRef = useRef<number | null | undefined>(undefined);
  const draftBaselineRef = useRef<string | null>(null);
  const latestDocumentRef = useRef<string | Text | null>(null);
  const eolRef = useRef<LineEnding>("\n");
  const lineEndingSourceRef = useRef("");
  const onDirtyChangeRef = useRef(onDirtyChange);
  const loadedDocumentRef = useRef<{ id: string; reloadKey: number } | null>(null);
  const renderedDocumentRef = useRef<string | null>(null);
  const [admissionRetry, setAdmissionRetry] = useState(0);
  onDirtyChangeRef.current = onDirtyChange;

  const editorClosure = useMountedEditorClosure(
    (view) => {
      const actual = view?.read();
      const baseline = draftBaselineRef.current;
      const latest = latestDocumentRef.current;
      const text = actual?.text ?? null;
      const eol = eolRef.current === "\r\n" ? "crlf" : eolRef.current === "\r" ? "cr" : "lf";
      const binding = draftHandleRef.current?.observe();
      const ack = binding?.acknowledgedDraft;
      const origin = isRemoteProjectPath(path) ? "remote" : isTauri() ? "local-native" : "web";
      const receipt = exactMountedEditorDraftReceipt(binding, {
        origin,
        documentId,
        path,
        text,
        eol,
        serializedText:
          text === null
            ? undefined
            : restoreMixedLineEndings(text, lineEndingSourceRef.current, eolRef.current),
        diskBaseline: baseline,
      });
      const exactAck = receipt !== null;
      let busy: string | undefined;
      if (!actual || loadState.status !== "ready" || baseline === null || latest === null)
        busy = "Editor view is not ready";
      else if (
        currentIdentity.current.documentId !== documentId ||
        currentIdentity.current.path !== path ||
        loadedDocumentRef.current?.id !== documentId ||
        loadedDocumentRef.current.reloadKey !== reloadKey ||
        (actual.kind === "source" && text !== latest.toString())
      )
        busy = "Editor document is changing";
      else if (actual.composing) busy = "Editor composition is pending";
      else if (binding && (binding.documentId !== documentId || binding.path !== path))
        busy = "Editor draft binding is changing";
      else if (
        actual.pendingAutosave ||
        manualSaveRef.current ||
        draftActionRef.current ||
        binding?.initializationDecisionRequired
      )
        busy = "Editor action is pending";
      const missing = ["editor-disk-freshness"];
      if (origin !== "local-native") missing.push(`editor-${origin}-origin`);
      if (
        !binding?.ownerEpoch ||
        binding.disposed ||
        binding.error ||
        binding.phase === "unknown" ||
        binding.phase === "stale-owner"
      )
        missing.push("editor-native-binding");
      if (!exactAck) missing.push("editor-exact-draft-ack");
      if (actual?.kind === "merge") missing.push("editor-merge-history");
      return {
        ...(busy ? { busy } : {}),
        missingCoverage: missing,
        snapshot: {
          version: 1,
          qualified: false,
          documentId,
          path,
          origin,
          text,
          eol,
          serializedText:
            text === null
              ? null
              : restoreMixedLineEndings(text, lineEndingSourceRef.current, eolRef.current),
          diskBaseline: baseline,
          dirty: dirtyRef.current,
          readOnly: actual?.readOnly ?? null,
          viewReady: !!actual,
          composing: actual?.composing ?? null,
          editorKind: actual?.kind ?? null,
          mergeState: actual?.mergeState ?? null,
          diskConflict: pendingDiskRef.current,
          recoveryReview: recoveryReviewRef.current,
          draftBinding: {
            ownerEpoch: binding?.ownerEpoch ?? null,
            documentId: binding?.documentId ?? null,
            path: binding?.path ?? null,
            phase: binding?.phase ?? "missing",
            pending: binding?.pending ?? false,
            disposed: binding?.disposed ?? false,
            initializationDecisionRequired: binding?.initializationDecisionRequired ?? false,
            error: binding?.error
              ? String((binding.error as Error & { code?: string }).code ?? binding.error.name)
              : null,
            knownRevision: ack?.revision ?? null,
            knownState: ack?.state ?? null,
            exactBodyAcknowledged: exactAck,
            receipt: receipt ? { ...receipt } : null,
          },
        },
      };
    },
    JSON.stringify([documentId, path]),
    () => {
      if (deferred.current.disk || deferred.current.git || deferred.current.load) {
        deferred.current.load = false;
        setAdmissionRetry((value) => value + 1);
      }
    },
  );
  useLayoutEffect(() => {
    editorAdmissionRef.current = editorClosure;
  });

  const captureRelocatedDraft = useEffectEvent((handle: EditorDraftDocument) => {
    if (
      isTauri() &&
      !isRemoteProjectPath(path) &&
      loadedDocumentRef.current?.id === documentId &&
      dirtyRef.current &&
      latestDocumentRef.current !== null &&
      draftBaselineRef.current !== null
    ) {
      // Relocation preserves the actual immutable dirty document and baseline.
      handle.capture({
        captureId: crypto.randomUUID(),
        text: latestDocumentRef.current,
        diskBaseline: draftBaselineRef.current,
        lineEndingSource: lineEndingSourceRef.current,
        eol: eolRef.current === "\r\n" ? "crlf" : eolRef.current === "\r" ? "cr" : "lf",
      });
    }
  });
  useEffect(() => {
    draftViewGeneration.current += 1;
    setDraftAction(null);
    draftActionRef.current = false;
    setDraftActionNotice(null);
    const handle = bindEditorDraftDocument({
      documentId,
      path,
      origin: isRemoteProjectPath(path) ? "remote" : isTauri() ? "local-native" : "web",
    });
    draftHandleRef.current = handle;
    const update = () => {
      editorClosure.changed();
      // Keep the previous state object when nothing rendered from it changed
      // (per-keystroke captureId churn must not re-render the editor).
      const next = handle.observe();
      setDraftPersistence((prev) => (prev && sameDraftView(prev, next) ? prev : next));
    };
    const unsubscribe = handle.subscribe(update);
    update();
    editorClosure.external(() => captureRelocatedDraft(handle));
    void handle.ready.then(update, update);
    return () => {
      unsubscribe();
      if (draftHandleRef.current === handle) draftHandleRef.current = null;
      // The manager still owns accepted captures and uncertain Native calls.
      handle.dispose();
    };
  }, [documentId, path, editorClosure]);

  const captureDraft = useCallback(
    (text: string | Text) => {
      if (!editorClosure.allowed()) return;
      if (
        currentIdentity.current.path !== path ||
        currentIdentity.current.documentId !== documentId
      )
        return;
      latestDocumentRef.current = text;
      editorClosure.changed();
      // Remote files need their own Host-owned origin contract. A local window
      // receipt must not accidentally stand in for that contract.
      if (!isTauri() || isRemoteProjectPath(path)) return;
      const handle = draftHandleRef.current;
      const baseline = draftBaselineRef.current;
      if (!handle || baseline === null) return;
      const owner = handle.observe();
      if (owner.documentId !== documentId || owner.path !== path) return;
      return handle.capture({
        captureId: crypto.randomUUID(),
        text,
        diskBaseline: baseline,
        lineEndingSource: lineEndingSourceRef.current,
        eol: eolRef.current === "\r\n" ? "crlf" : eolRef.current === "\r" ? "cr" : "lf",
      });
    },
    [documentId, path, editorClosure],
  );

  const applyDiskContent = useCallback(
    (raw: string, mtimeMs: number | null | undefined) => {
      editorClosure.changed();
      diskStampRef.current = mtimeMs;
      // CodeMirror documents are LF-only; keep the editor in that convention
      // and restore the file's own line endings on save. Feeding CRLF text
      // into the LF document doubles every line (see editorDoc.ts).
      eolRef.current = detectLineEnding(raw);
      lineEndingSourceRef.current = raw;
      setDiskVerificationError(null);
      diskTextRef.current = raw;
      draftBaselineRef.current = raw;
      const content = normalizeLineBreaks(raw);
      latestDocumentRef.current = content;
      setLoadState((current) => {
        if (current.status === "ready" && current.content === content) {
          return current;
        }
        return { status: "ready", content };
      });
      setDraft(content);
    },
    [editorClosure],
  );

  const reloadFromDisk = useCallback(
    async (force = false, parent?: EditorWorkTicket) => {
      const settled = editorClosure.operation("disk-read", parent);
      if (!settled) {
        editorClosure.external(() => {
          deferred.current.disk = true;
          if (dirtyRef.current) {
            raiseDiskConflict(pendingDiskRef, diskChangeVersion, setDiskConflict);
          }
        });
        return;
      }
      const generation = ++loadGeneration.current;
      const edits = editVersion.current;
      try {
        const { text: content, version, mtimeMs } = await readTextFileVersioned(path);
        settled.apply(() => {
          if (
            generation !== loadGeneration.current ||
            currentIdentity.current.path !== path ||
            currentIdentity.current.documentId !== documentId
          )
            return;
          // A reload choice applies only to the draft the owner saw when choosing it.
          if (force && edits !== editVersion.current) return;
          setDiskVerificationError(null);
          if (dirtyRef.current && !force) {
            // Keep unsaved edits; only a real change on disk blocks saving over it.
            pendingDiskRef.current =
              content !==
              (recoveryReviewRef.current ? draftBaselineRef.current : diskTextRef.current);
            // Same text under a new stamp (a touch): the draft still rests on this text.
            if (!pendingDiskRef.current) {
              diskVersionRef.current = version;
              diskStampRef.current = mtimeMs;
            }
            setDiskConflict(pendingDiskRef.current);
            return;
          }
          diskVersionRef.current = version;
          pendingDiskRef.current = false;
          setDiskConflict(false);
          if (force && dirtyRef.current) {
            setRecoveredText(undefined);
            recoveryReviewRef.current = false;
            dirtyRef.current = false;
            setDirty(false);
            onDirtyChangeRef.current(path, false);
            setEditorRevision((value) => value + 1);
          }
          applyDiskContent(content, mtimeMs);
          if (force) captureDraft(normalizeLineBreaks(content));
        });
      } catch (error: unknown) {
        if (
          generation !== loadGeneration.current ||
          currentIdentity.current.path !== path ||
          currentIdentity.current.documentId !== documentId
        )
          return;
        if (force && dirtyRef.current) {
          await reportFailure(error, {
            toast: {
              show: ({ message }) => {
                if (generation === loadGeneration.current)
                  setSaveState({ status: "error", message });
              },
            },
          });
          return;
        }
        pendingDiskRef.current = true;
        diskChangeVersion.current += 1;
        setDiskVerificationError(error);
      } finally {
        settled();
      }
    },
    [applyDiskContent, captureDraft, documentId, path, editorClosure],
  );

  useEffect(() => {
    const loaded = loadedDocumentRef.current;
    if (loaded?.id === documentId && loaded.reloadKey === reloadKey) return;
    const settled = editorClosure.operation("document-load");
    if (!settled) {
      deferred.current.load = true;
      setLoadState((current) => (current.status === "loading" ? current : { status: "loading" }));
      return;
    }
    setRecoveredText(undefined);
    recoveryReviewRef.current = false;
    dirtyRef.current = false;
    setDirty(false);
    pendingDiskRef.current = false;
    setDiskConflict(false);
    setDiskVerificationError(null);
    overwriteVersion.current = null;
    diskVersionRef.current = undefined;
    let cancelled = false;
    setLoadState({ status: "loading" });
    setSaveState({ status: "idle" });
    const generation = ++loadGeneration.current;
    void (async () => {
      if (recoveredEditorDraft) {
        if (recoveredEditorDraft.documentId !== documentId || recoveredEditorDraft.path !== path)
          throw new Error(t("The recovery copy does not match this document."));
        const record = await readEditorDraftRecovery({
          ownerId: recoveredEditorDraft.ownerEpoch,
          documentId,
          revision: recoveredEditorDraft.revision,
          payloadDigest: recoveredEditorDraft.payloadDigest,
        });
        const handle = draftHandleRef.current;
        if (!handle) throw new Error(t("The recovery window is no longer available."));
        await handle.ready;
        const verifyLane = () => {
          const state = handle.observe();
          const acknowledged = state.acknowledgedDraft;
          if (
            state.ownerEpoch !== recoveredEditorDraft.ownerEpoch ||
            state.pending ||
            state.error ||
            state.disposed ||
            !acknowledged ||
            acknowledged.revision !== recoveredEditorDraft.revision ||
            acknowledged.payloadDigest !== recoveredEditorDraft.payloadDigest
          )
            throw new Error(
              t("Open the latest copy again from Recovery. Newer edits may still be pending."),
            );
        };
        verifyLane();
        let actual: string | null = null;
        let diskError: unknown = null;
        diskStampRef.current = undefined;
        try {
          const disk = await readTextFileVersioned(path);
          actual = disk.text;
          diskVersionRef.current = disk.version;
          diskStampRef.current = disk.mtimeMs;
        } catch (error) {
          diskError = error;
        }
        if (cancelled || generation !== loadGeneration.current) return;
        verifyLane();
        const state = handle.observe();
        if (state.initializationDecisionRequired)
          handle.resolveInitialization({
            decision: "restore",
            revision: record.metadata.revision,
            payloadDigest: record.metadata.payloadDigest,
          });
        const payload = record.payload;
        diskTextRef.current = actual;
        draftBaselineRef.current = payload.diskBaseline;
        latestDocumentRef.current = payload.text;
        eolRef.current = payload.eol === "crlf" ? "\r\n" : payload.eol === "cr" ? "\r" : "\n";
        lineEndingSourceRef.current =
          payload.serializedText ?? restoreLineEnding(payload.text, eolRef.current);
        pendingDiskRef.current = actual === null || actual !== payload.diskBaseline;
        if (pendingDiskRef.current) diskChangeVersion.current += 1;
        setDiskConflict(actual !== null && pendingDiskRef.current);
        setDiskVerificationError(diskError);
        recoveryReviewRef.current = true;
        setRecoveredText(payload.text);
        setDraft(payload.text);
        setLoadedMode.current("source");
        loadedDocumentRef.current = { id: documentId, reloadKey };
        setLoadState({ status: "ready", content: normalizeLineBreaks(payload.diskBaseline) });
      } else {
        const { text: content, version, mtimeMs } = await readTextFileVersioned(path);
        if (cancelled || generation !== loadGeneration.current) return;
        diskVersionRef.current = version;
        loadedDocumentRef.current = { id: documentId, reloadKey };
        settled.apply(() => applyDiskContent(content, mtimeMs));
      }
    })()
      .catch((error: unknown) => {
        if (cancelled || generation !== loadGeneration.current) return;
        setLoadState({ status: "error", error });
      })
      .finally(settled);
    return () => {
      cancelled = true;
    };
  }, [
    applyDiskContent,
    documentId,
    path,
    reloadKey,
    recoveredEditorDraft,
    editorClosure,
    admissionRetry,
  ]);
  const retryDocumentLoad = () => setReloadKey((value) => value + 1);
  const failureScope = `${documentId}:${path}`;
  const { visibleError: loadError } = useGracedFailure({
    error: loadState.status === "error" ? loadState.error : null,
    loading: loadState.status === "loading",
    retry: shown ? retryDocumentLoad : undefined,
    scope: failureScope,
  });
  const { visibleError: diskError, pending: diskPending } = useGracedFailure({
    error: diskVerificationError,
    retry: shown ? reloadFromDisk : undefined,
    scope: failureScope,
  });
  // Recheck the current disk baseline without remounting the editor or discarding drafts.
  useReloadOnReconnect(
    path,
    () => {
      if (loadState.status === "error") retryDocumentLoad();
      else return reloadFromDisk();
    },
    {
      active: shown && (loadState.status === "error" || diskVerificationError !== null),
    },
  );

  useEffect(() => {
    if (!showDiff) {
      setGitBase(null);
      return;
    }
    const relative = displayPath(path, cwd);
    if (!cwd || cwd === "~" || !relative || relative === path) {
      setGitBase(null);
      return;
    }
    let cancelled = false;
    let generation = 0;
    setGitBase(null);

    const listed = async () => {
      const index = await gitDiffFiles(cwd);
      return {
        file: index.files.find((entry) => entry.relative === relative),
        comparable:
          index.repository !== false &&
          !index.conflicts?.some((entry) => entry.relative === relative),
      };
    };

    // The exact inputs of the diff on screen: its blob ids and the time of the working-tree
    // bytes it read. A later listing with the same ids (and an unchanged working file) keeps
    // the diff instead of reading both sides again.
    let held: { inputs: DiffInputs; base: ReviewBase } | null = null;
    const remember = (readAt: number) => {
      if (!held) return;
      const size = held.base.original.length + held.base.originalRaw.length;
      rememberReviewDiff(cwd, path, readAt, held, size);
    };
    // Modification time of the working file the shown diff rests on, for the disk watcher.
    let heldDiskStamp: number | null | undefined;

    // Until a diff has arrived, a load takes the side the Changes panel named
    // and asks git for that diff alone. A later reload follows the file:
    // staging it moves the diff to the staged side instead of leaving an
    // empty one.
    let shown = false;
    const load = () => {
      const request = ++generation;
      const first = !shown;
      return (async (): Promise<void> => {
        const opened = changeKindRef.current;
        const readAt = reviewCacheEpoch();
        if (first && opened) {
          // Reopened: show the diff kept for it at once, then check it against Git below.
          const recalled = await recallReviewDiff<ReviewBase>(cwd, path, opened);
          if (cancelled || request !== generation) return;
          if (recalled) {
            shown = true;
            held = recalled;
            heldDiskStamp =
              opened === "unstaged" ? recalled.inputs.worktreeMtimeMs : diskStampRef.current;
            const { eolDiffers, ...base } = recalled.base;
            setGitBase({ path, ...base, kind: opened, eolOnly: eolDiffers });
            setGitSettledPath(path);
            return load();
          }
        }
        const listing = first && opened ? undefined : await listed();
        if (cancelled || request !== generation) return;
        let file = listing?.file;
        if (listing && !file && (!listing.comparable || !dirtyRef.current)) {
          shown = true;
          held = null;
          // A successful listing already settled the clean view. Fetch the Git
          // baseline if the user edits, before enabling selective staging.
          setGitBase(listing.comparable ? { path, kind: "disk" } : null);
          setGitSettledPath(path);
          return;
        }
        const kind: GitFileDiffKind =
          first && opened
            ? opened
            : opened === "staged" && file?.staged
              ? "staged"
              : opened === "unstaged" && file?.unstaged
                ? "unstaged"
                : file?.staged && !file.unstaged
                  ? "staged"
                  : "unstaged";
        const kept = held;
        if (
          file &&
          kept &&
          kept.inputs.kind === kind &&
          (await diffInputsUnchanged(kept.inputs, path, file))
        ) {
          if (cancelled || request !== generation) return;
          remember(readAt);
          const eolOnly = !!(file.staged || file.unstaged) && kept.base.eolDiffers;
          setGitBase((current) =>
            current && current.kind !== "disk" && current.eolOnly !== eolOnly
              ? { ...current, eolOnly }
              : current,
          );
          setGitSettledPath(path);
          return;
        }
        if (cancelled || request !== generation) return;
        const diff = await gitFileDiff(cwd, relative, kind);
        if (cancelled || request !== generation) return;
        shown = true;
        if (diff.binary || diff.tooLarge || diff.status === "unlisted") {
          held = null;
          setGitBase(null);
          setGitSettledPath(path);
          return;
        }
        const original = normalizeLineBreaks(diff.original);
        // Normalized equality alone cannot distinguish autocrlf from a real
        // change, so only then is git asked whether it lists the file.
        const eolDiffers =
          diff.original !== diff.current && original === normalizeLineBreaks(diff.current);
        if (eolDiffers && first && opened) {
          file = (await listed()).file;
          if (cancelled || request !== generation) return;
        }
        const inputs = diffInputs(diff, kind);
        const base: ReviewBase = {
          original,
          originalRaw: diff.original,
          lineEnding: detectLineEnding(diff.original || diff.current),
          eolDiffers,
        };
        held = inputs && { inputs, base };
        remember(readAt);
        // An unstaged diff read the working file itself; a staged one rests on the text held.
        heldDiskStamp = kind === "unstaged" ? diff.worktreeMtimeMs : diskStampRef.current;
        setGitBase({
          path,
          original,
          originalRaw: diff.original,
          kind,
          lineEnding: base.lineEnding,
          eolOnly: !!(file?.staged || file?.unstaged) && eolDiffers,
        });
        setGitSettledPath(path);
      })().catch(() => {
        if (cancelled || request !== generation) return;
        shown = true;
        held = null;
        heldDiskStamp = undefined;
        setGitBase(null);
        setGitSettledPath(path);
      });
    };

    const firstLoad = load();
    reloadGitRef.current = load;
    const onFocus = () => {
      if (!shownRef.current) deferred.current.git = true;
      else if (!document.hidden) load();
    };
    const onGit = onFocus;
    let timer = 0;
    const queued = new Set<EditorWorkTicket>();
    const onDisk = (mtimeMs?: number | null) => {
      // A sample of the very bytes both the diff and the text rest on changes nothing.
      if (
        mtimeMs !== undefined &&
        mtimeMs === heldDiskStamp &&
        mtimeMs === diskStampRef.current &&
        !pendingDiskRef.current
      )
        return;
      const accepted = editorClosure.operation("diff-watch-reconcile");
      if (!accepted) {
        editorClosure.external(() => {
          deferred.current.git = true;
          deferred.current.disk = true;
          if (dirtyRef.current) {
            raiseDiskConflict(pendingDiskRef, diskChangeVersion, setDiskConflict);
          }
        });
        return;
      }
      if (!shownRef.current) {
        deferred.current.git = true;
        deferred.current.disk = true;
        accepted();
        return;
      }
      queued.add(accepted);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        const original = [...queued];
        queued.clear();
        timer = 0;
        void Promise.allSettled([load(), reloadFromDisk(false, original[0])]).then(() =>
          original.forEach((ticket) => ticket()),
        );
      }, 50);
    };
    const stopAppForeground = subscribeAppForeground(onFocus);
    document.addEventListener("visibilitychange", onFocus);
    const unsubGit = subscribeGitChanged(onGit, { cwd });
    // Watched from the first diff on, with the time of the bytes it read: the watcher's first
    // sample is then compared with them instead of always reading and diffing again.
    let unsubWatch = () => {};
    const watch = () => {
      if (!cancelled) unsubWatch = watchFile(path, onDisk, heldDiskStamp);
    };
    void firstLoad.then(watch, watch);
    return () => {
      cancelled = true;
      reloadGitRef.current = null;
      window.clearTimeout(timer);
      for (const ticket of queued) ticket();
      queued.clear();
      stopAppForeground();
      document.removeEventListener("visibilitychange", onFocus);
      unsubGit();
      unsubWatch();
    };
  }, [cwd, path, reloadFromDisk, showDiff, editorClosure]);

  // Picking the file's other side in the Changes panel reuses this editor.
  const shownChangeKind = useRef(changeKind);
  useEffect(() => {
    if (shownChangeKind.current === changeKind) return;
    shownChangeKind.current = changeKind;
    reloadGitRef.current?.();
  }, [changeKind]);

  const currentBase = gitBase?.path === path ? gitBase : null;
  const gitDiff = currentBase?.kind === "disk" ? null : currentBase;
  const gitOriginal =
    currentBase?.kind === "disk" && loadState.status === "ready"
      ? loadState.content
      : (gitDiff?.original ?? null);

  useEffect(() => {
    if (loadState.status !== "ready") return;
    let timer = 0;
    const queued = new Set<EditorWorkTicket>();
    const onChange = (mtimeMs?: number | null) => {
      // The first sample after a read, or one equal to it, is the text already held.
      if (mtimeMs !== undefined && mtimeMs === diskStampRef.current && !pendingDiskRef.current)
        return;
      const accepted = editorClosure.operation("watch-reconcile");
      if (!accepted) {
        editorClosure.external(() => {
          deferred.current.disk = true;
          if (dirtyRef.current) {
            raiseDiskConflict(pendingDiskRef, diskChangeVersion, setDiskConflict);
          }
        });
        return;
      }
      if (dirtyRef.current) {
        // Block saving at once, then clear it if the text on disk is unchanged.
        pendingDiskRef.current = true;
        diskChangeVersion.current += 1;
        // Even while hidden: autosave stays blocked until this read clears it.
        void reloadFromDisk(false, accepted).finally(accepted);
        return;
      }
      if (!shownRef.current) {
        deferred.current.disk = true;
        accepted();
        return;
      }
      queued.add(accepted);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        const original = [...queued];
        queued.clear();
        timer = 0;
        void reloadFromDisk(false, original[0]).finally(() =>
          original.forEach((ticket) => ticket()),
        );
      }, 50);
    };
    const stop = watchFile(path, onChange, diskStampRef.current);
    return () => {
      window.clearTimeout(timer);
      for (const ticket of queued) ticket();
      queued.clear();
      stop();
    };
  }, [loadState.status, path, reloadFromDisk, editorClosure]);

  // Catch up once on what changed while another tab was in front.
  useEffect(() => {
    if (!shown || editorClosure.closed()) return;
    const pending = deferred.current;
    if (pending.git) reloadGitRef.current?.();
    if (pending.disk) void reloadFromDisk();
    pending.git = false;
    pending.disk = false;
  }, [shown, reloadFromDisk, editorClosure, admissionRetry]);

  const save = useCallback(
    async (content: string, parent?: EditorWorkTicket) => {
      // Capture this exact write before queueing or awaiting filesystem work.
      const settled = editorClosure.operation("filesystem-save", parent);
      if (!settled) throw new Error(t("Preparing checkpoint…"));
      const capture = settled.apply(() => captureDraft(content));
      const draftHandle = draftHandleRef.current;
      const generation = ++saveGeneration.current;
      const allowedOverwrite = overwriteVersion.current;
      overwriteVersion.current = null;
      // Do not let an older watcher read replace the baseline of this save.
      loadGeneration.current += 1;
      setSaveState({ status: "saving" });
      try {
        const serializedContent = restoreMixedLineEndings(
          content,
          lineEndingSourceRef.current,
          eolRef.current,
        );
        const operation = saveQueue.current.then(() => {
          if (pendingDiskRef.current && allowedOverwrite !== diskChangeVersion.current) {
            setDiskConflict(true);
            throw new Error(t("The file changed on disk. Reload or overwrite before saving."));
          }
          // An owner-chosen overwrite is unconditional; any other save refuses a changed file.
          const overwriting = pendingDiskRef.current;
          return writeTextFileChecked(
            path,
            serializedContent,
            overwriting ? undefined : diskVersionRef.current,
          );
        });
        saveQueue.current = operation.catch((error) => {
          console.warn("FileEditor operation failed", error);
        });
        const written = await operation;
        if (capture && draftHandle) {
          // Native reporting is independent of the completed filesystem write.
          // A retry here must never repeat writeTextFile.
          void draftHandle.reportSaved(capture).catch(() => {});
        }
        if (
          currentIdentity.current.path !== path ||
          currentIdentity.current.documentId !== documentId
        )
          return;
        settled.apply(() => {
          recoveryReviewRef.current = false;
          diskTextRef.current = serializedContent;
          diskVersionRef.current = written.version;
          setDiskVerificationError(null);
          draftBaselineRef.current = serializedContent;
          lineEndingSourceRef.current = serializedContent;
          pendingDiskRef.current = false;
          setDiskConflict(false);
          // Keep the reload prop at the saved baseline, so restoring the initial
          // text still changes it. CodeMirror preserves any newer dirty edits.
          setLoadState((current) =>
            current.status === "ready" ? { status: "ready", content } : current,
          );
        });
        const savedStamp = await syncWatchedMtime(path);
        // Only while the text written is still the one held: a later read owns the stamp.
        if (diskTextRef.current === serializedContent) diskStampRef.current = savedStamp;
        notifyGitChanged(cwd, "index");
        if (generation === saveGeneration.current) {
          setSaveState({ status: "saved" });
        }
      } catch (error) {
        const changed = isFileChangedError(error);
        if (changed) {
          // The draft stays; the disk-conflict bar offers Reload or Overwrite.
          raiseDiskConflict(pendingDiskRef, diskChangeVersion, setDiskConflict);
        }
        if (generation === saveGeneration.current) {
          if (changed) {
            setSaveState({
              status: "error",
              message: t("The file changed on disk. Reload or overwrite before saving."),
            });
          } else {
            await reportFailure(error, {
              toast: {
                show: ({ message }) => {
                  if (generation === saveGeneration.current)
                    setSaveState({ status: "error", message });
                },
              },
            });
          }
        }
        throw error;
      } finally {
        settled();
      }
    },
    [cwd, path, documentId, captureDraft, editorClosure],
  );

  // Another editor on this file, showing the same text, wrote `content`: adopt
  // it as the disk baseline as this editor's own save would, so that write is
  // not mistaken for a change on disk.
  const peerSaved = useCallback(
    (content: string) => {
      const latest = latestDocumentRef.current;
      let serializedContent: string;
      try {
        serializedContent = restoreMixedLineEndings(
          content,
          lineEndingSourceRef.current,
          eolRef.current,
        );
      } catch (error) {
        setSaveState({
          status: "error",
          message: errorText(error),
        });
        return;
      }
      loadGeneration.current += 1;
      recoveryReviewRef.current = false;
      diskTextRef.current = serializedContent;
      diskStampRef.current = undefined;
      // Adopt the stamp the peer's write returned; without it a save here would skip the check.
      const peerVersion = writtenTextVersion(path, serializedContent);
      const verifyGeneration = loadGeneration.current;
      if (peerVersion || !isConnectedMachinePath(path)) diskVersionRef.current = peerVersion;
      else {
        // No stamp known: a stamp no file carries makes a save before the re-read refuse.
        diskVersionRef.current = UNVERIFIED_DISK_VERSION;
        void readTextFileVersioned(path)
          .then((disk) => {
            if (loadGeneration.current !== verifyGeneration) return;
            if (disk.version && disk.text === serializedContent) {
              diskVersionRef.current = disk.version;
              return;
            }
            // Someone else changed the file after the peer's save.
            raiseDiskConflict(pendingDiskRef, diskChangeVersion, setDiskConflict);
          })
          .catch((error) => {
            console.warn("FileEditor peer-save verification failed", error);
          });
      }
      setDiskVerificationError(null);
      draftBaselineRef.current = serializedContent;
      lineEndingSourceRef.current = serializedContent;
      pendingDiskRef.current = false;
      setDiskConflict(false);
      setLoadState((current) =>
        current.status === "ready" ? { status: "ready", content } : current,
      );
      const draftHandle = draftHandleRef.current;
      const capture = captureDraft(content);
      if (capture && draftHandle) void draftHandle.reportSaved(capture).catch(() => {});
      // Text typed after that save is still a draft here.
      if (latest !== null && latest.toString() !== content) captureDraft(latest);
      setSaveState({ status: "saved" });
    },
    [captureDraft, path],
  );

  const stageGit = useCallback(
    async (contents: string) => {
      const relative = displayPath(path, cwd);
      if (!cwd || cwd === "~" || !relative || relative === path) {
        throw new Error(t("Can’t stage this file"));
      }
      if (!gitDiff || gitDiff.kind !== "unstaged") {
        throw new Error(t("Only unstaged changes can be staged"));
      }
      try {
        // Keep the index convention outside the selected text hunk.
        await gitStageContents(
          cwd,
          relative,
          restoreMixedLineEndings(contents, gitDiff.originalRaw, gitDiff.lineEnding),
          gitDiff.originalRaw,
        );
        notifyGitChanged(cwd, "index");
      } catch (error) {
        await reportFailure(error, {
          toast: {
            show: ({ message }) => {
              if (currentIdentity.current.path === path) setSaveState({ status: "error", message });
            },
          },
        });
        throw error;
      }
    },
    [cwd, path, gitDiff],
  );

  const dirtyChange = useCallback(
    (dirty: boolean) => {
      const needsGitBase = dirty && !dirtyRef.current && currentBase?.kind === "disk";
      dirtyRef.current = dirty;
      if (needsGitBase) reloadGitRef.current?.();
      setDirty(dirty);
      onDirtyChange(path, dirty);
      if (dirty) {
        setSaveState((current) => (current.status === "saving" ? current : { status: "idle" }));
        return;
      }
      if (pendingDiskRef.current) {
        pendingDiskRef.current = false;
        void reloadFromDisk();
      }
    },
    [currentBase, onDirtyChange, path, reloadFromDisk],
  );

  const errorCountChange = useCallback(
    (count: number) => onErrorCountChange?.(path, count),
    [onErrorCountChange, path],
  );
  const edited = useCallback(() => {
    editVersion.current += 1;
  }, []);
  // Only previews read the draft; copying the whole text and re-rendering on
  // every keystroke is skipped while the source is what is on screen.
  const docChange = mode === "preview" ? setDraft : undefined;

  const resolveDraft = async (decision: "restore" | "replace") => {
    const handle = draftHandleRef.current;
    const record = draftPersistence?.currentDraft;
    if (!handle || !record || draftActionRef.current) return;
    const identity = handle.observe();
    if (identity.documentId !== documentId || identity.path !== path) return;
    const generation = draftViewGeneration.current;
    const settled = editorClosure.operation("draft-decision");
    if (!settled) {
      setDraftActionNotice(t("The editor is busy closing or moving. Try again in a moment."));
      return;
    }
    draftActionRef.current = true;
    setDraftAction(decision);
    setDraftActionNotice(null);
    try {
      if (decision === "restore" && dirtyRef.current) {
        throw new Error(t("Keep or save your current edits before restoring this draft."));
      }
      handle.resolveInitialization({
        decision,
        revision: record.metadata.revision,
        payloadDigest: record.metadata.payloadDigest,
      });
      if (decision === "restore") {
        const payload = record.payload;
        // Keep the original disk baseline distinct from the recovered document.
        // A changed disk file still requires the existing overwrite choice.
        draftBaselineRef.current = payload.diskBaseline;
        pendingDiskRef.current = diskTextRef.current !== payload.diskBaseline;
        if (pendingDiskRef.current) diskChangeVersion.current += 1;
        setDiskConflict(pendingDiskRef.current);
        eolRef.current = payload.eol === "crlf" ? "\r\n" : payload.eol === "cr" ? "\r" : "\n";
        lineEndingSourceRef.current =
          payload.serializedText ?? restoreLineEnding(payload.text, eolRef.current);
        recoveryReviewRef.current = true;
        setLoadState({ status: "ready", content: normalizeLineBreaks(payload.diskBaseline) });
        setDraft(payload.text);
        setRecoveredText(payload.text);
        setEditorRevision((value) => value + 1);
        setMode("source");
        captureDraft(payload.text);
      } else {
        const text = latestDocumentRef.current;
        if (text !== null) captureDraft(text);
      }
      await handle.flush();
    } catch (error) {
      if (generation === draftViewGeneration.current)
        await reportFailure(error, {
          toast: {
            show: ({ message }) => {
              if (generation === draftViewGeneration.current) setDraftActionNotice(message);
            },
          },
        });
    } finally {
      settled();
      if (generation === draftViewGeneration.current) {
        draftActionRef.current = false;
        setDraftAction(null);
      }
    }
  };

  const retryDraft = async () => {
    if (draftActionRef.current) return;
    const generation = draftViewGeneration.current;
    const settled = editorClosure.operation("draft-retry");
    if (!settled) {
      setDraftActionNotice(t("The editor is busy closing or moving. Try again in a moment."));
      return;
    }
    draftActionRef.current = true;
    setDraftAction("replace");
    setDraftActionNotice(null);
    try {
      await draftHandleRef.current?.retry();
    } catch (error) {
      if (generation === draftViewGeneration.current)
        await reportFailure(error, {
          toast: {
            show: ({ message }) => {
              if (generation === draftViewGeneration.current) setDraftActionNotice(message);
            },
          },
        });
    } finally {
      settled();
      if (generation === draftViewGeneration.current) {
        draftActionRef.current = false;
        setDraftAction(null);
      }
    }
  };

  const relativePath = path.startsWith(`${cwd}/`) ? path.slice(cwd.length + 1) : path;
  const footerBlameReason = useInlineBlameUnavailableReason(cwd, path);
  const diffRelative = showDiff ? displayPath(path, cwd) : "";
  const diffPending =
    showDiff &&
    !!cwd &&
    cwd !== "~" &&
    !!diffRelative &&
    diffRelative !== path &&
    gitSettledPath !== path &&
    renderedDocumentRef.current !== documentId;

  if (loadError) {
    return (
      <FileLoadError
        path={path}
        message={loadError}
        retryable={loadState.status !== "error" || !isUnsupportedRemoteRoute(loadState.error)}
        onRetry={retryDocumentLoad}
      />
    );
  }

  if (loadState.status !== "ready" || diffPending) {
    return (
      <SurfaceLoading delay={false} title={t("Opening {p0}…", { p0: basename(path) })}>
        <div className="flex w-full max-w-md flex-col gap-2">
          <SkeletonBar width="42%" height="0.75rem" />
          <SkeletonBar width="92%" height="0.625rem" />
          <SkeletonBar width="78%" height="0.625rem" />
          <SkeletonBar width="86%" height="0.625rem" />
          <SkeletonBar width="60%" height="0.625rem" />
        </div>
      </SurfaceLoading>
    );
  }

  renderedDocumentRef.current = documentId;
  const hasMarkdownShell = Boolean(markdown || svg || html || viewKind);
  const saveAction = (
    <Button
      size="sm"
      variant="ghost"
      tone={saveState.status === "error" ? "danger" : dirty ? "accent" : "neutral"}
      iconOnly
      label={t("Save")}
      tooltip={t("Save")}
      shortcut="Mod+S"
      disabled={editorClosure.closed() || (!dirty && saveState.status !== "error")}
      disabledReason={editorClosure.closed() ? t("Preparing checkpoint…") : t("No unsaved changes")}
      loading={saveState.status === "saving"}
      onClick={() => void requestSave()}
      className="shrink-0"
    >
      <Save className="icon-sm" strokeWidth={1.5} />
    </Button>
  );
  const revealAction = (
    <Button
      size="sm"
      iconOnly
      label={revealLabel()}
      tooltip={revealLabel()}
      variant="ghost"
      onClick={() =>
        void revealInFileManager(path).catch((error: unknown) =>
          setChromeError({
            title: t("Couldn’t open the file location"),
            details: String(error),
          }),
        )
      }
    >
      <Folder className="icon-sm" strokeWidth={1.5} />
    </Button>
  );
  const chromeAction = (
    <Button
      size="sm"
      variant="ghost"
      iconOnly
      label={t("Open in Chrome")}
      tooltip={t("Open in Chrome")}
      disabled={openingChrome || isRemoteProjectPath(path)}
      disabledReason={
        isRemoteProjectPath(path)
          ? t("Open in Chrome is available for local HTML files.")
          : undefined
      }
      loading={openingChrome}
      onClick={() => void goLive()}
    >
      <ExternalLink className="icon-sm" strokeWidth={1.5} />
    </Button>
  );
  const pathLabel = <FilePathLabel displayPath={relativePath} fullPath={path} />;
  const saveStatusText = editorClosure.closed()
    ? t("Preparing checkpoint…")
    : saveState.status === "saving"
      ? t("Saving…")
      : saveState.status === "saved" && !dirty
        ? t("Saved")
        : saveState.status === "error"
          ? t("Save failed")
          : dirty
            ? t("Unsaved changes")
            : "";
  // The Save button's loading spinner visually owns "saving"; LiveText stays sr-only for screen readers.
  const saveStatusVisible =
    editorClosure.closed() ||
    (saveState.status === "saved" && !dirty) ||
    saveState.status === "error";
  const saveStatus = (
    <>
      <LiveText
        text={saveStatusText}
        tone={saveStatusVisible && saveState.status === "error" ? "danger" : "inherit"}
        truncate={saveStatusVisible && saveState.status !== "error"}
        className={
          !saveStatusVisible
            ? "sr-only"
            : saveState.status === "error"
              ? "min-w-0 break-words py-1"
              : "min-w-0 max-w-64"
        }
      />
      {saveState.status === "error" ? (
        <ErrorDetails title={t("Save failed")} detail={saveState.message} className="shrink-0" />
      ) : null}
    </>
  );
  // One document/save/recovery/capture binding list for the plain file and the
  // Markdown/SVG/HTML Source pane; they differ only in the view arguments below.
  const sourceEditorKey = fileSourceEditorKey(documentId, reloadKey, editorRevision);
  const mergeConflictMode =
    !hasMarkdownShell && recoveredText === undefined && hasConflictMarkers(loadState.content);
  const sourceEditorContract: FileSourceEditorContract = {
    path,
    cwd,
    relativePath,
    content: loadState.content,
    initialDraft: recoveredText,
    recoveryReviewRef,
    pendingDiskRef,
    retainedState: retainedEditor,
    showDiff,
    gitOriginal,
    navigation: keepMarkdownView && mode === "preview" ? null : navigation,
    onDirtyChange: dirtyChange,
    onErrorCountChange: errorCountChange,
    onSave: save,
    onPeerSaved: peerSaved,
    saveRequestRef,
    replaceRangeRef,
    onStageGit: showDiff && gitDiff?.kind === "unstaged" ? stageGit : undefined,
    onDocumentChange: captureDraft,
    captureObserver: editorClosure,
    onEdit: edited,
    onOpenFile,
    surfaceTheme,
  };

  return (
    <div
      ref={editorRootRef}
      aria-busy={diskPending}
      className="flex h-full min-h-0 min-w-0 flex-col"
    >
      {draftPersistence?.initializationDecisionRequired ? (
        <UiText
          as="div"
          size="caption"
          tone="primary"
          {...surfaceAttributes(
            { frame: "pane", edge: "bottom" },
            "flex shrink-0 flex-wrap items-center gap-2 px-2.5 py-1",
          )}
        >
          <LiveText
            className="min-w-0 flex-1"
            text={t(
              "A saved draft is available. Restoring keeps its original disk baseline; review it before saving.",
            )}
          />
          <Button
            size="sm"
            variant="secondary"
            disabled={dirty}
            disabledReason={t("Save or discard your edits first.")}
            loading={draftAction === "restore"}
            onClick={() => void resolveDraft("restore")}
          >
            {t("Restore draft")}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            loading={draftAction === "replace"}
            disabled={draftAction === "restore"}
            disabledReason={t("Wait for the current operation to finish")}
            onClick={() => void resolveDraft("replace")}
          >
            {t("Use current document")}
          </Button>
        </UiText>
      ) : null}
      {draftActionNotice ||
      (draftPersistence?.error && draftPersistence.phase !== "unsupported") ? (
        <InlineError
          className="shrink-0"
          action={
            !draftPersistence?.initializationDecisionRequired &&
            draftPersistence?.phase !== "stale-owner"
              ? {
                  label: t("Retry draft copy"),
                  pending: draftAction !== null,
                  onClick: () => void retryDraft(),
                }
              : undefined
          }
        >
          {draftActionNotice ??
            t("Draft recovery copy could not be confirmed. Keep this editor open.")}
        </InlineError>
      ) : null}
      {(diskConflict || (diskError && dirty)) && (
        <Alert
          tone="warning"
          className="shrink-0"
          action={{
            label: t("Reload from disk"),
            disabled: saveState.status === "saving",
            onClick: () => void reloadFromDisk(true),
          }}
          secondaryAction={{
            label: t("Overwrite disk version"),
            disabled: saveState.status === "saving",
            onClick: () => {
              overwriteVersion.current = diskChangeVersion.current;
              void requestSave().finally(() => {
                overwriteVersion.current = null;
              });
            },
          }}
        >
          {diskError
            ? t(
                "The disk version could not be verified. Reload reads it again; overwrite writes the recovered draft.",
              )
            : t(
                "File changed on disk. Reload discards your edits; overwrite replaces the disk version.",
              )}
        </Alert>
      )}
      {diskError && !diskConflict && !dirty ? (
        <InlineError
          className="shrink-0"
          details={diskError}
          retry={{ onRetry: () => reloadFromDisk() }}
        >
          {t("Couldn’t check the file on disk.")}
        </InlineError>
      ) : null}
      {showDiff && gitDiff?.eolOnly && (
        <UiText
          as="p"
          size="secondary"
          tone="secondary"
          {...surfaceAttributes({ frame: "pane", edge: "bottom" }, "shrink-0 px-3 py-1")}
        >
          <LiveText
            text={t("{p0} line-ending changes. Line breaks are normalized in this view.", {
              p0: gitDiff.kind === "staged" ? t("Staged") : t("Unstaged"),
            })}
          />
        </UiText>
      )}
      {hasMarkdownShell ? (
        <MarkdownViewShell
          zoomable={markdown}
          labels={
            viewKind
              ? {
                  group: t("File view"),
                  preview: viewKind === "json" ? t("Tree") : t("Log"),
                  source: t("Raw"),
                }
              : undefined
          }
          mode={mode}
          onModeChange={setMode}
          leading={
            <UiText
              as="div"
              size="caption"
              tone="muted"
              className="flex min-w-0 flex-1 items-center gap-2"
            >
              {pathLabel}
              {saveStatus}
            </UiText>
          }
          actions={
            <>
              {saveAction}
              {html ? (
                <>
                  <span ref={setHtmlToolbar} className="contents" />
                  {revealAction}
                  {chromeAction}
                </>
              ) : null}
              {mode === "source" ? <InlineBlameToggle reason={footerBlameReason} /> : null}
            </>
          }
          viewControls={
            <SurfaceThemeToggle effectiveTheme={effectiveTheme} onToggle={toggleSurfaceTheme} />
          }
          surfaceTheme={surfaceTheme}
          preview={
            markdown ? (
              <FilePreviewSearch active={active && mode === "preview"} contentVersion={draft}>
                <MarkdownEditablePreview
                  text={draft}
                  documentPath={path}
                  displayFilePath={displayPath(path, cwd)}
                  metadataLabel={t("Properties")}
                  cwd={cwd}
                  active={active && mode === "preview"}
                  surfaceTheme={surfaceTheme}
                  onOpenFile={onOpenFile}
                  onReplaceRange={applyPreviewRange}
                />
              </FilePreviewSearch>
            ) : viewKind === "json" ? (
              <JsonFileView
                text={draft}
                visible={shown && mode === "preview"}
                onShowRaw={() => setMode("source")}
              />
            ) : viewKind === "log" ? (
              <LogFileView text={draft} visible={shown && mode === "preview"} />
            ) : html ? (
              // Visibility, not focus: clicking another pane must not tear the page down.
              <HtmlPreview
                path={path}
                source={draft}
                active={shown && mode === "preview"}
                toolbarTarget={htmlToolbar}
                openActions={false}
              />
            ) : (
              <SvgPreview source={draft} name={basename(path)} />
            )
          }
          source={
            <div
              data-file-editor-source-active={shown && mode === "source" ? "true" : "false"}
              inert={!shown || mode !== "source"}
              className="flex h-full min-h-0 min-w-0 flex-col"
            >
              <CodeMirrorEditor
                key={sourceEditorKey}
                {...fileSourceEditorProps(sourceEditorContract, {
                  active: active && mode === "source",
                  shown: shown && mode === "source",
                  onDocChange: docChange,
                })}
              />
            </div>
          }
        />
      ) : (
        <>
          <UiText
            as="header"
            size="caption"
            tone="muted"
            {...surfaceAttributes(
              { frame: "pane", edge: "bottom" },
              `flex min-h-(--ui-control-height-compact) shrink-0 items-center gap-1 px-2.5 ${saveState.status === "error" || mergeConflictMode ? "flex-wrap" : ""}`,
            )}
          >
            {showDiff && !mergeConflictMode ? (
              <span ref={setDiffStat} className="contents" />
            ) : null}
            {pathLabel}
            {saveStatus}
            {mergeConflictMode ? (
              <span ref={setConflictToolbar} className="contents" />
            ) : (
              <>
                <InlineBlameToggle reason={footerBlameReason} />
                <SurfaceThemeToggle effectiveTheme={effectiveTheme} onToggle={toggleSurfaceTheme} />
                {showDiff ? (
                  <>
                    <Divider orientation="vertical" inset="sm" decorative />
                    <span ref={setDiffToolbar} className="contents" />
                  </>
                ) : null}
                {saveAction}
              </>
            )}
          </UiText>
          <div data-surface-theme={surfaceTheme} className="flex min-h-0 min-w-0 flex-1 flex-col">
            <CodeMirrorEditor
              key={sourceEditorKey}
              {...fileSourceEditorProps(sourceEditorContract, { active, shown })}
              toolbarTarget={
                mergeConflictMode
                  ? { stat: null, nav: null, conflict: conflictToolbar }
                  : showDiff
                    ? { stat: diffStat, nav: diffToolbar }
                    : undefined
              }
            />
          </div>
        </>
      )}
      {chromeError ? (
        <InlineError
          {...surfaceAttributes({ frame: "pane", edge: "top" }, "shrink-0 px-2.5 py-1")}
          details={chromeError.details}
        >
          {chromeError.title}
        </InlineError>
      ) : null}
      {folderBrowser}
    </div>
  );
}

/**
 * SVG is text, so it stays editable in CodeMirror and renders through an
 * `<img>` rather than inline. In that context the webview runs no script and
 * fetches no external reference the document asks for, which is what makes it
 * safe to preview a file the agent may have just written.
 */
function SvgPreview({ source, name }: { source: string; name: string }) {
  useLocale();
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
    const next = URL.createObjectURL(new Blob([source], { type: "image/svg+xml" }));
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [source]);

  if (!source.trim()) return <DocumentMessage title={t("Empty file")} />;
  if (failed)
    return (
      <DocumentMessage title={t("Couldn’t read this document")} error>
        {t("The file could not be read; it may be corrupt.")}
      </DocumentMessage>
    );
  if (!url) return null;
  return (
    <div
      tabIndex={0}
      role="region"
      aria-label={name}
      className="grid h-full min-w-0 place-items-center overflow-auto p-6"
    >
      <img
        src={url}
        alt={name}
        onError={() => setFailed(true)}
        className="max-h-full max-w-full object-contain"
      />
    </div>
  );
}

function sameDraftView(a: NativeCaptureState, b: NativeCaptureState): boolean {
  return (
    a.phase === b.phase &&
    a.pending === b.pending &&
    a.error === b.error &&
    a.disposed === b.disposed &&
    a.path === b.path &&
    a.ownerEpoch === b.ownerEpoch &&
    a.currentDraft === b.currentDraft &&
    a.acknowledgedDraft === b.acknowledgedDraft &&
    a.initializationDecisionRequired === b.initializationDecisionRequired
  );
}

function isSvgPath(path: string): boolean {
  return basename(path).toLowerCase().endsWith(".svg");
}

function isMarkdownPath(path: string): boolean {
  const name = basename(path).toLowerCase();
  const extension = name.includes(".") ? name.slice(name.lastIndexOf(".")) : "";
  return [".md", ".mdx", ".markdown"].includes(extension);
}
