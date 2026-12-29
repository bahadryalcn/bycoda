import { useEffect, useState } from "react";
import { t, useLocale } from "../../../shared/i18n/technical";
import { SurfaceLoading } from "../../../shared/ui/SurfaceLoading";
import { loadDocx } from "../model/docxClient";
import { documentProblemParts } from "../model/documentProblemText";
import { documentProblem, type DocumentProblem } from "../model/documentViewer";
import { sanitizeDocumentBody } from "../model/documentHtml";
import { DocumentMessage } from "./DocumentMessage";
import { RichDocumentPages } from "./RichDocumentPages";

type State =
  | { status: "loading" }
  | { status: "ready"; body: HTMLElement; empty: boolean }
  | { status: "error"; problem: DocumentProblem };

/** Read-only Word preview; editing happens in the default app. */
export default function DocxViewer({
  bytes,
  active = true,
  displayFilePath,
  surfaceTheme,
}: {
  bytes: Uint8Array;
  active?: boolean;
  displayFilePath?: string;
  surfaceTheme?: "light" | "dark";
}) {
  useLocale();
  const [state, setState] = useState<State>({ status: "loading" });

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- converts DOCX binary bytes into a sanitized DOM subtree via worker
  useEffect(() => {
    const controller = new AbortController();
    setState({ status: "loading" });
    loadDocx(bytes, controller.signal)
      .then((html) => {
        if (!controller.signal.aborted) {
          const body = sanitizeDocumentBody(html);
          setState({
            status: "ready",
            body,
            empty: ![...body.childNodes].some(
              (node) => node.nodeType !== Node.TEXT_NODE || node.textContent?.trim(),
            ),
          });
        }
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) {
          setState({ status: "error", problem: documentProblem(cause) });
        }
      });
    return () => {
      controller.abort();
    };
  }, [bytes]);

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
  if (state.empty) {
    return <DocumentMessage title={t("This document has no readable content")} />;
  }
  return (
    <RichDocumentPages
      body={state.body}
      zoomKind="docx"
      readOnly
      active={active}
      displayFilePath={displayFilePath}
      surfaceTheme={surfaceTheme}
    />
  );
}
