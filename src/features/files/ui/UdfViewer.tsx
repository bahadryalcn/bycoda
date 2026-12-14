import { useCallback, useEffect, useState } from "react";
import { t, useLocale } from "../../../shared/i18n/technical";
import { SurfaceLoading } from "../../../shared/ui/SurfaceLoading";
import { documentProblemParts } from "../model/documentProblemText";
import { documentProblem, type DocumentProblem } from "../model/documentViewer";
import { sanitizeDocumentBody } from "../model/documentHtml";
import { buildUpdatedUdfBytes, parseUdfBytes, type UdfTemplateMeta } from "../model/udfDocument";
import { DocumentMessage } from "./DocumentMessage";
import { RichDocumentPages, type DocumentSaveState } from "./RichDocumentPages";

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
  active = true,
  unlocked = false,
  displayFilePath,
  surfaceTheme,
  onSaveStateChange,
  onSignatureChange,
  onSaveBytes,
}: {
  bytes: Uint8Array;
  active?: boolean;
  unlocked?: boolean;
  displayFilePath?: string;
  surfaceTheme?: "light" | "dark";
  onSaveStateChange?: (state: DocumentSaveState | null) => void;
  /** Reports whether the loaded UDF carries an electronic signature (`true`/`false`) to DocumentView's header. */
  onSignatureChange?: (signed: boolean | null) => void;
  onSaveBytes?: (nextBytes: Uint8Array) => Promise<void>;
}) {
  useLocale();
  const [state, setState] = useState<State>({ status: "loading" });

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- parses UYAP UDF archive bytes into a sanitized editable DOM subtree
  useEffect(() => {
    let cancelled = false;
    setState({ status: "loading" });
    parseUdfBytes(bytes)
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
  }, [bytes]);

  const meta = state.status === "ready" ? state.meta : null;
  const hasSignature = meta ? meta.hasSignature : null;

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- publishes UDF electronic signature status to DocumentView's compact header indicator and clears it on unmount
  useEffect(() => {
    if (!onSignatureChange) return;
    onSignatureChange(hasSignature);
    return () => onSignatureChange(null);
  }, [hasSignature, onSignatureChange]);

  const handleSerializeAndSave = useCallback(
    async (page: HTMLElement) => {
      if (!onSaveBytes || !meta) return;
      const updated = buildUpdatedUdfBytes(bytes, page, meta);
      await onSaveBytes(updated);
    },
    [bytes, meta, onSaveBytes],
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
