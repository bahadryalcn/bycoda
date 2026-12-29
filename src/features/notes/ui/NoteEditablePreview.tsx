import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ClipboardEvent as ReactClipboardEvent,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type MutableRefObject,
} from "react";
import { copyMessage } from "../../../platform/tauri/clipboard";
import { openExternal } from "../../../platform/tauri/openExternal";
import { useT } from "../../../shared/i18n";
import { editableDomToMarkdown, markdownToEditableHtml } from "../../../shared/lib/markdownWysiwyg";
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
import type { NativeInputObserver } from "../../../shared/lib/native-input-observer";
import { Button } from "../../../shared/ui/Button";
import { DropdownMenu, type DropdownMenuItem } from "../../../shared/ui/DropdownMenu";
import {
  FloatingButtonGroup,
  type FloatingButtonGroupItem,
} from "../../../shared/ui/FloatingButtonGroup";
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
} from "../../../shared/ui/icons";
import {
  parseLocalSessionLink,
  useLocalSessionReferenceNavigation,
} from "../../sessions/public/localSessionReferences";
import type { MarkdownCommand } from "../markdownCommands";
import { noteSelectionAnchor } from "../model/noteSelectionAnchor";
import { isNoteImagePath } from "../noteImages";
import { noteImageForDisplay, peekNoteImagePath } from "../notes";

type SelectionPopupState = {
  rect: DOMRect;
  side: "top" | "bottom";
  text: string;
  format: SelectionFormatState;
};

/** What the toolbar and image insertion need from the mounted document editor. */
export type NoteDocumentHandle = {
  focus: () => void;
  /** Runs a toolbar command at the caret. `link` has no document form and does nothing. */
  run: (command: MarkdownCommand) => void;
  /** Markdown offset after the block with the caret; null when there is no caret or no exact match. */
  insertionOffset: () => number | null;
};
export type NoteDocumentRef = { current: NoteDocumentHandle | null };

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
 * Continuous Word-like WYSIWYG Markdown editor for Notes Document mode.
 * Replaces per-block edit boxes with direct inline editing, a selection-following
 * floating formatting bar, and a cursor-following block menu while preserving
 * canonical Markdown drafts, session links, image paste, and observer gates.
 */
export function NoteEditablePreview({
  value,
  documentRef,
  autoFocus = false,
  onChange,
  onSave,
  onAddToChat,
  onPasteImages,
  onEditingChange,
  onFocus,
  inputObserver,
  stateObserver,
  canMutate,
  readOnly = false,
  writeOnBlank = false,
  onRejectedInput,
}: {
  value: string;
  cwd?: string;
  documentRef?: MutableRefObject<NoteDocumentHandle | null>;
  autoFocus?: boolean;
  onChange: (value: string) => void;
  onSave: () => void;
  /** Adds "Add to chat" to the selection toolbar. */
  onAddToChat?: (text: string) => void;
  onPasteImages?: (files: File[]) => void;
  onEditingChange: (editing: boolean) => void;
  onFocus: () => void;
  inputObserver?: NativeInputObserver;
  stateObserver?: NativeInputObserver;
  canMutate?: () => boolean;
  readOnly?: boolean;
  /** Keep a full-height writing area ready in the session dock's blank document. */
  writeOnBlank?: boolean;
  onRejectedInput?: (text: string) => void;
}) {
  const t = useT();
  const sessionNav = useLocalSessionReferenceNavigation();
  const previewRoot = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<HTMLDivElement>(null);
  const handleButtonRef = useRef<HTMLButtonElement>(null);

  const lastSyncedRef = useRef<string | null>(null);
  const lastPropValueRef = useRef<string | null>(null);
  const syncedDomMarkdownRef = useRef<string | null>(null);
  const needsImageResolveRef = useRef(false);
  const syncGenerationRef = useRef(0);
  const composingRef = useRef(false);
  const closedRef = useRef(false);
  const pointerSelecting = useRef(false);
  const readOnlyRef = useRef(readOnly);
  readOnlyRef.current = readOnly;
  const valueRef = useRef(value);
  valueRef.current = value;
  const callbacksRef = useRef({
    onChange,
    onSave,
    onPasteImages,
    onEditingChange,
    onFocus,
    canMutate,
    onRejectedInput,
  });
  callbacksRef.current = {
    onChange,
    onSave,
    onPasteImages,
    onEditingChange,
    onFocus,
    canMutate,
    onRejectedInput,
  };

  const [editing, setEditing] = useState(false);
  const [selectionPopup, setSelectionPopup] = useState<SelectionPopupState | null>(null);
  const [copiedText, setCopiedText] = useState<string | null>(null);
  const [cursorHandle, setCursorHandle] = useState<CursorHandleState | null>(null);
  const [blockMenuOpen, setBlockMenuOpen] = useState(false);
  const [isEmpty, setIsEmpty] = useState(() => value.trim().length === 0);

  const writingCanvas = writeOnBlank && isEmpty;

  const resolveEditorImages = useCallback((editor: HTMLDivElement) => {
    const generation = ++syncGenerationRef.current;
    for (const img of editor.querySelectorAll<HTMLImageElement>("img[data-md-src]")) {
      const asset = img.getAttribute("data-md-src") ?? "";
      if (!isNoteImagePath(asset)) continue;
      const cached = peekNoteImagePath(asset);
      if (cached) {
        if (img.src !== cached) img.src = cached;
        continue;
      }
      img.removeAttribute("src");
      void noteImageForDisplay(asset)
        .then((resolved) => {
          if (
            !resolved ||
            syncGenerationRef.current !== generation ||
            !img.isConnected ||
            editorRef.current !== editor ||
            !editor.contains(img) ||
            img.getAttribute("data-md-src") !== asset
          )
            return;
          img.src = resolved;
        })
        .catch(() => {
          // Leave data-md-src untouched; a failed image read never mutates Markdown.
        });
    }
  }, []);

  const syncEditorDom = useCallback(
    (editor: HTMLDivElement, markdown: string) => {
      editor.innerHTML = markdownToEditableHtml(markdown);
      setIsEmpty(markdown.trim().length === 0);
      syncedDomMarkdownRef.current = editableDomToMarkdown(editor, {
        lineEnding: markdown.includes("\r\n") ? "\r\n" : "\n",
        trailingNewline: markdown.endsWith("\n"),
      });
      resolveEditorImages(editor);
    },
    [resolveEditorImages],
  );

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- syncs external Markdown note value into the contentEditable DOM without clobbering local edits
  useLayoutEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;
    const propChanged = lastPropValueRef.current !== value;
    lastPropValueRef.current = value;
    if (lastSyncedRef.current === value) {
      if (needsImageResolveRef.current) {
        needsImageResolveRef.current = false;
        resolveEditorImages(editor);
      }
      return;
    }
    if (!propChanged && lastSyncedRef.current !== null) {
      needsImageResolveRef.current = false;
      resolveEditorImages(editor);
      return;
    }
    needsImageResolveRef.current = false;
    lastSyncedRef.current = value;
    syncEditorDom(editor, value);
  }, [value, syncEditorDom, resolveEditorImages]);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- registers the Notes preview state observer for draft admission and checkpoint coordination
  useLayoutEffect(() => {
    const registration = stateObserver?.attach(
      () => ({
        snapshot: {
          inputKind: "wysiwyg-document",
          value: valueRef.current,
          readOnly: readOnlyRef.current,
        },
      }),
      { canClose: () => !composingRef.current, close: () => {} },
    );
    return () => registration?.unregister();
  }, [stateObserver]);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- registers the Notes input observer so save checkpoints can gate edits cleanly
  useLayoutEffect(() => {
    const registration = inputObserver?.attach(
      () => ({
        snapshot: {
          inputKind: "wysiwyg-document",
          value: valueRef.current,
          composing: composingRef.current,
          readOnly: readOnlyRef.current || closedRef.current,
        },
      }),
      {
        canClose: () => !composingRef.current,
        close: (closed) => {
          closedRef.current = closed;
        },
      },
    );
    return () => {
      closedRef.current = false;
      registration?.unregister();
    };
  }, [inputObserver]);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- resets the owner's editing state on unmount
  useEffect(
    () => () => {
      syncGenerationRef.current += 1;
      needsImageResolveRef.current = true;
      const editor = editorRef.current;
      const currentDom = editor
        ? editableDomToMarkdown(editor, {
            lineEnding: valueRef.current.includes("\r\n") ? "\r\n" : "\n",
            trailingNewline: valueRef.current.endsWith("\n"),
          })
        : null;
      if (
        !composingRef.current &&
        lastSyncedRef.current === valueRef.current &&
        (currentDom === null || currentDom === syncedDomMarkdownRef.current)
      ) {
        lastSyncedRef.current = null;
      }
      callbacksRef.current.onEditingChange(false);
    },
    [],
  );

  const initialFocus = useRef(autoFocus && !readOnly);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- puts the caret in a new blank note once, when its editor mounts
  useEffect(() => {
    if (initialFocus.current) editorRef.current?.focus();
  }, []);

  const emitDomChanges = useCallback(() => {
    const editor = editorRef.current;
    if (!editor || composingRef.current) return;
    const trailingNewline = valueRef.current.endsWith("\n");
    const lineEnding: "\r\n" | "\n" = valueRef.current.includes("\r\n") ? "\r\n" : "\n";
    const next = editableDomToMarkdown(editor, { lineEnding, trailingNewline });
    if (
      readOnly ||
      closedRef.current ||
      (callbacksRef.current.canMutate && !callbacksRef.current.canMutate())
    ) {
      // Revert DOM when an admission gate or readOnly state rejects the edit.
      lastSyncedRef.current = valueRef.current;
      syncEditorDom(editor, valueRef.current);
      if (next !== valueRef.current) callbacksRef.current.onRejectedInput?.(next);
      return;
    }
    setIsEmpty(next.trim().length === 0);
    if (next === lastSyncedRef.current) return;
    lastSyncedRef.current = next;
    syncedDomMarkdownRef.current = next;
    callbacksRef.current.onChange(next);
  }, [readOnly, syncEditorDom]);

  const refreshSelectionAndCursor = useCallback(() => {
    const editor = editorRef.current;
    const frame = frameRef.current;
    if (!editor || !frame || readOnly) {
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
    // While the pointer is still dragging, the toolbar would open under it and follow every move.
    if (pointerSelecting.current || selection.isCollapsed || selectedText.trim().length === 0) {
      setSelectionPopup(null);
      return;
    }

    const rect = range.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) {
      setSelectionPopup(null);
      return;
    }

    const pane = editor.closest(".note-pane-scroll")?.getBoundingClientRect();
    const anchor = noteSelectionAnchor(
      rect,
      pane ?? new DOMRect(0, 0, window.innerWidth, window.innerHeight),
    );
    if (!anchor) {
      setSelectionPopup(null);
      return;
    }
    setSelectionPopup({
      ...anchor,
      text: selectedText,
      format: readSelectionFormatState(editor),
    });
  }, [readOnly]);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- listens to selectionchange so the Notes floating toolbar and cursor handle follow the caret
  useEffect(() => {
    if (readOnly) {
      setSelectionPopup(null);
      setCursorHandle(null);
      setBlockMenuOpen(false);
      return;
    }
    const onSelectionChange = () => refreshSelectionAndCursor();
    const onPointerEnd = () => {
      if (!pointerSelecting.current) return;
      pointerSelecting.current = false;
      refreshSelectionAndCursor();
    };
    document.addEventListener("selectionchange", onSelectionChange);
    document.addEventListener("pointerup", onPointerEnd);
    document.addEventListener("pointercancel", onPointerEnd);
    return () => {
      document.removeEventListener("selectionchange", onSelectionChange);
      document.removeEventListener("pointerup", onPointerEnd);
      document.removeEventListener("pointercancel", onPointerEnd);
    };
  }, [readOnly, refreshSelectionAndCursor]);

  const showSelectionChrome = selectionPopup !== null || cursorHandle !== null;
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- repositions the Notes floating toolbar on scroll or window resize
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
    window.addEventListener("scroll", schedule, { capture: true, passive: true });
    window.addEventListener("resize", schedule);
    return () => {
      cancelAnimationFrame(frameId);
      window.removeEventListener("scroll", schedule, { capture: true });
      window.removeEventListener("resize", schedule);
    };
  }, [showSelectionChrome, refreshSelectionAndCursor]);

  const runFormatCommand = useCallback(
    (action: () => void) => {
      const editor = editorRef.current;
      if (!editor || readOnly) return;
      editor.focus();
      action();
      emitDomChanges();
      requestAnimationFrame(refreshSelectionAndCursor);
    },
    [readOnly, emitDomChanges, refreshSelectionAndCursor],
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
      if (!editor || readOnly) return;
      editor.focus();
      if (applyBlockKind(editor, kind, cursorHandle?.block ?? null)) {
        emitDomChanges();
        requestAnimationFrame(refreshSelectionAndCursor);
      }
      setBlockMenuOpen(false);
    },
    [readOnly, cursorHandle, emitDomChanges, refreshSelectionAndCursor],
  );

  const runCommand = (command: MarkdownCommand) => {
    if (command === "bold" || command === "italic") execInlineCommand(command);
    else if (command === "strike") execInlineCommand("strikeThrough");
    else if (command === "bullet") execInlineCommand("insertUnorderedList");
    else if (command === "numbered") execInlineCommand("insertOrderedList");
    else if (command === "heading" || command === "quote")
      runFormatCommand(() => {
        if (!editorRef.current) return;
        if (command === "heading") cycleHeading(editorRef.current);
        else toggleBlockquote(editorRef.current);
      });
    else if (command === "checklist") applyBlock("task");
    else if (command === "rule") applyBlock("hr");
    else if (command === "code" || command === "table") applyBlock(command);
  };

  const insertionOffset = () => {
    const editor = editorRef.current;
    const anchor = window.getSelection()?.anchorNode ?? null;
    const block = editor?.contains(anchor) ? getTopLevelBlock(editor, anchor) : null;
    if (!editor || !block) return null;
    const before = document.createElement("div");
    for (const node of editor.childNodes) {
      before.append(node.cloneNode(true));
      if (node === block) break;
    }
    const markdown = editableDomToMarkdown(before, {
      lineEnding: valueRef.current.includes("\r\n") ? "\r\n" : "\n",
      trailingNewline: false,
    });
    // Source the editor would write differently has no exact offset; the caller appends instead.
    return valueRef.current.startsWith(markdown) ? markdown.length : null;
  };

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- publishes the document commands to the Notes toolbar and image insertion
  useLayoutEffect(() => {
    if (!documentRef) return;
    documentRef.current = {
      focus: () => editorRef.current?.focus(),
      run: runCommand,
      insertionOffset,
    };
    return () => {
      documentRef.current = null;
    };
  });

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const editor = editorRef.current;
    if (!editor || composingRef.current) return;
    const mod = event.ctrlKey || event.metaKey;

    if (mod && !event.altKey) {
      const key = event.key.toLowerCase();
      if (key === "s") {
        event.preventDefault();
        callbacksRef.current.onSave();
        return;
      }
      if (readOnly) return;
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

    if (readOnly) return;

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

    if (event.key === " " && !mod && !event.altKey && !event.shiftKey) {
      if (tryLiveMarkdownShortcut(editor)) {
        event.preventDefault();
        emitDomChanges();
        requestAnimationFrame(refreshSelectionAndCursor);
        return;
      }
    }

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

  const handleMouseDown = (event: ReactMouseEvent<HTMLDivElement>) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const link = target.closest("a");
    if (!link) return;
    const href = link.getAttribute("data-md-href") ?? link.getAttribute("href") ?? "";
    if (parseLocalSessionLink(href) && sessionNav) {
      // Keep clicking a session reference link from focusing or starting document edits.
      event.preventDefault();
    }
  };

  const handleClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    const target = event.target;
    if (!(target instanceof Element)) return;

    if (!readOnly && target instanceof HTMLInputElement && target.type === "checkbox") {
      const li = target.closest("li");
      if (li) {
        li.setAttribute("data-checked", target.checked ? "true" : "false");
        emitDomChanges();
      }
      return;
    }

    const link = target.closest("a");
    if (!link) return;
    const href = link.getAttribute("data-md-href") ?? link.getAttribute("href") ?? "";
    if (!href || href === "#") return;

    const sessionRef = parseLocalSessionLink(href);
    if (sessionRef && sessionNav) {
      event.preventDefault();
      void sessionNav.open(sessionRef, { beside: event.ctrlKey || event.metaKey }).catch(() => {});
      return;
    }

    if (
      (event.ctrlKey || event.metaKey) &&
      (/^https?:\/\//i.test(href) || /^mailto:/i.test(href))
    ) {
      event.preventDefault();
      void openExternal(href).catch(() => {});
    }
  };

  const handlePaste = (event: ReactClipboardEvent<HTMLDivElement>) => {
    if (readOnly) return;
    const imageFiles = [...event.clipboardData.files].filter((file) =>
      file.type.startsWith("image/"),
    );
    if (imageFiles.length > 0 && callbacksRef.current.onPasteImages) {
      event.preventDefault();
      callbacksRef.current.onPasteImages(imageFiles);
      return;
    }
    const plain = event.clipboardData.getData("text/plain");
    if (!plain) return;
    event.preventDefault();
    document.execCommand("insertText", false, plain);
    emitDomChanges();
  };

  const format = selectionPopup?.format ?? EMPTY_FORMAT;
  const copiedSelection = selectionPopup !== null && copiedText === selectionPopup.text;

  const selectionToolbarItems: FloatingButtonGroupItem[] = [
    {
      id: "bold",
      label: t("Bold"),
      icon: <Bold className="icon-sm" />,
      iconOnly: true,
      pressed: format.bold,
      shortcut: "Mod+B",
      onSelect: () => runCommand("bold"),
    },
    {
      id: "italic",
      label: t("Italic"),
      icon: <Italic className="icon-sm" />,
      iconOnly: true,
      pressed: format.italic,
      shortcut: "Mod+I",
      onSelect: () => runCommand("italic"),
    },
    {
      id: "strike",
      label: t("Strikethrough"),
      icon: <Strikethrough className="icon-sm" />,
      iconOnly: true,
      pressed: format.strike,
      shortcut: "Mod+Shift+X",
      onSelect: () => runCommand("strike"),
    },
    {
      id: "code",
      label: t("Inline code"),
      icon: <CodeBlock className="icon-sm" />,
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
      icon: <Heading className="icon-sm" />,
      iconOnly: true,
      pressed: format.heading !== null,
      onSelect: () => runCommand("heading"),
    },
    {
      id: "ul",
      label: t("Bullet list"),
      icon: <ListBullet className="icon-sm" />,
      iconOnly: true,
      pressed: format.ul,
      onSelect: () => runCommand("bullet"),
    },
    {
      id: "ol",
      label: t("Numbered list"),
      icon: <ListNumbered className="icon-sm" />,
      iconOnly: true,
      pressed: format.ol,
      onSelect: () => runCommand("numbered"),
    },
    {
      id: "quote",
      label: t("Blockquote"),
      icon: <BlockQuote className="icon-sm" />,
      iconOnly: true,
      pressed: format.blockquote,
      onSelect: () => runCommand("quote"),
    },
    { type: "separator", id: "actions" },
    ...(onAddToChat
      ? [
          {
            id: "add-to-chat",
            label: t("Add to chat"),
            icon: <MessageSquarePlus className="icon-sm" />,
            iconOnly: true,
            onSelect: () => {
              if (!selectionPopup) return;
              onAddToChat(selectionPopup.text);
              setSelectionPopup(null);
            },
          },
        ]
      : []),
    {
      id: "copy",
      label: copiedSelection ? t("Copied") : t("Copy"),
      icon: copiedSelection ? <Check className="icon-sm" /> : <Copy className="icon-sm" />,
      iconOnly: true,
      onSelect: () => {
        const textToCopy = selectionPopup?.text;
        if (!textToCopy) return;
        void copyMessage(textToCopy)
          .then(() => setCopiedText(textToCopy))
          .catch(() => {});
      },
    },
  ];

  const blockMenuItems: DropdownMenuItem[] = [
    { kind: "item", id: "h1", label: t("Heading 1"), icon: <Heading className="icon-sm" /> },
    { kind: "item", id: "h2", label: t("Heading 2"), icon: <Heading className="icon-sm" /> },
    { kind: "item", id: "h3", label: t("Heading 3"), icon: <Heading className="icon-sm" /> },
    { kind: "item", id: "paragraph", label: t("Paragraph") },
    { kind: "sep" },
    { kind: "item", id: "ul", label: t("Bullet list"), icon: <ListBullet className="icon-sm" /> },
    {
      kind: "item",
      id: "ol",
      label: t("Numbered list"),
      icon: <ListNumbered className="icon-sm" />,
    },
    { kind: "item", id: "task", label: t("Task list"), icon: <CheckList className="icon-sm" /> },
    {
      kind: "item",
      id: "blockquote",
      label: t("Blockquote"),
      icon: <BlockQuote className="icon-sm" />,
    },
    { kind: "item", id: "code", label: t("Code block"), icon: <CodeBlock className="icon-sm" /> },
    { kind: "item", id: "table", label: t("Table"), icon: <Table className="icon-sm" /> },
    { kind: "item", id: "hr", label: t("Divider"), icon: <Minus className="icon-sm" /> },
  ];

  return (
    <div
      ref={previewRoot}
      data-note-preview
      data-note-writing-canvas={writingCanvas || undefined}
      className="min-w-0 select-text"
    >
      <div ref={frameRef} className="markdown-wysiwyg-frame">
        {!readOnly && cursorHandle ? (
          <div
            className="markdown-wysiwyg-cursor-handle"
            data-open={blockMenuOpen ? "true" : undefined}
            style={{ "--md-cursor-top": `${cursorHandle.top}px` } as CSSProperties}
          >
            <Button
              ref={handleButtonRef}
              size="sm"
              variant="ghost"
              iconOnly
              label={t("Block formatting")}
              tooltip={t("Block formatting")}
              pressed={blockMenuOpen}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => setBlockMenuOpen((open) => !open)}
            >
              <Plus className="icon-sm" />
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
          contentEditable={!readOnly}
          suppressContentEditableWarning
          spellCheck
          role="textbox"
          aria-multiline="true"
          aria-readonly={readOnly || undefined}
          aria-label={t("Markdown document editor")}
          data-markdown-wysiwyg=""
          data-own-selection-actions={readOnly ? undefined : ""}
          data-empty={isEmpty ? "true" : undefined}
          data-placeholder={t("Start writing…")}
          className={`markdown-wysiwyg ${writingCanvas ? "note-writing-area" : ""}`}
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
          onPointerDown={() => {
            pointerSelecting.current = true;
            setSelectionPopup(null);
          }}
          onMouseDown={handleMouseDown}
          onMouseUp={() => refreshSelectionAndCursor()}
          onClick={handleClick}
          onPaste={handlePaste}
          onFocus={() => {
            if (!readOnly && !editing) {
              setEditing(true);
              callbacksRef.current.onEditingChange(true);
            }
            callbacksRef.current.onFocus();
            refreshSelectionAndCursor();
          }}
          onBlur={(event) => {
            const next = event.relatedTarget;
            if (
              next instanceof Node &&
              (frameRef.current?.contains(next) ||
                (next instanceof Element && next.closest("[data-note-selection-toolbar]")))
            ) {
              return;
            }
            if (!blockMenuOpen) setCursorHandle(null);
            if (editing) {
              setEditing(false);
              callbacksRef.current.onEditingChange(false);
            }
          }}
        />
      </div>

      {!readOnly && selectionPopup ? (
        <Popover
          anchor={selectionPopup.rect}
          side={selectionPopup.side}
          onDismiss={(reason) => {
            // Keep the caret where the selection ended, so typing can go on.
            if (reason === "escape") window.getSelection()?.collapseToEnd();
            setSelectionPopup(null);
          }}
          data-note-selection-toolbar=""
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
