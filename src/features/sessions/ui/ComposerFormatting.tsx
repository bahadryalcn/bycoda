import type { RefObject } from "react";
import { markdownLanguage } from "@codemirror/lang-markdown";
import { useT } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { ButtonGroup } from "../../../shared/ui/ButtonGroup";
import { Text } from "../../../shared/ui/Text";
import {
  BlockQuote,
  Bold,
  CheckList,
  CodeBlock,
  Heading,
  Italic,
  Link,
  ListBullet,
  ListNumbered,
  Strikethrough,
  Undo2,
  type IconComponent,
} from "../../../shared/ui/icons";
import { markdownEdit, type MarkdownCommand } from "../../notes/public/markdownCommands";
import { editComposerInline } from "./composerInlineInput";

type Command = MarkdownCommand | "undo" | "redo";

// Inline emphasis cannot span paragraph or list boundaries. Keep block prefixes and
// fenced code intact, and commit all selected lines as a single undoable change.
function composerMarkdownEdit(command: MarkdownCommand, text: string, from: number, to: number) {
  const selected = text.slice(from, to);
  if (!["bold", "italic", "strike"].includes(command) || !selected.includes("\n"))
    return markdownEdit(command, text, from, to);
  const tree = markdownLanguage.parser.parse(text);
  let start = from;
  const insert = selected
    .split("\n")
    .map((line) => {
      const offset = start;
      start += line.length + 1;
      if (!line.trim()) return line;
      const node = tree.resolveInner(offset + line.search(/\S/), 1);
      for (let parent: typeof node | null = node; parent; parent = parent.parent) {
        if (
          parent.name === "FencedCode" ||
          parent.name === "CodeBlock" ||
          parent.name === "HorizontalRule"
        )
          return line;
      }
      const prefix =
        offset === 0 || text[offset - 1] === "\n"
          ? line.match(
              /^[ \t]*(?:>[ \t]*)*(?:(?:[-+*]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?)?(?:#{1,6}[ \t]+)?/,
            )![0]
          : "";
      if (!line.slice(prefix.length).trim()) return line;
      const edit = markdownEdit(command, line, prefix.length, line.length);
      return line.slice(0, edit.from) + edit.insert + line.slice(edit.to);
    })
    .join("\n");
  return { from, to, insert, anchor: from, head: from + insert.length };
}

function format(field: HTMLTextAreaElement, command: Command) {
  if (field.disabled || field.readOnly) return;
  field.focus();
  if (command === "link") {
    // Selecting the destination opens it for editing without inserting a nested link.
    const node = markdownLanguage.parser.parse(field.value).resolveInner(field.selectionStart, 1);
    for (let parent: typeof node | null = node; parent; parent = parent.parent) {
      if (parent.name !== "Link" || field.selectionEnd > parent.to) continue;
      const url = parent.getChild("URL");
      if (url) return field.setSelectionRange(url.from, url.to);
    }
  }
  const edit =
    command === "undo" || command === "redo"
      ? command
      : composerMarkdownEdit(command, field.value, field.selectionStart, field.selectionEnd);
  if (editComposerInline(field, edit)) return;
  // Native editing commands keep toolbar changes in the same undo stack as typing.
  const doc = field.ownerDocument;
  if (typeof edit === "string") {
    doc.execCommand(edit);
    return;
  }
  field.setSelectionRange(edit.from, edit.to);
  if (!doc.execCommand(edit.insert ? "insertText" : "delete", false, edit.insert)) {
    field.setRangeText(edit.insert, edit.from, edit.to, "end");
    field.dispatchEvent(new InputEvent("input", { bubbles: true }));
  }
  field.setSelectionRange(edit.anchor, edit.head);
}

export function ComposerFormatting({
  field,
  busy,
  disabled,
  canEdit,
}: {
  field: RefObject<HTMLTextAreaElement | null>;
  busy: boolean;
  disabled: boolean;
  canEdit: () => boolean;
}) {
  const t = useT();
  const tools: [Command, string, IconComponent][] = [
    ["undo", t("Undo"), Undo2],
    ["redo", t("Redo"), Undo2],
    ["heading", t("Heading"), Heading],
    ["bold", t("Bold"), Bold],
    ["italic", t("Italic"), Italic],
    ["strike", t("Strikethrough"), Strikethrough],
    ["bullet", t("Bullet list"), ListBullet],
    ["numbered", t("Numbered list"), ListNumbered],
    ["checklist", t("Checklist"), CheckList],
    ["quote", t("Quote"), BlockQuote],
    ["code", t("Code block"), CodeBlock],
    ["link", t("Link"), Link],
  ];
  return (
    <div className="min-w-0 px-2 pt-2">
      <div className="flex items-center justify-between px-1 pb-1">
        <Text size="body">{t("Message")}</Text>
        {busy && (
          <Text size="caption" tone="secondary">
            {t("Running")}
          </Text>
        )}
      </div>
      <div className="overflow-x-auto">
        <ButtonGroup surface="transparent" aria-label={t("Markdown formatting")}>
          {tools.map(([command, label, Icon]) => (
            <Button
              key={command}
              type="button"
              variant="ghost"
              size="sm"
              iconOnly
              label={label}
              tooltip={label}
              disabled={disabled}
              disabledReason={disabled ? t("Action unavailable.") : undefined}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                if (field.current && canEdit()) format(field.current, command);
              }}
            >
              <Icon
                aria-hidden
                className={command === "redo" ? "icon-sm -scale-x-100" : "icon-sm"}
              />
            </Button>
          ))}
        </ButtonGroup>
      </div>
    </div>
  );
}
