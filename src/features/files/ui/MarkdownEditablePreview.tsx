import { useEffect, useMemo, useRef, useState } from "react";
import { t, useLocale } from "../../../shared/i18n/technical";
import { Button } from "../../../shared/ui/Button";
import { Disclosure } from "../../../shared/ui/Disclosure";
import { Divider } from "../../../shared/ui/Divider";
import { OutputBlock } from "../../../shared/ui/OutputBlock";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { TextareaField } from "../../../shared/ui/TextareaField";
import {
  Bold,
  Check,
  CodeBlock,
  Heading,
  Italic,
  ListBullet,
  ListNumbered,
  Pencil,
  Plus,
  X,
} from "../../../shared/ui/icons";
import type { OpenFileFn } from "../../search";
import { MarkdownPreview } from "../../sessions/public/AgentMarkdown";
import { splitMarkdownBlocks, type MarkdownBlock } from "../model/markdownBlocks";

type Props = {
  text: string;
  metadataLabel: string;
  cwd?: string;
  onOpenFile?: OpenFileFn;
  documentPath?: string;
  /** Dispatches a canonical range edit to the owning CodeMirror source editor. */
  onReplaceRange: (from: number, to: number, insert: string) => void;
};

/**
 * Rendered Markdown view with in-place block editing. Clicking any rendered block
 * opens an inline editor at that spot; committing dispatches directly to the canonical
 * source editor so undo, autosave, draft recovery and Source mode stay in sync.
 */
export function MarkdownEditablePreview({
  text,
  metadataLabel,
  cwd,
  onOpenFile,
  documentPath,
  onReplaceRange,
}: Props) {
  useLocale();
  const parsed = useMemo(() => splitMarkdownBlocks(text), [text]);
  const [editingIndex, setEditingIndex] = useState<number | "append" | null>(null);
  const [editValue, setEditValue] = useState("");
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- moves DOM focus into the newly mounted inline block textarea
  useEffect(() => {
    if (editingIndex === null) return;
    textareaRef.current?.focus();
  }, [editingIndex]);

  const startEdit = (index: number, block: MarkdownBlock) => {
    setEditingIndex(index);
    setEditValue(block.raw);
  };

  const startAppend = () => {
    setEditingIndex("append");
    setEditValue("");
  };

  const cancelEdit = () => {
    setEditingIndex(null);
    setEditValue("");
  };

  const commitEdit = () => {
    if (editingIndex === null) return;
    if (editingIndex === "append") {
      const trimmed = editValue.trimEnd();
      if (trimmed.length > 0) {
        const prefix =
          text.length === 0 ? "" : text.endsWith("\n\n") ? "" : text.endsWith("\n") ? "\n" : "\n\n";
        onReplaceRange(text.length, text.length, `${prefix}${trimmed}\n`);
      }
      setEditingIndex(null);
      setEditValue("");
      return;
    }
    const block = parsed.blocks[editingIndex];
    if (block && editValue !== block.raw) {
      onReplaceRange(block.from, block.to, editValue);
    }
    setEditingIndex(null);
    setEditValue("");
  };

  const applyWrap = (before: string, after = before) => {
    const el = textareaRef.current;
    if (!el) return;
    const start = el.selectionStart;
    const end = el.selectionEnd;
    const selected = editValue.slice(start, end) || t("text");
    const next = editValue.slice(0, start) + before + selected + after + editValue.slice(end);
    setEditValue(next);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start + before.length, start + before.length + selected.length);
    });
  };

  const applyLinePrefix = (prefix: string) => {
    const el = textareaRef.current;
    if (!el) return;
    const start = el.selectionStart;
    const lineStart = editValue.lastIndexOf("\n", Math.max(0, start - 1)) + 1;
    const next = editValue.slice(0, lineStart) + prefix + editValue.slice(lineStart);
    setEditValue(next);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start + prefix.length, start + prefix.length);
    });
  };

  const renderInlineEditor = (key: string) => (
    <div
      key={key}
      {...surfaceAttributes({ frame: "card", edge: "all" }, "my-2 flex flex-col gap-1.5 p-2")}
    >
      <div className="flex flex-wrap items-center gap-0.5">
        <Button
          size="sm"
          variant="ghost"
          iconOnly
          label={t("Bold")}
          tooltip={t("Bold")}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => applyWrap("**")}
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
          onClick={() => applyWrap("*")}
        >
          <Italic className="icon-xs" />
        </Button>
        <Button
          size="sm"
          variant="ghost"
          iconOnly
          label={t("Heading")}
          tooltip={t("Heading")}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => applyLinePrefix("## ")}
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
          onClick={() => applyLinePrefix("- ")}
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
          onClick={() => applyLinePrefix("1. ")}
        >
          <ListNumbered className="icon-xs" />
        </Button>
        <Button
          size="sm"
          variant="ghost"
          iconOnly
          label={t("Inline code")}
          tooltip={t("Inline code")}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => applyWrap("`")}
        >
          <CodeBlock className="icon-xs" />
        </Button>
        <span className="flex-1" />
        <Button
          size="sm"
          variant="ghost"
          iconOnly
          label={t("Cancel")}
          tooltip={t("Cancel")}
          onMouseDown={(e) => e.preventDefault()}
          onClick={cancelEdit}
        >
          <X className="icon-xs" />
        </Button>
        <Button
          size="sm"
          variant="secondary"
          iconOnly
          label={t("Apply")}
          tooltip={t("Apply")}
          shortcut="Mod+Enter"
          onMouseDown={(e) => e.preventDefault()}
          onClick={commitEdit}
        >
          <Check className="icon-xs" />
        </Button>
      </div>
      <Divider decorative />
      <TextareaField
        ref={textareaRef}
        hideLabel
        label={t("Edit Markdown block")}
        rows={Math.max(2, Math.min(16, editValue.split("\n").length + 1))}
        value={editValue}
        onChange={(event) => setEditValue(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            cancelEdit();
          } else if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
            event.preventDefault();
            commitEdit();
          }
        }}
        onBlur={(event) => {
          // Keep editing if focus moved to one of the inline toolbar buttons inside the same card.
          const next = event.relatedTarget as Node | null;
          if (next && event.currentTarget.closest("[data-surface-frame]")?.contains(next)) return;
          commitEdit();
        }}
      />
    </div>
  );

  return (
    <div
      data-preview-scroll=""
      role="region"
      aria-label={t("Markdown preview")}
      className="h-full overflow-auto overscroll-contain px-6 py-6"
    >
      <div className="mx-auto max-w-4xl">
        {parsed.frontmatter !== null ? (
          <Disclosure size="sm" variant="card" summary={metadataLabel} className="mb-6">
            <OutputBlock>{parsed.frontmatter}</OutputBlock>
          </Disclosure>
        ) : null}

        {parsed.blocks.map((block, index) => {
          if (editingIndex === index) {
            return renderInlineEditor(`edit-${block.from}`);
          }
          return (
            // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- keyboard users activate the adjacent Edit block button
            <div
              key={`${block.from}-${index}`}
              className="group relative flex items-start gap-1 px-2 py-0.5"
              onClick={(event) => {
                const target = event.target instanceof Element ? event.target : null;
                if (target?.closest("a, button, summary, input, textarea, [role='button']")) return;
                const selection = window.getSelection();
                if (selection && !selection.isCollapsed && selection.toString().length > 0) return;
                startEdit(index, block);
              }}
            >
              <div className="min-w-0 flex-1">
                <MarkdownPreview
                  text={block.raw}
                  cwd={cwd}
                  onOpenFile={onOpenFile}
                  documentPath={documentPath}
                  hardBreaks
                />
              </div>
              <div className="shrink-0">
                <Button
                  size="sm"
                  variant="ghost"
                  iconOnly
                  label={t("Edit block")}
                  tooltip={t("Edit block")}
                  onClick={(event) => {
                    event.stopPropagation();
                    startEdit(index, block);
                  }}
                >
                  <Pencil className="icon-xs" />
                </Button>
              </div>
            </div>
          );
        })}

        {editingIndex === "append" ? (
          renderInlineEditor("edit-append")
        ) : (
          <div className="mt-3">
            <Button
              size="sm"
              variant="ghost"
              startIcon={<Plus className="icon-xs" />}
              onClick={startAppend}
            >
              {t("Add block")}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
