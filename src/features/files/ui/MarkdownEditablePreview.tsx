import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { t, useLocale } from "../../../shared/i18n/technical";
import { copyMessage } from "../../../platform/tauri/clipboard";
import { openExternal } from "../../../platform/tauri/openExternal";
import { joinPath, parentPath, resolveWorkspacePath } from "../../../shared/lib/paths";
import { Button } from "../../../shared/ui/Button";
import { Disclosure } from "../../../shared/ui/Disclosure";
import { DropdownMenu, type DropdownMenuItem } from "../../../shared/ui/DropdownMenu";
import {
  FloatingButtonGroup,
  type FloatingButtonGroupItem,
} from "../../../shared/ui/FloatingButtonGroup";
import { OutputBlock } from "../../../shared/ui/OutputBlock";
import { Popover } from "../../../shared/ui/Popover";
import {
  BlockQuote,
  Bold,
  Check,
  CheckList,
  CodeBlock,
  Copy,
  Heading,
  Italic,
  ListBullet,
  ListNumbered,
  MessageSquarePlus,
  Minus,
  Plus,
  Strikethrough,
  Table,
  WrapText,
} from "../../../shared/ui/icons";
import type { OpenFileFn } from "../../search";
import { requestAddToChat } from "../../sessions/public/quoteDraft";
import {
  computeMinimalTextChange,
  editableDomToMarkdown,
  markdownToEditableHtml,
  splitMarkdownDocument,
} from "../../../shared/lib/markdownWysiwyg";
import {
  applyBlockKind,
  cycleHeading,
  getTopLevelBlock,
  handleTableTab,
  placeCaretIn,
  readSelectionFormatState,
  toggleBlockquote,
  toggleInlineCode,
  tryLiveMarkdownShortcut,
  type BlockKind,
  type SelectionFormatState,
} from "../../../shared/lib/markdownWysiwygDom";

type Props = {
  text: string;
  metadataLabel: string;
  cwd?: string;
  onOpenFile?: OpenFileFn;
  documentPath?: string;
  /** Workspace-relative path used when quoting selected text to chat. */
  displayFilePath?: string;
  /** False while the Markdown preview pane is inactive/covered. */
  active?: boolean;
  /** Optional per-file light/dark surface override so floating toolbars match the page. */
  surfaceTheme?: "light" | "dark";
  /** Dispatches a canonical range edit to the owning CodeMirror source editor. */
  onReplaceRange: (from: number, to: number, insert: string) => void;
};

type SelectionPopupState = {
  rect: DOMRect;
  text: string;
  format: SelectionFormatState;
};

type CursorHandleState = {
  top: number;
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

/**
 * Continuous Word-like WYSIWYG Markdown editor for Preview mode.
 * Users edit directly anywhere in the rendered document without opening per-block
 * raw Markdown boxes; a selection-following floating formatting bar and a subtle
 * cursor-following block menu track the caret while keeping the canonical
 * CodeMirror buffer (undo, autosave, draft recovery, Source mode) in sync.
 */
export function MarkdownEditablePreview({
  text,
  metadataLabel,
  cwd,
  onOpenFile,
  documentPath,
  displayFilePath,
  active = true,
  surfaceTheme,
  onReplaceRange,
}: Props) {
  useLocale();
  const parsed = useMemo(() => splitMarkdownDocument(text), [text]);
  const scrollRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<HTMLDivElement>(null);
  const handleButtonRef = useRef<HTMLButtonElement>(null);

  const lastSyncedBodyRef = useRef<string | null>(null);
  const metaRef = useRef(parsed);
  metaRef.current = parsed;
  const onReplaceRangeRef = useRef(onReplaceRange);
  onReplaceRangeRef.current = onReplaceRange;
  const composingRef = useRef(false);

  const [selectionPopup, setSelectionPopup] = useState<SelectionPopupState | null>(null);
  const [copiedSelection, setCopiedSelection] = useState(false);
  const [cursorHandle, setCursorHandle] = useState<CursorHandleState | null>(null);
  const [blockMenuOpen, setBlockMenuOpen] = useState(false);
  const [isEmpty, setIsEmpty] = useState(() => parsed.body.trim().length === 0);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- syncs external canonical Markdown into the contentEditable DOM without clobbering local edits
  useLayoutEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;
    if (lastSyncedBodyRef.current === parsed.body) return;
    lastSyncedBodyRef.current = parsed.body;
    editor.innerHTML = markdownToEditableHtml(parsed.body);
    setIsEmpty(parsed.body.trim().length === 0);
  }, [parsed.body]);

  const emitDomChanges = useCallback(() => {
    const editor = editorRef.current;
    if (!editor || composingRef.current) return;
    const { bodyOffset, lineEnding, trailingNewline } = metaRef.current;
    const previous = lastSyncedBodyRef.current ?? metaRef.current.body;
    const nextBody = editableDomToMarkdown(editor, { lineEnding, trailingNewline });
    setIsEmpty(nextBody.trim().length === 0);
    const diff = computeMinimalTextChange(previous, nextBody);
    if (!diff) return;
    lastSyncedBodyRef.current = nextBody;
    onReplaceRangeRef.current(bodyOffset + diff.from, bodyOffset + diff.to, diff.insert);
  }, []);

  const refreshSelectionAndCursor = useCallback(() => {
    const editor = editorRef.current;
    const frame = frameRef.current;
    const scroller = scrollRef.current;
    if (!editor || !frame || !active) {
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
    if (!editor.contains(range.commonAncestorContainer)) {
      setSelectionPopup(null);
      return;
    }

    const activeBlock = getTopLevelBlock(editor, selection.anchorNode);
    if (activeBlock) {
      const frameRect = frame.getBoundingClientRect();
      const blockRect = activeBlock.getBoundingClientRect();
      const top = Math.max(0, Math.round(blockRect.top - frameRect.top));
      setCursorHandle((current) =>
        current && current.block === activeBlock && Math.abs(current.top - top) < 2
          ? current
          : { top, block: activeBlock },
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

    if (scroller) {
      const bounds = scroller.getBoundingClientRect();
      if (rect.bottom < bounds.top || rect.top > bounds.bottom) {
        setSelectionPopup(null);
        return;
      }
    }

    setSelectionPopup({
      rect,
      text: selectedText,
      format: readSelectionFormatState(editor),
    });
  }, [active]);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- subscribes to document selectionchange so the floating toolbar and cursor handle follow the caret
  useEffect(() => {
    if (!active) {
      setSelectionPopup(null);
      setCursorHandle(null);
      setBlockMenuOpen(false);
      return;
    }
    const onSelectionChange = () => refreshSelectionAndCursor();
    document.addEventListener("selectionchange", onSelectionChange);
    return () => document.removeEventListener("selectionchange", onSelectionChange);
  }, [active, refreshSelectionAndCursor]);

  const showSelectionChrome = selectionPopup !== null || cursorHandle !== null;
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- listens to viewport scroll and resize events to keep the selection toolbar anchored
  useEffect(() => {
    if (!showSelectionChrome) return;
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
  }, [showSelectionChrome, refreshSelectionAndCursor]);

  const runFormatCommand = useCallback(
    (action: () => void) => {
      const editor = editorRef.current;
      if (!editor) return;
      editor.focus();
      action();
      emitDomChanges();
      requestAnimationFrame(refreshSelectionAndCursor);
    },
    [emitDomChanges, refreshSelectionAndCursor],
  );

  const execInlineCommand = useCallback(
    (command: string) => {
      runFormatCommand(() => {
        document.execCommand(command, false);
      });
    },
    [runFormatCommand],
  );

  const applyBlock = useCallback(
    (kind: BlockKind) => {
      const editor = editorRef.current;
      if (!editor) return;
      editor.focus();
      if (applyBlockKind(editor, kind, cursorHandle?.block ?? null)) {
        emitDomChanges();
        requestAnimationFrame(refreshSelectionAndCursor);
      }
      setBlockMenuOpen(false);
    },
    [cursorHandle, emitDomChanges, refreshSelectionAndCursor],
  );

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const editor = editorRef.current;
    if (!editor || composingRef.current) return;
    const mod = event.ctrlKey || event.metaKey;

    if (mod && !event.altKey) {
      const key = event.key.toLowerCase();
      if (key === "b") {
        event.preventDefault();
        execInlineCommand("bold");
        return;
      }
      if (key === "i") {
        event.preventDefault();
        execInlineCommand("italic");
        return;
      }
      if (key === "e") {
        event.preventDefault();
        runFormatCommand(() => {
          toggleInlineCode(editor);
        });
        return;
      }
      if (event.shiftKey && key === "x") {
        event.preventDefault();
        execInlineCommand("strikeThrough");
        return;
      }
    }

    // Open cursor block menu when typing `/` on an empty paragraph.
    if (event.key === "/" && !mod && !event.altKey) {
      const selection = window.getSelection();
      const block = selection ? getTopLevelBlock(editor, selection.anchorNode) : null;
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

    // Live Markdown shortcuts on Space (`# `, `## `, `- `, `1. `, `> `, `[] `, `---`, ```` ``` ````).
    if (event.key === " " && !mod && !event.altKey && !event.shiftKey) {
      if (tryLiveMarkdownShortcut(editor)) {
        event.preventDefault();
        emitDomChanges();
        requestAnimationFrame(refreshSelectionAndCursor);
        return;
      }
    }

    // Tab handling inside code blocks, tables and lists.
    if (event.key === "Tab") {
      const selection = window.getSelection();
      const anchor = selection?.anchorNode ?? null;
      const inPre =
        anchor &&
        (anchor instanceof Element ? anchor : anchor.parentElement)?.closest("pre") !== null;
      if (inPre) {
        event.preventDefault();
        document.execCommand("insertText", false, "  ");
        emitDomChanges();
        return;
      }
      if (handleTableTab(editor, event.shiftKey)) {
        event.preventDefault();
        emitDomChanges();
        requestAnimationFrame(refreshSelectionAndCursor);
        return;
      }
      const inList =
        anchor &&
        (anchor instanceof Element ? anchor : anchor.parentElement)?.closest("li") !== null;
      if (inList) {
        event.preventDefault();
        document.execCommand(event.shiftKey ? "outdent" : "indent", false);
        emitDomChanges();
        return;
      }
    }

    // Enter inside a fenced code block inserts a newline; Shift+Enter exits below it.
    if (event.key === "Enter") {
      const selection = window.getSelection();
      const anchor = selection?.anchorNode ?? null;
      const preEl = (anchor instanceof Element ? anchor : anchor?.parentElement)?.closest("pre");
      if (preEl && editor.contains(preEl)) {
        event.preventDefault();
        if (event.shiftKey) {
          const p = document.createElement("p");
          p.appendChild(document.createElement("br"));
          preEl.after(p);
          placeCaretIn(p, "start");
        } else {
          document.execCommand("insertText", false, "\n");
        }
        emitDomChanges();
        requestAnimationFrame(refreshSelectionAndCursor);
      }
    }
  };

  const handleClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    const target = event.target;
    if (!(target instanceof Element)) return;

    // Toggle task list checkboxes inline and persist `[x]` / `[ ]` immediately.
    if (target instanceof HTMLInputElement && target.type === "checkbox") {
      const li = target.closest("li");
      if (li) {
        li.setAttribute("data-checked", target.checked ? "true" : "false");
        emitDomChanges();
      }
      return;
    }

    // Ctrl/Cmd+Click opens links; plain click places the cursor so link text stays editable like Word.
    const link = target.closest("a");
    if (link && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      const href = link.getAttribute("data-md-href") ?? link.getAttribute("href") ?? "";
      if (!href || href === "#") return;
      if (/^https?:\/\//i.test(href) || /^mailto:/i.test(href)) {
        void openExternal(href).catch(() => {});
        return;
      }
      if (onOpenFile) {
        const resolved =
          resolveWorkspacePath(href, cwd) ??
          (documentPath ? joinPath(parentPath(documentPath), href) : undefined);
        if (resolved) onOpenFile(resolved);
      }
    }
  };

  const handlePaste = (event: React.ClipboardEvent<HTMLDivElement>) => {
    const plain = event.clipboardData.getData("text/plain");
    if (!plain) return;
    event.preventDefault();
    document.execCommand("insertText", false, plain);
    emitDomChanges();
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
      onSelect: () => execInlineCommand("bold"),
    },
    {
      id: "italic",
      label: t("Italic"),
      icon: <Italic className="icon-xs" />,
      iconOnly: true,
      pressed: format.italic,
      shortcut: "Mod+I",
      onSelect: () => execInlineCommand("italic"),
    },
    {
      id: "strike",
      label: t("Strikethrough"),
      icon: <Strikethrough className="icon-xs" />,
      iconOnly: true,
      pressed: format.strike,
      shortcut: "Mod+Shift+X",
      onSelect: () => execInlineCommand("strikeThrough"),
    },
    {
      id: "code",
      label: t("Inline code"),
      icon: <CodeBlock className="icon-xs" />,
      iconOnly: true,
      pressed: format.code,
      shortcut: "Mod+E",
      onSelect: () =>
        runFormatCommand(() => {
          if (editorRef.current) toggleInlineCode(editorRef.current);
        }),
    },
    { type: "separator", id: "blocks" },
    {
      id: "heading",
      label: t("Heading"),
      icon: <Heading className="icon-xs" />,
      iconOnly: true,
      pressed: format.heading !== null,
      onSelect: () =>
        runFormatCommand(() => {
          if (editorRef.current) cycleHeading(editorRef.current);
        }),
    },
    {
      id: "ul",
      label: t("Bullet list"),
      icon: <ListBullet className="icon-xs" />,
      iconOnly: true,
      pressed: format.ul,
      onSelect: () => execInlineCommand("insertUnorderedList"),
    },
    {
      id: "ol",
      label: t("Numbered list"),
      icon: <ListNumbered className="icon-xs" />,
      iconOnly: true,
      pressed: format.ol,
      onSelect: () => execInlineCommand("insertOrderedList"),
    },
    {
      id: "quote",
      label: t("Blockquote"),
      icon: <BlockQuote className="icon-xs" />,
      iconOnly: true,
      pressed: format.blockquote,
      onSelect: () =>
        runFormatCommand(() => {
          if (editorRef.current) toggleBlockquote(editorRef.current);
        }),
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
      id: "task",
      label: t("Task list"),
      icon: <CheckList className="icon-sm" strokeWidth={1.5} />,
    },
    {
      kind: "item",
      id: "blockquote",
      label: t("Blockquote"),
      icon: <BlockQuote className="icon-sm" strokeWidth={1.5} />,
    },
    {
      kind: "item",
      id: "code",
      label: t("Code block"),
      icon: <CodeBlock className="icon-sm" strokeWidth={1.5} />,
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

  return (
    <div
      ref={scrollRef}
      data-preview-scroll=""
      role="region"
      aria-label={t("Markdown preview")}
      className="markdown-preview h-full overflow-auto overscroll-contain px-6 py-6"
    >
      <div className="mx-auto max-w-4xl">
        {parsed.frontmatter !== null ? (
          <Disclosure size="sm" variant="card" summary={metadataLabel} className="mb-6">
            <OutputBlock>{parsed.frontmatter}</OutputBlock>
          </Disclosure>
        ) : null}

        <div ref={frameRef} className="markdown-wysiwyg-frame">
          {cursorHandle ? (
            <div
              className="markdown-wysiwyg-cursor-handle"
              data-open={blockMenuOpen ? "true" : undefined}
              style={{ "--md-cursor-top": `${cursorHandle.top}px` } as CSSProperties}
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
                  onPick={(id) => applyBlock(id as BlockKind)}
                />
              ) : null}
            </div>
          ) : null}

          <div
            ref={editorRef}
            contentEditable
            suppressContentEditableWarning
            spellCheck
            role="textbox"
            aria-multiline="true"
            aria-label={t("Markdown document editor")}
            data-markdown-wysiwyg=""
            data-empty={isEmpty ? "true" : undefined}
            data-placeholder={t("Start writing…")}
            className="markdown-wysiwyg"
            onInput={() => {
              emitDomChanges();
              requestAnimationFrame(refreshSelectionAndCursor);
            }}
            onCompositionStart={() => {
              composingRef.current = true;
            }}
            onCompositionEnd={() => {
              composingRef.current = false;
              emitDomChanges();
            }}
            onKeyDown={handleKeyDown}
            onKeyUp={() => refreshSelectionAndCursor()}
            onMouseUp={() => refreshSelectionAndCursor()}
            onFocus={() => refreshSelectionAndCursor()}
            onBlur={(event) => {
              const next = event.relatedTarget;
              if (
                next instanceof Node &&
                (frameRef.current?.contains(next) ||
                  (next instanceof Element && next.closest("[data-md-selection-toolbar]")))
              ) {
                return;
              }
              if (!blockMenuOpen) setCursorHandle(null);
            }}
            onClick={handleClick}
            onPaste={handlePaste}
          />
        </div>
      </div>

      {active && selectionPopup ? (
        <Popover
          anchor={selectionPopup.rect}
          side="top"
          align="center"
          variant="compact"
          onDismiss={(reason) => {
            if (reason === "escape") window.getSelection()?.removeAllRanges();
            setSelectionPopup(null);
          }}
          data-md-selection-toolbar=""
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
    </div>
  );
}
