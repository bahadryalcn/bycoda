import type { RefObject } from "react";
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

function format(field: HTMLTextAreaElement, command: Command) {
  if (field.disabled || field.readOnly) return;
  field.focus();
  const edit =
    command === "undo" || command === "redo"
      ? command
      : markdownEdit(command, field.value, field.selectionStart, field.selectionEnd);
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
