import {
  useLayoutEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type ReactNode,
} from "react";
import { useFormat, useT } from "../../../shared/i18n";
import { isImeComposition } from "../../../shared/lib/keyboard";
import { Badge } from "../../../shared/ui/Badge";
import { Button } from "../../../shared/ui/Button";
import { Divider } from "../../../shared/ui/Divider";
import { FieldGroup } from "../../../shared/ui/FieldGroup";
import { InlineError } from "../../../shared/ui/InlineError";
import {
  BlockQuote,
  Bold,
  File,
  FilePlus,
  Heading,
  ImagePlus,
  Italic,
  Link,
  ListBullet,
  ListNumbered,
  Strikethrough,
  Underline,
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

type ToggleCommand =
  | "bold"
  | "italic"
  | "underline"
  | "strikeThrough"
  | "insertUnorderedList"
  | "insertOrderedList";

type FormatState = Record<ToggleCommand, boolean>;

const EMPTY_FORMATS: FormatState = {
  bold: false,
  italic: false,
  underline: false,
  strikeThrough: false,
  insertUnorderedList: false,
  insertOrderedList: false,
};

function queryCommandActive(doc: Document, command: ToggleCommand): boolean {
  try {
    return doc.queryCommandState(command);
  } catch {
    return false;
  }
}

function readFormatState(doc: Document): FormatState {
  return {
    bold: queryCommandActive(doc, "bold"),
    italic: queryCommandActive(doc, "italic"),
    underline: queryCommandActive(doc, "underline"),
    strikeThrough: queryCommandActive(doc, "strikeThrough"),
    insertUnorderedList: queryCommandActive(doc, "insertUnorderedList"),
    insertOrderedList: queryCommandActive(doc, "insertOrderedList"),
  };
}

export function RichMailEditor({
  expanded,
  label,
  placeholder,
  value,
  files,
  readOnly,
  onChange,
  onSend,
  footerTrailing,
}: {
  expanded: boolean;
  label: string;
  placeholder: string;
  value: MailEditorValue;
  files: MailDraftFile[];
  readOnly: boolean;
  onChange: (content: MailEditorValue, files: MailDraftFile[]) => void;
  onSend: () => void;
  footerTrailing?: ReactNode;
}) {
  const t = useT();
  const format = useFormat();
  const editorRef = useRef<HTMLDivElement>(null);
  const attachmentPicker = useRef<HTMLInputElement>(null);
  const imagePicker = useRef<HTMLInputElement>(null);
  const savedSelection = useRef<Range | null>(null);
  const localImages = useRef(new Map<string, string>());
  const [initial] = useState(() => ({ value, files }));
  const [link, setLink] = useState<string | null>(null);
  const [validationMessage, setValidationMessage] = useState<string | null>(null);
  const [formats, setFormats] = useState<FormatState>(EMPTY_FORMATS);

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

  const syncFormats = () => {
    const editor = editorRef.current;
    if (!editor) return;
    setFormats(readFormatState(editor.ownerDocument));
  };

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
    syncFormats();
  };

  const cancelLink = () => {
    setLink(null);
    setValidationMessage(null);
    focusSelection();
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

  const textControls = [
    ["bold", t("Bold"), Bold, "Mod+B"],
    ["italic", t("Italic"), Italic, "Mod+I"],
    ...(expanded
      ? ([
          ["underline", t("Underline"), Underline, "Mod+U"],
          ["strikeThrough", t("Strikethrough"), Strikethrough, undefined],
        ] as const)
      : []),
  ] as const;

  const listControls = [
    ["insertUnorderedList", t("Bullet list"), ListBullet],
    ["insertOrderedList", t("Numbered list"), ListNumbered],
  ] as const;

  const blockControls = expanded
    ? ([
        ["formatBlock", t("Heading"), Heading, "h2"],
        ["formatBlock", t("Quote"), BlockQuote, "blockquote"],
      ] as const)
    : [];

  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <Surface
        variant="inset"
        frame="card"
        radius="field"
        padding="none"
        data-ui-focus-group=""
        className="flex min-w-0 flex-col"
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
            data-ui-focus="group"
            dir="auto"
            onInput={() => {
              publish();
              syncFormats();
            }}
            onFocus={syncFormats}
            onKeyUp={syncFormats}
            onMouseUp={syncFormats}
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
        {files.length > 0 ? (
          <FieldGroup variant="bare" disabled={readOnly}>
            <div className="flex flex-wrap gap-1.5 px-3 pb-2">
              {files.map(({ id, file, inline }) => (
                <Badge
                  key={id}
                  size="sm"
                  tone="neutral"
                  truncate
                  className="max-w-full"
                  icon={
                    inline ? (
                      <ImagePlus className="icon-xs shrink-0" strokeWidth={1.5} />
                    ) : (
                      <File className="icon-xs shrink-0" strokeWidth={1.5} />
                    )
                  }
                  onRemove={() => removeFile(id)}
                  removeLabel={t("Remove {p0}", { p0: file.name })}
                >
                  {file.size > 0
                    ? t("{p0} ({p1})", {
                        p0: file.name,
                        p1: format.formatAttachmentSize(file.size),
                      })
                    : file.name}
                </Badge>
              ))}
            </div>
          </FieldGroup>
        ) : null}
        {link !== null ? (
          <>
            <Divider decorative />
            <FieldGroup variant="bare" disabled={readOnly}>
              <div className="flex min-w-0 flex-wrap items-center gap-1.5 px-2.5 py-1.5">
                <TextField
                  label={t("Link address")}
                  hideLabel
                  placeholder={t("Link address")}
                  fieldSize="sm"
                  fieldVariant="compact"
                  value={link}
                  disabled={readOnly}
                  autoFocus
                  fieldClassName="min-w-0 flex-1"
                  onChange={(event) => setLink(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                      event.preventDefault();
                      insertLink();
                    } else if (event.key === "Escape") {
                      event.preventDefault();
                      cancelLink();
                    }
                  }}
                />
                <Button type="button" variant="secondary" size="sm" onClick={insertLink}>
                  {t("Insert")}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  iconOnly
                  label={t("Cancel")}
                  onClick={cancelLink}
                >
                  <X className="icon-sm" strokeWidth={1.5} />
                </Button>
              </div>
            </FieldGroup>
          </>
        ) : null}
        <Divider decorative />
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-1.5 px-2 py-1.5">
          <FieldGroup variant="bare" disabled={readOnly}>
            <div
              role="toolbar"
              aria-label={t("Formatting")}
              className="flex min-w-0 flex-wrap items-center gap-0.5"
            >
              {textControls.map(([command, name, Icon, shortcut]) => (
                <Button
                  key={command}
                  type="button"
                  variant="ghost"
                  size="xs"
                  iconOnly
                  label={name}
                  shortcut={shortcut}
                  pressed={formats[command]}
                  onClick={() => applyFormatting(command)}
                >
                  <Icon className="icon-sm" strokeWidth={1.5} />
                </Button>
              ))}
              <Divider orientation="vertical" inset="sm" decorative />
              {listControls.map(([command, name, Icon]) => (
                <Button
                  key={command}
                  type="button"
                  variant="ghost"
                  size="xs"
                  iconOnly
                  label={name}
                  pressed={formats[command]}
                  onClick={() => applyFormatting(command)}
                >
                  <Icon className="icon-sm" strokeWidth={1.5} />
                </Button>
              ))}
              {blockControls.map(([command, name, Icon, argument]) => (
                <Button
                  key={argument}
                  type="button"
                  variant="ghost"
                  size="xs"
                  iconOnly
                  label={name}
                  onClick={() => applyFormatting(command, argument)}
                >
                  <Icon className="icon-sm" strokeWidth={1.5} />
                </Button>
              ))}
              <Divider orientation="vertical" inset="sm" decorative />
              <Button
                type="button"
                variant="ghost"
                size="xs"
                iconOnly
                label={t("Link")}
                aria-expanded={link !== null}
                pressed={link !== null}
                onClick={() => {
                  setValidationMessage(null);
                  setLink(link === null ? "" : null);
                }}
              >
                <Link className="icon-sm" strokeWidth={1.5} />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                iconOnly
                label={t("Insert image")}
                onClick={() => imagePicker.current?.click()}
              >
                <ImagePlus className="icon-sm" strokeWidth={1.5} />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                iconOnly
                label={t("Add attachment")}
                onClick={() => attachmentPicker.current?.click()}
              >
                <FilePlus className="icon-sm" strokeWidth={1.5} />
              </Button>
              {expanded ? (
                <>
                  <Divider orientation="vertical" inset="sm" decorative />
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    iconOnly
                    label={t("Undo")}
                    shortcut="Mod+Z"
                    onClick={() => applyFormatting("undo")}
                  >
                    <Undo2 className="icon-sm" strokeWidth={1.5} />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    iconOnly
                    label={t("Redo")}
                    shortcut="Mod+Shift+Z"
                    onClick={() => applyFormatting("redo")}
                  >
                    <Undo2 className="icon-sm -scale-x-100" strokeWidth={1.5} />
                  </Button>
                </>
              ) : null}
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
          </FieldGroup>
          {footerTrailing ? (
            <div className="ms-auto flex shrink-0 items-center gap-1.5">{footerTrailing}</div>
          ) : null}
        </div>
      </Surface>
      {validationMessage ? <InlineError>{validationMessage}</InlineError> : null}
    </div>
  );
}
