import { SurfaceLoading } from "../../../shared/ui/SurfaceLoading";
import { Button } from "../../../shared/ui/Button";
import { Text } from "../../../shared/ui/Text";
import { InlineError } from "../../../shared/ui/InlineError";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import {
  Bold,
  Heading,
  Italic,
  ListBullet,
  ListNumbered,
  Pencil,
  Save,
  Underline,
} from "../../../shared/ui/icons";
import { t, useLocale } from "../../../shared/i18n/technical";
import { errorText } from "../../../shared/lib/errors";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { loadDocx } from "../model/docxClient";
import { buildUpdatedDocxBytes } from "../model/docxEdit";
import { documentProblemParts } from "../model/documentProblemText";
import { documentProblem, type DocumentProblem } from "../model/documentViewer";
import { sanitizeDocumentBody } from "../model/documentHtml";
import { DocumentMessage } from "./DocumentMessage";
import { useAnchoredZoom } from "./documentZoom";
import { ZoomBadge } from "./ZoomBadge";

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 3;

type State =
  | { status: "loading" }
  | { status: "ready"; body: HTMLElement; empty: boolean }
  | { status: "error"; problem: DocumentProblem };

// Descendant styles for the converted markup, which carries no classes of its own.
const DOCUMENT_CLASS = [
  "mx-auto max-w-[820px] px-6 py-6 text-ui-body leading-7 text-content select-text break-words",
  "[&_h1]:mb-3 [&_h1]:mt-6 [&_h1]:text-ui-heading [&_h1]:font-medium",
  "[&_h2]:mb-2 [&_h2]:mt-5 [&_h2]:text-ui-title [&_h2]:font-medium",
  "[&_h3]:mb-2 [&_h3]:mt-4 [&_h3]:text-ui-body [&_h3]:font-medium",
  "[&_h4]:mt-3 [&_h4]:font-medium [&_h5]:mt-3 [&_h5]:font-medium [&_h6]:mt-3 [&_h6]:font-medium",
  "[&_p]:my-3",
  "[&_ul]:my-3 [&_ul]:list-disc [&_ul]:pl-6 [&_ol]:my-3 [&_ol]:list-decimal [&_ol]:pl-6",
  "[&_a]:underline [&_a]:decoration-(--ui-text-muted)",
  "[&_img]:my-3 [&_img]:max-w-full",
  "[&_table]:my-4 [&_table]:border-collapse [&_td]:border [&_td]:border-stroke [&_td]:px-2 [&_td]:py-1 [&_td]:align-top [&_th]:border [&_th]:border-stroke [&_th]:px-2 [&_th]:py-1",
].join(" ");

export default function DocxViewer({
  bytes,
  onSaveBytes,
}: {
  bytes: Uint8Array;
  onSaveBytes?: (nextBytes: Uint8Array) => Promise<void>;
}) {
  useLocale();
  const [state, setState] = useState<State>({ status: "loading" });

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
  if (state.empty && !onSaveBytes) {
    return <DocumentMessage title={t("This document has no readable content")} />;
  }
  return <DocxPages body={state.body} bytes={bytes} onSaveBytes={onSaveBytes} />;
}

function DocxPages({
  body,
  bytes,
  onSaveBytes,
}: {
  body: HTMLElement;
  bytes: Uint8Array;
  onSaveBytes?: (nextBytes: Uint8Array) => Promise<void>;
}) {
  useLocale();
  const scrollRef = useRef<HTMLDivElement>(null);
  const pageRef = useRef<HTMLDivElement>(null);
  const [editing, setEditing] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  // Retain nodes through StrictMode effect replay without parsing sanitized HTML
  // a second time. Each viewer owns this bounded, already-sanitized tree.
  const nodes = useMemo(() => [...body.childNodes], [body]);
  useLayoutEffect(() => {
    const page = pageRef.current;
    if (!page) return;
    let index = 0;
    let frame = 0;
    const append = () => {
      const fragment = document.createDocumentFragment();
      const deadline = performance.now() + 6;
      let count = 0;
      do {
        fragment.append(nodes[index++]);
        count += 1;
      } while (index < nodes.length && count < 50 && performance.now() < deadline);
      page.append(fragment);
      if (index < nodes.length) frame = requestAnimationFrame(append);
    };
    if (nodes.length) append();
    return () => {
      cancelAnimationFrame(frame);
      // Return owned nodes in source order so a StrictMode/Activity replay can
      // reattach the complete sanitized document without reparsing or cloning it.
      for (const node of nodes) body.append(node);
      page.replaceChildren();
    };
  }, [body, nodes]);
  const { zoom, reset } = useAnchoredZoom(scrollRef, "docx", {
    min: MIN_ZOOM,
    max: MAX_ZOOM,
  });

  const handleSave = useCallback(async () => {
    if (!onSaveBytes || !pageRef.current || !dirty || saving) return;
    setSaving(true);
    setSaveError(null);
    try {
      const updated = buildUpdatedDocxBytes(bytes, pageRef.current);
      await onSaveBytes(updated);
      setDirty(false);
    } catch (error) {
      setSaveError(errorText(error));
    } finally {
      setSaving(false);
    }
  }, [bytes, dirty, onSaveBytes, saving]);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- binds window Ctrl/Cmd+S shortcut while editing a Word document
  useEffect(() => {
    if (!onSaveBytes || !dirty) return;
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        void handleSave();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onSaveBytes, dirty, handleSave]);

  const execFormat = (command: string, value?: string) => {
    pageRef.current?.focus();
    document.execCommand(command, false, value);
    setDirty(true);
  };

  return (
    <div className="relative flex h-full min-h-0 flex-col">
      {onSaveBytes ? (
        <div
          {...surfaceAttributes(
            { frame: "pane", edge: "bottom" },
            "flex min-h-(--ui-control-height-compact) shrink-0 flex-wrap items-center gap-1 px-2.5 py-1",
          )}
        >
          <Button
            size="sm"
            variant={editing ? "secondary" : "ghost"}
            pressed={editing}
            startIcon={<Pencil className="icon-xs" />}
            tooltip={editing ? t("Stop editing") : t("Edit document")}
            onClick={() => {
              const next = !editing;
              setEditing(next);
              if (next) requestAnimationFrame(() => pageRef.current?.focus());
            }}
          >
            {editing ? t("Editing") : t("Edit")}
          </Button>
          {editing ? (
            <>
              <Button
                size="sm"
                variant="ghost"
                iconOnly
                label={t("Bold")}
                tooltip={t("Bold")}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => execFormat("bold")}
              >
                <Bold className="icon-xs" />
              </Button>
              <Button
                size="sm"
                variant="ghost"
                iconOnly
                label={t("Italic")}
                tooltip={t("Italic")}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => execFormat("italic")}
              >
                <Italic className="icon-xs" />
              </Button>
              <Button
                size="sm"
                variant="ghost"
                iconOnly
                label={t("Underline")}
                tooltip={t("Underline")}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => execFormat("underline")}
              >
                <Underline className="icon-xs" />
              </Button>
              <Button
                size="sm"
                variant="ghost"
                iconOnly
                label={t("Heading")}
                tooltip={t("Heading")}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => execFormat("formatBlock", "H2")}
              >
                <Heading className="icon-xs" />
              </Button>
              <Button
                size="sm"
                variant="ghost"
                iconOnly
                label={t("Bullet list")}
                tooltip={t("Bullet list")}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => execFormat("insertUnorderedList")}
              >
                <ListBullet className="icon-xs" />
              </Button>
              <Button
                size="sm"
                variant="ghost"
                iconOnly
                label={t("Numbered list")}
                tooltip={t("Numbered list")}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => execFormat("insertOrderedList")}
              >
                <ListNumbered className="icon-xs" />
              </Button>
            </>
          ) : null}
          <span className="flex-1" />
          {dirty ? (
            <Text size="caption" tone="muted" className="me-1">
              {t("Unsaved changes")}
            </Text>
          ) : null}
          <Button
            size="sm"
            variant="ghost"
            tone={dirty ? "accent" : "neutral"}
            iconOnly
            label={t("Save")}
            tooltip={t("Save")}
            shortcut="Mod+S"
            disabled={!dirty || saving}
            disabledReason={saving ? t("Saving…") : t("No unsaved changes")}
            loading={saving}
            onClick={() => void handleSave()}
          >
            <Save className="icon-sm" />
          </Button>
        </div>
      ) : null}
      {saveError ? (
        <InlineError inset="row" className="shrink-0" details={saveError}>
          {t("Save failed")}
        </InlineError>
      ) : null}
      <div
        ref={scrollRef}
        data-preview-scroll=""
        tabIndex={0}
        role="region"
        aria-label={t("Document preview")}
        className="min-h-0 flex-1 overflow-auto overscroll-contain"
      >
        <div
          ref={pageRef}
          contentEditable={editing}
          suppressContentEditableWarning
          onInput={() => {
            if (editing) setDirty(true);
          }}
          className={`${DOCUMENT_CLASS} ${editing ? "outline-none" : ""}`}
          // `zoom` scales text, spacing and the page width together.
          style={{ zoom }}
        />
      </div>
      <ZoomBadge zoom={zoom} onReset={reset} />
    </div>
  );
}
