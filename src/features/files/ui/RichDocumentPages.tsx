import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import { copyMessage } from "../../../platform/tauri/clipboard";
import { t, useLocale } from "../../../shared/i18n/technical";
import { errorText } from "../../../shared/lib/errors";
import {
  applyBlockKind,
  cycleHeading,
  getTopLevelBlock,
  handleTableTab,
  readSelectionFormatState,
  tryLiveMarkdownShortcut,
  type BlockKind,
  type SelectionFormatState,
} from "../../../shared/lib/markdownWysiwygDom";
import { Button } from "../../../shared/ui/Button";
import { DropdownMenu, type DropdownMenuItem } from "../../../shared/ui/DropdownMenu";
import {
  FloatingButtonGroup,
  type FloatingButtonGroupItem,
} from "../../../shared/ui/FloatingButtonGroup";
import { InlineError } from "../../../shared/ui/InlineError";
import { Popover } from "../../../shared/ui/Popover";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { Text } from "../../../shared/ui/Text";
import {
  Bold,
  Check,
  Copy,
  Heading,
  Italic,
  ListBullet,
  ListNumbered,
  MessageSquarePlus,
  Minus,
  Plus,
  Save,
  Table,
  Underline,
  WrapText,
} from "../../../shared/ui/icons";
import { requestAddToChat } from "../../sessions/public/quoteDraft";
import type { UdfAlignment } from "../model/udfDocument";
import { useAnchoredZoom } from "./documentZoom";
import { ZoomBadge } from "./ZoomBadge";

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 3;

export type DocumentSaveContext = {
  /** Evaluates whether the user edited the document after this save's snapshot was taken. */
  hasNewerEdits: () => boolean;
};

export type DocumentSaveState = {
  dirty: boolean;
  saving: boolean;
  /** True while progressive DOM mount is still appending remaining document blocks. */
  mounting?: boolean;
  save: () => void;
};

type SelectionPopupState = {
  rect: DOMRect;
  text: string;
  format: SelectionFormatState;
};

type CursorHandleState = {
  top: number;
  left: number;
  block: HTMLElement;
};

const EMPTY_FORMAT: SelectionFormatState = {
  bold: false,
  italic: false,
  underline: false,
  strike: false,
  code: false,
  heading: null,
  ul: false,
  ol: false,
  blockquote: false,
};

// Descendant styles for the converted document markup, which carries no classes of its own.
const DOCUMENT_CLASS = [
  "mx-auto max-w-[820px] px-10 py-6 text-ui-body leading-7 text-content select-text break-words outline-none",
  "[&_h1]:mb-3 [&_h1]:mt-6 [&_h1]:text-ui-heading [&_h1]:font-medium",
  "[&_h2]:mb-2 [&_h2]:mt-5 [&_h2]:text-ui-title [&_h2]:font-medium",
  "[&_h3]:mb-2 [&_h3]:mt-4 [&_h3]:text-ui-body [&_h3]:font-medium",
  "[&_h4]:mt-3 [&_h4]:font-medium [&_h5]:mt-3 [&_h5]:font-medium [&_h6]:mt-3 [&_h6]:font-medium",
  "[&_p]:my-3",
  "[&_ul]:my-3 [&_ul]:list-disc [&_ul]:pl-6 [&_ol]:my-3 [&_ol]:list-decimal [&_ol]:pl-6",
  "[&_a]:underline [&_a]:decoration-(--ui-text-muted)",
  "[&_img]:my-3 [&_img]:max-w-full",
  "[&_hr]:my-6 [&_hr]:border-0 [&_hr]:border-t [&_hr]:border-dashed [&_hr]:border-stroke",
  "[&_table]:my-4 [&_table]:border-collapse [&_td]:border [&_td]:border-stroke [&_td]:px-2 [&_td]:py-1 [&_td]:align-top [&_th]:border [&_th]:border-stroke [&_th]:px-2 [&_th]:py-1",
  "[&_[data-align='left']]:text-left [&_[data-align='center']]:text-center [&_[data-align='right']]:text-right [&_[data-align='justify']]:text-justify",
].join(" ");

const SECTION_CLASS =
  "mx-auto max-w-[820px] px-10 py-2 text-ui-caption text-(--ui-text-muted) select-text break-words [&_[data-align='left']]:text-left [&_[data-align='center']]:text-center [&_[data-align='right']]:text-right [&_[data-align='justify']]:text-justify";

function StaticSanitizedSection({ body, edge }: { body: HTMLElement; edge: "top" | "bottom" }) {
  const ref = useRef<HTMLDivElement>(null);
  const nodes = useMemo(() => [...body.childNodes], [body]);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- attaches owned sanitized document header/footer DOM nodes
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    for (const node of nodes) el.append(node);
    return () => {
      for (const node of nodes) body.append(node);
      el.replaceChildren();
    };
  }, [body, nodes]);

  return <div ref={ref} {...surfaceAttributes({ frame: "pane", edge }, SECTION_CLASS)} />;
}

/**
 * Shared editable rich-document page canvas used by `.docx` and `.udf` viewers.
 * Supports progressive DOM mount, anchored zoom, floating formatting toolbar, block handle,
 * optional paragraph alignment, and `Mod+S` save wired to `DocumentView`'s header bar.
 */
export function RichDocumentPages({
  body,
  zoomKind,
  active,
  displayFilePath,
  surfaceTheme,
  supportsAlignment = false,
  readOnly = false,
  notice,
  headerBody,
  footerBody,
  onSaveStateChange,
  onSerializeAndSave,
}: {
  body: HTMLElement;
  zoomKind: string;
  active: boolean;
  displayFilePath?: string;
  surfaceTheme?: "light" | "dark";
  supportsAlignment?: boolean;
  readOnly?: boolean;
  notice?: ReactNode;
  headerBody?: HTMLElement | null;
  footerBody?: HTMLElement | null;
  onSaveStateChange?: (state: DocumentSaveState | null) => void;
  onSerializeAndSave?: (page: HTMLElement, context: DocumentSaveContext) => Promise<boolean | void>;
}) {
  useLocale();
  const canSave = Boolean(onSerializeAndSave);
  const scrollRef = useRef<HTMLDivElement>(null);
  const pageRef = useRef<HTMLDivElement>(null);
  const handleButtonRef = useRef<HTMLButtonElement>(null);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [mountComplete, setMountComplete] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const mountCompleteRef = useRef(false);
  const editVersionRef = useRef(0);
  const saveSeqRef = useRef(0);
  const editable = canSave && !readOnly && mountComplete;
  const markDirty = useCallback(() => {
    editVersionRef.current += 1;
    setDirty(true);
  }, []);
  const [selectionPopup, setSelectionPopup] = useState<SelectionPopupState | null>(null);
  const [copiedSelection, setCopiedSelection] = useState(false);
  const [cursorHandle, setCursorHandle] = useState<CursorHandleState | null>(null);
  const [blockMenuOpen, setBlockMenuOpen] = useState(false);

  // Retain nodes through StrictMode effect replay without parsing sanitized HTML a second time.
  const nodes = useMemo(() => [...body.childNodes], [body]);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- progressively attaches owned sanitized document DOM nodes into the page container and unlocks editing/saving only once complete
  useLayoutEffect(() => {
    const page = pageRef.current;
    if (!page) return;
    mountCompleteRef.current = false;
    setMountComplete(false);
    let index = 0;
    let frame = 0;
    const finishMount = () => {
      mountCompleteRef.current = true;
      setMountComplete(true);
    };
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
      else finishMount();
    };
    if (nodes.length) {
      append();
    } else if (canSave) {
      const p = document.createElement("p");
      p.appendChild(document.createElement("br"));
      page.appendChild(p);
      finishMount();
    } else {
      finishMount();
    }
    return () => {
      cancelAnimationFrame(frame);
      mountCompleteRef.current = false;
      for (const node of nodes) body.append(node);
      page.replaceChildren();
    };
  }, [body, nodes, canSave]);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- resets edit/save tracking when a new document load replaces body
  useEffect(() => {
    editVersionRef.current = 0;
    saveSeqRef.current += 1;
    setDirty(false);
    setSaving(false);
    setSaveError(null);
  }, [body]);

  const { zoom, reset } = useAnchoredZoom(scrollRef, zoomKind, {
    min: MIN_ZOOM,
    max: MAX_ZOOM,
  });

  const handleSave = useCallback(async () => {
    if (
      !mountCompleteRef.current ||
      readOnly ||
      !onSerializeAndSave ||
      !pageRef.current ||
      !dirty ||
      saving
    )
      return;
    const snapshotVersion = editVersionRef.current;
    const saveSeq = ++saveSeqRef.current;
    setSaving(true);
    setSaveError(null);
    try {
      const saved = await onSerializeAndSave(pageRef.current, {
        hasNewerEdits: () => editVersionRef.current > snapshotVersion,
      });
      if (saveSeq !== saveSeqRef.current) return;
      if (saved !== false && editVersionRef.current === snapshotVersion) {
        setDirty(false);
      }
    } catch (error) {
      if (saveSeq === saveSeqRef.current) {
        setSaveError(errorText(error));
      }
    } finally {
      if (saveSeq === saveSeqRef.current) {
        setSaving(false);
      }
    }
  }, [dirty, onSerializeAndSave, readOnly, saving]);

  const saveCallbackRef = useRef(handleSave);
  saveCallbackRef.current = handleSave;
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- publishes document save readiness to DocumentView's header bar and clears it on unmount
  useEffect(() => {
    if (!canSave || !onSaveStateChange) return;
    onSaveStateChange({
      dirty,
      saving,
      mounting: !mountComplete,
      save: () => {
        void saveCallbackRef.current();
      },
    });
    return () => onSaveStateChange(null);
  }, [canSave, dirty, saving, mountComplete, onSaveStateChange]);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- binds window Ctrl/Cmd+S shortcut while editing a rich document
  useEffect(() => {
    if (!editable || !active || !dirty) return;
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        void saveCallbackRef.current();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [editable, active, dirty]);

  const refreshSelectionAndCursor = useCallback(() => {
    const page = pageRef.current;
    const scroller = scrollRef.current;
    if (!page || !scroller || !editable || !active) {
      setSelectionPopup(null);
      setCursorHandle(null);
      return;
    }

    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) {
      setSelectionPopup(null);
      return;
    }

    const range = selection.getRangeAt(0);
    if (!page.contains(range.commonAncestorContainer)) {
      setSelectionPopup(null);
      return;
    }

    const activeBlock = getTopLevelBlock(page, selection.anchorNode);
    if (activeBlock) {
      const scrollerRect = scroller.getBoundingClientRect();
      const blockRect = activeBlock.getBoundingClientRect();
      const top = Math.max(0, Math.round(blockRect.top - scrollerRect.top + scroller.scrollTop));
      const left = Math.max(
        4,
        Math.round(blockRect.left - scrollerRect.left + scroller.scrollLeft - 32),
      );
      setCursorHandle((current) =>
        current &&
        current.block === activeBlock &&
        Math.abs(current.top - top) < 2 &&
        Math.abs(current.left - left) < 2
          ? current
          : { top, left, block: activeBlock },
      );
    }

    const selectedText = selection.toString();
    if (selection.isCollapsed || selectedText.trim().length === 0) {
      setSelectionPopup(null);
      setCopiedSelection(false);
      return;
    }

    const rect = range.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) {
      setSelectionPopup(null);
      return;
    }

    const bounds = scroller.getBoundingClientRect();
    if (rect.bottom < bounds.top || rect.top > bounds.bottom) {
      setSelectionPopup(null);
      return;
    }

    setSelectionPopup({
      rect,
      text: selectedText,
      format: readSelectionFormatState(page),
    });
  }, [editable, active]);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- tracks selectionchange so the floating formatting toolbar and block handle follow the caret
  useEffect(() => {
    if (!editable || !active) {
      setSelectionPopup(null);
      setCursorHandle(null);
      setBlockMenuOpen(false);
      return;
    }
    const onSelectionChange = () => refreshSelectionAndCursor();
    document.addEventListener("selectionchange", onSelectionChange);
    return () => document.removeEventListener("selectionchange", onSelectionChange);
  }, [editable, active, refreshSelectionAndCursor]);

  const hasFloatingOverlay = selectionPopup !== null || cursorHandle !== null;
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- keeps the floating selection toolbar aligned while scrolling or resizing
  useEffect(() => {
    if (!hasFloatingOverlay) return;
    let frameId = 0;
    const schedule = () => {
      if (!frameId) {
        frameId = requestAnimationFrame(() => {
          frameId = 0;
          refreshSelectionAndCursor();
        });
      }
    };
    const scroller = scrollRef.current;
    scroller?.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    return () => {
      cancelAnimationFrame(frameId);
      scroller?.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
    };
  }, [hasFloatingOverlay, refreshSelectionAndCursor]);

  const execFormat = useCallback(
    (command: string, value?: string) => {
      if (!editable || !pageRef.current) return;
      pageRef.current.focus();
      document.execCommand(command, false, value);
      markDirty();
      requestAnimationFrame(refreshSelectionAndCursor);
    },
    [editable, markDirty, refreshSelectionAndCursor],
  );

  const applyAlignment = useCallback(
    (align: UdfAlignment) => {
      const page = pageRef.current;
      if (!editable || !page) return;
      page.focus();
      const selection = window.getSelection();
      const anchor = selection?.anchorNode ?? null;
      const cellParagraph =
        anchor &&
        (anchor instanceof Element ? anchor : anchor.parentElement)?.closest("td p, th p, li");
      const target =
        (cellParagraph as HTMLElement | null) ??
        (anchor ? getTopLevelBlock(page, anchor) : null) ??
        cursorHandle?.block ??
        null;
      if (target) {
        if (align === "left") target.removeAttribute("data-align");
        else target.setAttribute("data-align", align);
        markDirty();
        requestAnimationFrame(refreshSelectionAndCursor);
      }
      setBlockMenuOpen(false);
    },
    [editable, cursorHandle, markDirty, refreshSelectionAndCursor],
  );

  const applyBlock = useCallback(
    (id: string) => {
      if (
        id === "align-left" ||
        id === "align-center" ||
        id === "align-right" ||
        id === "align-justify"
      ) {
        applyAlignment(id.slice(6) as UdfAlignment);
        return;
      }
      const page = pageRef.current;
      if (!editable || !page) return;
      page.focus();
      if (applyBlockKind(page, id as BlockKind, cursorHandle?.block ?? null)) {
        markDirty();
        requestAnimationFrame(refreshSelectionAndCursor);
      }
      setBlockMenuOpen(false);
    },
    [editable, cursorHandle, markDirty, refreshSelectionAndCursor, applyAlignment],
  );

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const page = pageRef.current;
    if (!editable || !page) return;
    const mod = event.ctrlKey || event.metaKey;

    if (mod && !event.altKey) {
      const key = event.key.toLowerCase();
      if (key === "b") {
        event.preventDefault();
        execFormat("bold");
        return;
      }
      if (key === "i") {
        event.preventDefault();
        execFormat("italic");
        return;
      }
      if (key === "u") {
        event.preventDefault();
        execFormat("underline");
        return;
      }
    }

    if (event.key === "/" && !mod && !event.altKey) {
      const selection = window.getSelection();
      const block = selection ? getTopLevelBlock(page, selection.anchorNode) : null;
      if (
        selection?.isCollapsed &&
        block &&
        (block.tagName === "P" || block.tagName === "DIV") &&
        (block.textContent ?? "").trim() === ""
      ) {
        event.preventDefault();
        refreshSelectionAndCursor();
        setBlockMenuOpen(true);
        return;
      }
    }

    if (event.key === " " && !mod && !event.altKey && !event.shiftKey) {
      if (tryLiveMarkdownShortcut(page)) {
        event.preventDefault();
        markDirty();
        requestAnimationFrame(refreshSelectionAndCursor);
        return;
      }
    }

    if (event.key === "Tab") {
      if (handleTableTab(page, event.shiftKey)) {
        event.preventDefault();
        markDirty();
        requestAnimationFrame(refreshSelectionAndCursor);
        return;
      }
      const selection = window.getSelection();
      const anchor = selection?.anchorNode ?? null;
      const inList =
        anchor &&
        (anchor instanceof Element ? anchor : anchor.parentElement)?.closest("li") !== null;
      if (inList) {
        event.preventDefault();
        execFormat(event.shiftKey ? "outdent" : "indent");
      }
    }
  };

  const format = selectionPopup?.format ?? EMPTY_FORMAT;

  const selectionToolbarItems: FloatingButtonGroupItem[] = [
    {
      id: "bold",
      label: t("Bold"),
      icon: <Bold className="icon-xs" />,
      iconOnly: true,
      pressed: format.bold,
      shortcut: "Mod+B",
      onSelect: () => execFormat("bold"),
    },
    {
      id: "italic",
      label: t("Italic"),
      icon: <Italic className="icon-xs" />,
      iconOnly: true,
      pressed: format.italic,
      shortcut: "Mod+I",
      onSelect: () => execFormat("italic"),
    },
    {
      id: "underline",
      label: t("Underline"),
      icon: <Underline className="icon-xs" />,
      iconOnly: true,
      pressed: format.underline,
      shortcut: "Mod+U",
      onSelect: () => execFormat("underline"),
    },
    { type: "separator", id: "blocks" },
    {
      id: "heading",
      label: t("Heading"),
      icon: <Heading className="icon-xs" />,
      iconOnly: true,
      pressed: format.heading !== null,
      onSelect: () => {
        if (!pageRef.current) return;
        pageRef.current.focus();
        if (cycleHeading(pageRef.current)) {
          markDirty();
          requestAnimationFrame(refreshSelectionAndCursor);
        }
      },
    },
    {
      id: "ul",
      label: t("Bullet list"),
      icon: <ListBullet className="icon-xs" />,
      iconOnly: true,
      pressed: format.ul,
      onSelect: () => execFormat("insertUnorderedList"),
    },
    {
      id: "ol",
      label: t("Numbered list"),
      icon: <ListNumbered className="icon-xs" />,
      iconOnly: true,
      pressed: format.ol,
      onSelect: () => execFormat("insertOrderedList"),
    },
    { type: "separator", id: "actions" },
    {
      id: "copy",
      label: copiedSelection ? t("Copied") : t("Copy"),
      icon: copiedSelection ? <Check className="icon-xs" /> : <Copy className="icon-xs" />,
      iconOnly: true,
      onSelect: () => {
        const textToCopy = selectionPopup?.text;
        if (!textToCopy) return;
        void copyMessage(textToCopy)
          .then(() => setCopiedSelection(true))
          .catch(() => {});
      },
    },
    ...(displayFilePath
      ? [
          {
            id: "add-to-chat",
            label: t("Add to chat"),
            icon: <MessageSquarePlus className="icon-xs" />,
            iconOnly: true,
            onSelect: () => {
              const quoteText = selectionPopup?.text;
              if (!quoteText) return;
              requestAddToChat(`@${displayFilePath}\n\n${quoteText}`, "quote");
              setSelectionPopup(null);
            },
          },
        ]
      : []),
  ];

  const blockMenuItems: DropdownMenuItem[] = [
    {
      kind: "item",
      id: "h1",
      label: t("Heading 1"),
      icon: <Heading className="icon-sm" strokeWidth={1.5} />,
    },
    {
      kind: "item",
      id: "h2",
      label: t("Heading 2"),
      icon: <Heading className="icon-sm" strokeWidth={1.5} />,
    },
    {
      kind: "item",
      id: "h3",
      label: t("Heading 3"),
      icon: <Heading className="icon-sm" strokeWidth={1.5} />,
    },
    {
      kind: "item",
      id: "paragraph",
      label: t("Paragraph"),
      icon: <WrapText className="icon-sm" strokeWidth={1.5} />,
    },
    ...(supportsAlignment
      ? [
          { kind: "sep" as const },
          { kind: "item" as const, id: "align-left", label: t("Align left") },
          { kind: "item" as const, id: "align-center", label: t("Align center") },
          { kind: "item" as const, id: "align-right", label: t("Align right") },
          { kind: "item" as const, id: "align-justify", label: t("Justify") },
        ]
      : []),
    { kind: "sep" },
    {
      kind: "item",
      id: "ul",
      label: t("Bullet list"),
      icon: <ListBullet className="icon-sm" strokeWidth={1.5} />,
    },
    {
      kind: "item",
      id: "ol",
      label: t("Numbered list"),
      icon: <ListNumbered className="icon-sm" strokeWidth={1.5} />,
    },
    {
      kind: "item",
      id: "table",
      label: t("Table"),
      icon: <Table className="icon-sm" strokeWidth={1.5} />,
    },
    {
      kind: "item",
      id: "hr",
      label: t("Divider"),
      icon: <Minus className="icon-sm" strokeWidth={1.5} />,
    },
  ];

  const saveControls = editable ? (
    <>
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
    </>
  ) : null;

  return (
    <div className="relative flex h-full min-h-0 flex-col">
      {editable && !onSaveStateChange && (dirty || saving) ? (
        <div
          {...surfaceAttributes(
            { frame: "pane", edge: "bottom" },
            "flex min-h-(--ui-control-height-compact) shrink-0 items-center justify-end gap-1 px-2.5 py-1",
          )}
        >
          {saveControls}
        </div>
      ) : null}
      {notice}
      {saveError ? (
        <InlineError inset="row" className="shrink-0" details={saveError}>
          {t("Save failed")}
        </InlineError>
      ) : null}
      <div
        ref={scrollRef}
        data-preview-scroll=""
        // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- scrollable document preview region requires keyboard focus for scrolling
        tabIndex={0}
        role="region"
        aria-label={t("Document preview")}
        className="relative min-h-0 flex-1 overflow-auto overscroll-contain"
      >
        {headerBody ? <StaticSanitizedSection body={headerBody} edge="bottom" /> : null}
        {/* oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- contentEditable rich document canvas handles keyboard formatting shortcuts */}
        <div
          ref={pageRef}
          role={editable ? "textbox" : undefined}
          aria-multiline={editable || undefined}
          aria-label={editable ? t("Document preview") : undefined}
          contentEditable={editable}
          suppressContentEditableWarning
          onInput={() => {
            if (editable) {
              markDirty();
              requestAnimationFrame(refreshSelectionAndCursor);
            }
          }}
          onKeyDown={handleKeyDown}
          onKeyUp={() => refreshSelectionAndCursor()}
          onMouseUp={() => refreshSelectionAndCursor()}
          onFocus={() => refreshSelectionAndCursor()}
          onBlur={(event) => {
            const next = event.relatedTarget;
            if (
              next instanceof Node &&
              (scrollRef.current?.contains(next) ||
                (next instanceof Element && next.closest("[data-document-selection-toolbar]")))
            ) {
              return;
            }
            if (!blockMenuOpen) setCursorHandle(null);
          }}
          onPaste={(event) => {
            if (!editable) return;
            const plain = event.clipboardData.getData("text/plain");
            if (!plain) return;
            event.preventDefault();
            document.execCommand("insertText", false, plain);
            markDirty();
          }}
          className={`${DOCUMENT_CLASS} [zoom:var(--doc-zoom,1)]`}
          // `zoom` scales text, spacing and the page width together.
          style={{ "--doc-zoom": zoom } as CSSProperties}
        />
        {footerBody ? <StaticSanitizedSection body={footerBody} edge="top" /> : null}

        {editable && cursorHandle ? (
          <div
            className="markdown-wysiwyg-cursor-handle"
            data-open={blockMenuOpen ? "true" : undefined}
            style={
              {
                "--md-cursor-top": `${cursorHandle.top}px`,
                "--md-cursor-left": `${cursorHandle.left}px`,
              } as CSSProperties
            }
          >
            <Button
              ref={handleButtonRef}
              size="xs"
              variant="ghost"
              iconOnly
              label={t("Block formatting")}
              tooltip={t("Block formatting")}
              pressed={blockMenuOpen}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => setBlockMenuOpen((open) => !open)}
            >
              <Plus className="icon-xs" />
            </Button>
            {blockMenuOpen ? (
              <DropdownMenu
                anchor={handleButtonRef}
                label={t("Block formatting")}
                items={blockMenuItems}
                onClose={() => setBlockMenuOpen(false)}
                onPick={applyBlock}
              />
            ) : null}
          </div>
        ) : null}
      </div>

      {editable && active && selectionPopup ? (
        <Popover
          anchor={selectionPopup.rect}
          side="top"
          align="center"
          variant="compact"
          onDismiss={(reason) => {
            if (reason === "escape") window.getSelection()?.removeAllRanges();
            setSelectionPopup(null);
          }}
          data-document-selection-toolbar=""
          data-surface-theme={surfaceTheme}
        >
          <FloatingButtonGroup
            label={t("Formatting")}
            items={selectionToolbarItems}
            orientation="horizontal"
            size="sm"
            preserveSelection
          />
        </Popover>
      ) : null}
      <ZoomBadge zoom={zoom} onReset={reset} />
    </div>
  );
}
