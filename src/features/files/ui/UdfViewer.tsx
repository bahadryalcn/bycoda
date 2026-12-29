import { useCallback, useEffect, useRef, useState } from "react";
import { useT } from "../../../shared/i18n";
import { SurfaceLoading } from "../../../shared/ui/SurfaceLoading";
import { documentProblemParts } from "../model/documentProblemText";
import { documentProblem, type DocumentProblem } from "../model/documentViewer";
import { sanitizeDocumentBody } from "../model/documentHtml";
import { buildUpdatedUdfBytes, parseUdfBytes, type UdfTemplateMeta } from "../model/udfDocument";
import { DocumentMessage } from "./DocumentMessage";
import {
  RichDocumentPages,
  type DocumentSaveContext,
  type DocumentSaveState,
} from "./RichDocumentPages";

type State =
  | { status: "loading" }
  | {
      status: "ready";
      body: HTMLElement;
      headerBody: HTMLElement | null;
      footerBody: HTMLElement | null;
      meta: UdfTemplateMeta;
      empty: boolean;
    }
  | { status: "error"; problem: DocumentProblem };

/**
 * Right-pane viewer and WYSIWYG editor for Turkish UYAP `.udf` legal documents.
 * Preserves page properties, styles, headers, footers and exact UTF-16 character offsets on save.
 */
export default function UdfViewer({
  bytes,
  loadId,
  active = true,
  unlocked = false,
  displayFilePath,
  surfaceTheme,
  onSaveStateChange,
  onSignatureChange,
  onSaveBytes,
}: {
  bytes: Uint8Array;
  /** Changes only on external file loads/reloads; self-saves keep the same loadId. */
  loadId?: number;
  active?: boolean;
  unlocked?: boolean;
  displayFilePath?: string;
  surfaceTheme?: "light" | "dark";
  onSaveStateChange?: (state: DocumentSaveState | null) => void;
  /** Reports whether the loaded UDF carries an electronic signature (`true`/`false`) to DocumentView's header. */
  onSignatureChange?: (signed: boolean | null) => void;
  onSaveBytes?: (
    nextBytes: Uint8Array,
    options?: { hasNewerEdits?: () => boolean },
  ) => Promise<boolean | void>;
}) {
  const t = useT();
  const [sourceState, setSourceState] = useState(() => ({
    source: {},
    bytes,
    loadId,
  }));
  const [committedBytes, setCommittedBytes] = useState<Uint8Array | null>(null);
  const isNewLoad =
    sourceState.loadId !== loadId ||
    (loadId === undefined && sourceState.bytes !== bytes && bytes !== committedBytes);
  if (isNewLoad) {
    setSourceState({ source: {}, bytes, loadId });
    setCommittedBytes(null);
  }
  const source = sourceState.source;
  const sourceRef = useRef(source);
  const committedBytesRef = useRef<Uint8Array>(bytes);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- tracks current load source identity for async save callbacks
  useEffect(() => {
    sourceRef.current = source;
  }, [source]);

  const [state, setState] = useState<State>({ status: "loading" });

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- parses UYAP UDF archive bytes into a sanitized editable DOM subtree on external loads
  useEffect(() => {
    let cancelled = false;
    const initialBytes = sourceState.bytes;
    committedBytesRef.current = initialBytes;
    setState({ status: "loading" });
    parseUdfBytes(initialBytes)
      .then((parsed) => {
        if (cancelled) return;
        const body = sanitizeDocumentBody(parsed.html);
        const headerBody = parsed.headerHtml ? sanitizeDocumentBody(parsed.headerHtml) : null;
        const footerBody = parsed.footerHtml ? sanitizeDocumentBody(parsed.footerHtml) : null;
        setState({
          status: "ready",
          body,
          headerBody,
          footerBody,
          meta: parsed.meta,
          empty: ![...body.childNodes].some(
            (node) => node.nodeType !== Node.TEXT_NODE || node.textContent?.trim(),
          ),
        });
      })
      .catch((cause: unknown) => {
        if (!cancelled) {
          setState({ status: "error", problem: documentProblem(cause) });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [sourceState]);

  const meta = state.status === "ready" ? state.meta : null;
  const hasSignature = meta ? meta.hasSignature : null;

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- publishes UDF electronic signature status to DocumentView's compact header indicator and clears it on unmount
  useEffect(() => {
    if (!onSignatureChange) return;
    onSignatureChange(hasSignature);
    return () => onSignatureChange(null);
  }, [hasSignature, onSignatureChange]);

  const handleSerializeAndSave = useCallback(
    async (page: HTMLElement, context: DocumentSaveContext) => {
      if (!onSaveBytes || !meta) return;
      const saveSource = sourceRef.current;
      const updated = buildUpdatedUdfBytes(committedBytesRef.current, page, meta);
      const saved = await onSaveBytes(updated, {
        hasNewerEdits: context.hasNewerEdits,
      });
      if (saved === false || sourceRef.current !== saveSource) return saved;
      committedBytesRef.current = updated;
      setCommittedBytes(updated);
      setState((current) =>
        current.status === "ready"
          ? {
              ...current,
              meta: { ...current.meta, hasSignature: false, signatureEntries: [] },
            }
          : current,
      );
      return saved;
    },
    [meta, onSaveBytes],
  );

  if (state.status === "loading") {
    return <SurfaceLoading label={t("Converting document…")} />;
  }
  if (state.status === "error") {
    return (
      <DocumentMessage
        title={t("Couldn’t read this document")}
        error
        detail={documentProblemParts(state.problem).detail}
      >
        {documentProblemParts(state.problem).reason}
      </DocumentMessage>
    );
  }
  if (state.empty && !onSaveBytes) {
    return <DocumentMessage title={t("This document has no readable content")} />;
  }

  return (
    <RichDocumentPages
      body={state.body}
      zoomKind="udf"
      readOnly={!unlocked}
      active={active}
      displayFilePath={displayFilePath}
      surfaceTheme={surfaceTheme}
      supportsAlignment
      headerBody={state.headerBody}
      footerBody={state.footerBody}
      onSaveStateChange={onSaveStateChange}
      onSerializeAndSave={onSaveBytes ? handleSerializeAndSave : undefined}
    />
  );
}
