import { useLayoutEffect, useRef, useState, type ClipboardEvent, type DragEvent } from "react";
import { t } from "../../../shared/i18n";
import { isImeComposition } from "../../../shared/lib/keyboard";
import { Button } from "../../../shared/ui/Button";
import { FieldGroup } from "../../../shared/ui/FieldGroup";
import { InlineError } from "../../../shared/ui/InlineError";
import {
  BlockQuote,
  Bold,
  FilePlus,
  Heading,
  ImagePlus,
  Italic,
  Link,
  ListBullet,
  ListNumbered,
  Strikethrough,
  Undo2,
  X,
} from "../../../shared/ui/icons";
import { Surface } from "../../../shared/ui/Surface";
import { Text } from "../../../shared/ui/Text";
import { TextField } from "../../../shared/ui/TextField";
import {
  INLINE_MAIL_IMAGE_TYPES,
  MAX_MAIL_FILES,
  MAX_MAIL_FILE_MIB,
  mailFilesFit,
  type MailDraftFile,
  type MailEditorValue,
} from "../model/mailDrafts";
import { mailEditorLink, restoreMailEditor, snapshotMailEditor } from "../model/mailEditorContent";
import styles from "./RichMailEditor.module.css";

export function RichMailEditor({
  expanded,
  label,
  placeholder,
  value,
  files,
  readOnly,
  onChange,
  onSend,
}: {
  expanded: boolean;
  label: string;
  placeholder: string;
  value: MailEditorValue;
  files: MailDraftFile[];
  readOnly: boolean;
  onChange: (content: MailEditorValue, files: MailDraftFile[]) => void;
  onSend: () => void;
}) {
  const editorRef = useRef<HTMLDivElement>(null);
  const attachmentPicker = useRef<HTMLInputElement>(null);
  const imagePicker = useRef<HTMLInputElement>(null);
  const savedSelection = useRef<Range | null>(null);
  const localImages = useRef(new Map<string, string>());
  const [initial] = useState(() => ({ value, files }));
  const [link, setLink] = useState<string | null>(null);
  const [validationMessage, setValidationMessage] = useState<string | null>(null);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Restore the uncontrolled editor on mount and release its local file URLs on unmount.
  useLayoutEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;
    const urls = localImages.current;
    for (const { id, file, inline } of initial.files) {
      if (inline) urls.set(id, URL.createObjectURL(file));
    }
    restoreMailEditor(editor, initial.value, urls);
    return () => {
      for (const url of urls.values()) URL.revokeObjectURL(url);
      urls.clear();
    };
  }, [initial]);

  const publish = (nextFiles = files) => {
    const editor = editorRef.current;
    if (!editor) return;
    const imageIds = new Set(nextFiles.filter((item) => item.inline).map((item) => item.id));
    onChange(snapshotMailEditor(editor, imageIds), nextFiles);
  };

  const saveSelection = () => {
    const editor = editorRef.current;
    const selection = editor?.ownerDocument.getSelection();
    if (!editor || !selection?.rangeCount) return;
    const range = selection.getRangeAt(0);
    if (editor.contains(range.commonAncestorContainer)) savedSelection.current = range.cloneRange();
  };

  const focusSelection = () => {
    const editor = editorRef.current;
    const selection = editor?.ownerDocument.getSelection();
    if (!editor || !selection) return null;
    if (editor.ownerDocument.activeElement === editor) saveSelection();
    editor.focus();
    const saved = savedSelection.current;
    const range = editor.ownerDocument.createRange();
    range.selectNodeContents(editor);
    range.collapse(false);
    selection.removeAllRanges();
    selection.addRange(saved && editor.contains(saved.commonAncestorContainer) ? saved : range);
    return { editor, selection };
  };

  const applyFormatting = (command: string, argument?: string) => {
    const target = focusSelection();
    if (target?.editor.ownerDocument.execCommand(command, false, argument)) publish();
    saveSelection();
  };

  const insertLink = () => {
    if (link === null) return;
    const address = mailEditorLink(link);
    if (!address) {
      setValidationMessage(t("Enter a valid web or email link."));
      return;
    }
    const target = focusSelection();
    if (!target) return;
    const document = target.editor.ownerDocument;
    if (target.selection.isCollapsed) {
      const anchor = document.createElement("a");
      anchor.href = address;
      anchor.textContent = address;
      document.execCommand("insertHTML", false, anchor.outerHTML);
    } else {
      document.execCommand("createLink", false, address);
    }
    setLink(null);
    setValidationMessage(null);
    publish();
    saveSelection();
  };

  const addFiles = (added: File[], inline: boolean) => {
    if (!added.length || readOnly) return;
    const limit = mailFilesFit(files, added);
    if (limit) {
      const issues = {
        count: t("You can attach up to {p0} files.", { p0: MAX_MAIL_FILES }),
        bytes: t("Attachments can total up to {p0} MB.", { p0: MAX_MAIL_FILE_MIB }),
        filename: t("An attachment has an invalid filename."),
      };
      setValidationMessage(issues[limit]);
      return;
    }
    if (inline && added.some((file) => !INLINE_MAIL_IMAGE_TYPES.includes(file.type))) {
      setValidationMessage(t("Use PNG, JPEG, GIF or WebP for inline images."));
      return;
    }
    const next = added.map((file) => ({ file, id: crypto.randomUUID(), inline }));
    setValidationMessage(null);
    if (inline) {
      const target = focusSelection();
      if (!target) return;
      const document = target.editor.ownerDocument;
      const images = document.createElement("div");
      for (const { id, file } of next) {
        const url = URL.createObjectURL(file);
        localImages.current.set(id, url);
        const image = document.createElement("img");
        image.src = url;
        image.alt = file.name;
        image.dataset.mailImage = id;
        images.append(image, document.createElement("br"));
      }
      document.execCommand("insertHTML", false, images.innerHTML);
      saveSelection();
    }
    publish([...files, ...next]);
  };

  const removeFile = (id: string) => {
    for (const image of editorRef.current?.querySelectorAll("img[data-mail-image]") ?? []) {
      if ((image as HTMLImageElement).dataset.mailImage === id) image.remove();
    }
    const url = localImages.current.get(id);
    if (url) URL.revokeObjectURL(url);
    localImages.current.delete(id);
    setValidationMessage(null);
    publish(files.filter((item) => item.id !== id));
  };

  const paste = (event: ClipboardEvent<HTMLDivElement>) => {
    event.preventDefault();
    if (readOnly) return;
    const added = Array.from(event.clipboardData.files);
    if (added.length) {
      saveSelection();
      addFiles(
        added,
        added.every((file) => file.type.startsWith("image/")),
      );
      return;
    }
    event.currentTarget.ownerDocument.execCommand(
      "insertText",
      false,
      event.clipboardData.getData("text/plain"),
    );
    publish();
  };

  const drop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    addFiles(Array.from(event.dataTransfer.files), false);
  };

  return (
    <Surface
      variant="inset"
      frame="card"
      radius="field"
      padding="sm"
      className="flex min-w-0 flex-col gap-1"
    >
      <div className={styles.editorWrap}>
        {!value.body && !value.inlineIds.length ? (
          <Text aria-hidden="true" tone="secondary" className={styles.placeholder}>
            {placeholder}
          </Text>
        ) : null}
        <div
          ref={editorRef}
          className={expanded ? `${styles.editor} ${styles.expandedEditor}` : styles.editor}
          role="textbox"
          aria-label={label}
          aria-multiline="true"
          aria-readonly={readOnly}
          contentEditable={!readOnly}
          data-ui-focus="input"
          dir="auto"
          onInput={() => publish()}
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              (event.ctrlKey || event.metaKey) &&
              !isImeComposition(event.nativeEvent)
            ) {
              event.preventDefault();
              onSend();
            }
          }}
          onBlur={saveSelection}
          onPaste={paste}
          onDragOver={(event) => event.preventDefault()}
          onDrop={drop}
          onClick={(event) => {
            if (event.target instanceof Element && event.target.closest("a"))
              event.preventDefault();
          }}
        />
      </div>
      <FieldGroup variant="bare" disabled={readOnly}>
        <div className="flex flex-wrap items-center gap-1">
          {(
            [
              ["bold", t("Bold"), Bold, undefined],
              ["italic", t("Italic"), Italic, undefined],
              ["insertUnorderedList", t("Bullet list"), ListBullet, undefined],
              ["insertOrderedList", t("Numbered list"), ListNumbered, undefined],
              ...(expanded
                ? ([
                    ["strikeThrough", t("Strikethrough"), Strikethrough, undefined],
                    ["formatBlock", t("Heading"), Heading, "h2"],
                    ["formatBlock", t("Quote"), BlockQuote, "blockquote"],
                    ["undo", t("Undo"), Undo2, undefined],
                    ["redo", t("Redo"), Undo2, undefined],
                  ] as const)
                : []),
            ] as const
          ).map(([command, name, Icon, argument]) => (
            <Button
              key={argument ?? command}
              type="button"
              variant="ghost"
              size="sm"
              iconOnly
              label={name}
              onClick={() => applyFormatting(command, argument)}
            >
              <Icon className={command === "redo" ? "icon-sm -scale-x-100" : "icon-sm"} />
            </Button>
          ))}
          {expanded ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              iconOnly
              label={t("Underline")}
              onClick={() => applyFormatting("underline")}
            >
              <u aria-hidden="true">U</u>
            </Button>
          ) : null}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            iconOnly
            label={t("Link")}
            aria-expanded={link !== null}
            onClick={() => {
              setValidationMessage(null);
              setLink(link === null ? "" : null);
            }}
          >
            <Link className="icon-sm" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            iconOnly
            label={t("Insert image")}
            onClick={() => imagePicker.current?.click()}
          >
            <ImagePlus className="icon-sm" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            iconOnly
            label={t("Add attachment")}
            onClick={() => attachmentPicker.current?.click()}
          >
            <FilePlus className="icon-sm" />
          </Button>
          {/* ui-drift-ignore: raw-native-control -- File picker backs a compact editor toolbar button. */}
          <input
            hidden
            type="file"
            multiple
            ref={attachmentPicker}
            onChange={(event) => {
              addFiles(Array.from(event.target.files ?? []), false);
              event.target.value = "";
            }}
          />
          {/* ui-drift-ignore: raw-native-control -- File picker backs a compact editor toolbar button. */}
          <input
            hidden
            type="file"
            multiple
            accept={INLINE_MAIL_IMAGE_TYPES.join(",")}
            ref={imagePicker}
            onChange={(event) => {
              addFiles(Array.from(event.target.files ?? []), true);
              event.target.value = "";
            }}
          />
        </div>
        {link !== null ? (
          <div className="flex flex-wrap items-end gap-2">
            <TextField
              label={t("Link address")}
              value={link}
              disabled={readOnly}
              fieldClassName="min-w-0 flex-1"
              onChange={(event) => setLink(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  insertLink();
                }
              }}
            />
            <Button type="button" variant="secondary" size="sm" onClick={insertLink}>
              {t("Insert")}
            </Button>
          </div>
        ) : null}
        {files.length ? (
          <div className="flex flex-wrap gap-1">
            {files.map(({ id, file }) => (
              <Button
                key={id}
                type="button"
                variant="chip"
                size="sm"
                label={t("Remove {p0}", { p0: file.name })}
                onClick={() => removeFile(id)}
                className="min-w-0 max-w-full"
                endIcon={<X className="icon-xs" />}
              >
                <Text truncate>{file.name}</Text>
              </Button>
            ))}
          </div>
        ) : null}
      </FieldGroup>
      {validationMessage ? <InlineError>{validationMessage}</InlineError> : null}
    </Surface>
  );
}
