import { useEffect, useRef } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { attachmentsFromPaths } from "../../sessions/public/attachments";
import { nativeDropPointer } from "../../../shared/lib/externalDrop";
import { isImeComposition } from "../../../shared/lib/keyboard";
import {
  NoteMarkdownEditor,
  runMarkdownCommand,
  type NoteEditorViewRef,
  type MarkdownCommand,
} from "../../notes/public/NoteMarkdownEditor";
import { Button } from "../../../shared/ui/Button";
import { ButtonGroup } from "../../../shared/ui/ButtonGroup";
import { Surface, surfaceAttributes } from "../../../shared/ui/Surface";
import { errorText } from "../../../shared/lib/errors";
import { InlineError } from "../../../shared/ui/InlineError";
import { InboxCommentPreview } from "./InboxCommentPreview";
import {
  Bold,
  Italic,
  CodeBlock,
  ListBullet,
  ListNumbered,
  Link,
  ImagePlus,
  X,
} from "../../../shared/ui/icons";
import { t, useLocale } from "../../../shared/i18n";
import {
  JIRA_IMAGE_LIMIT,
  JIRA_IMAGE_TYPES,
  type JiraCommentImage,
} from "../model/jiraCommentDocument";
import { useRetainedState } from "../../../shared/hooks/useRetainedState";
import { formattedMarkdown } from "../../sessions/public/ComposerMarkdown";

const commands = [
  ["bold", Bold],
  ["italic", Italic],
  ["code", CodeBlock],
  ["bullet", ListBullet],
  ["numbered", ListNumbered],
  ["link", Link],
] as const;

function commandLabel(command: (typeof commands)[number][0]): string {
  switch (command) {
    case "bold":
      return t("Bold");
    case "italic":
      return t("Italic");
    case "code":
      return t("Code");
    case "bullet":
      return t("Bullet list");
    case "numbered":
      return t("Numbered list");
    case "link":
      return t("Link");
  }
}

/** Markdown comment editor for every Inbox provider; image attachments only when `onImages` is given (Jira). */
export function JiraCommentEditor({
  value,
  onChange,
  images = [],
  onImages,
  disabled,
  draftIdentity,
  onSubmit,
  autoFocus,
  placeholder,
  formatted = false,
}: {
  value: string;
  onChange: (value: string) => void;
  images?: JiraCommentImage[];
  onImages?: (images: JiraCommentImage[]) => void;
  disabled: boolean;
  draftIdentity: string;
  onSubmit: () => Promise<void>;
  autoFocus?: boolean;
  placeholder?: string;
  formatted?: boolean;
}) {
  useLocale();
  const viewRef: NoteEditorViewRef = useRef(null);
  const dropZone = useRef<HTMLDivElement>(null);
  const readPending = useRef(false);
  const imagePicker = useRef<HTMLInputElement>(null);
  const [imageError, setImageError] = useRetainedState(`${draftIdentity}:image-error`, "");
  const [reading, setReading] = useRetainedState(`${draftIdentity}:image-reading`, false);
  const [source, setSource] = useRetainedState(`${draftIdentity}:markdown-source`, false);
  const locked = disabled || reading;
  const lockedReason = reading
    ? t("Reading the image…")
    : t("Wait for the comment to finish sending.");
  const addPaths = async (paths: string[]) => {
    if (!onImages || locked || readPending.current) return;
    if (images.length + paths.length > 8) {
      setImageError(t("Attach up to 8 PNG, JPEG, GIF or WebP images, 10 MB each."));
      return;
    }
    readPending.current = true;
    setReading(true);
    setImageError("");
    try {
      const files = await attachmentsFromPaths(paths);
      if (
        files.length !== paths.length ||
        files.some(
          (file) =>
            !file.data ||
            !JIRA_IMAGE_TYPES.includes(file.mimeType) ||
            file.size <= 0 ||
            file.size > JIRA_IMAGE_LIMIT,
        )
      ) {
        throw new Error(t("Attach up to 8 PNG, JPEG, GIF or WebP images, 10 MB each."));
      }
      onImages([
        ...images,
        ...files.map((file) => ({
          id: file.id,
          name: file.name,
          type: file.mimeType,
          dataUrl: `data:${file.mimeType};base64,${file.data}`,
        })),
      ]);
    } catch (error) {
      setImageError(errorText(error));
    } finally {
      readPending.current = false;
      setReading(false);
    }
  };
  const currentDrop = useRef(addPaths);
  currentDrop.current = addPaths;
  // Windows file drops arrive through Tauri, rather than the DOM FileList.
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Subscribes to native webview file drops while the composer is mounted.
  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void getCurrentWebview()
      .onDragDropEvent((event) => {
        if (disposed || event.payload.type !== "drop") return;
        const rect = dropZone.current?.getBoundingClientRect();
        const pointer = nativeDropPointer(event.payload.position, { clientX: -1, clientY: -1 });
        if (
          !rect ||
          pointer.clientX < rect.left ||
          pointer.clientX > rect.right ||
          pointer.clientY < rect.top ||
          pointer.clientY > rect.bottom
        )
          return;
        void currentDrop.current(event.payload.paths).catch(() => {});
      })
      .then((release) => {
        if (disposed) release();
        else unlisten = release;
      })
      .catch(() => {});
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);
  const addFiles = async (files: File[]) => {
    if (!onImages || locked || readPending.current) return;
    setImageError("");
    if (
      images.length + files.length > 8 ||
      files.some(
        (file) =>
          !JIRA_IMAGE_TYPES.includes(file.type) || !file.size || file.size > JIRA_IMAGE_LIMIT,
      )
    ) {
      setImageError(t("Attach up to 8 PNG, JPEG, GIF or WebP images, 10 MB each."));
      return;
    }
    readPending.current = true;
    setReading(true);
    try {
      const added = await Promise.all(
        files.map(
          (file) =>
            new Promise<JiraCommentImage>((resolve, reject) => {
              const reader = new FileReader();
              reader.onload = () =>
                resolve({
                  id: crypto.randomUUID(),
                  name: file.name,
                  type: file.type,
                  dataUrl: String(reader.result),
                });
              reader.onerror = () => reject(new Error(t("Could not read image.")));
              reader.onabort = () => reject(new Error(t("Could not read image.")));
              reader.readAsDataURL(file);
            }),
        ),
      );
      onImages([...images, ...added]);
    } catch (error) {
      setImageError(errorText(error));
    } finally {
      readPending.current = false;
      setReading(false);
    }
  };
  const run = (command: MarkdownCommand) => {
    if (!locked && viewRef.current) runMarkdownCommand(viewRef.current, command);
  };
  const toolbar = () => (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <ButtonGroup
        surface="transparent"
        className="self-start flex-wrap"
        aria-label={t("Markdown formatting")}
      >
        {commands.map(([command, Icon]) => (
          <Button
            key={command}
            type="button"
            variant="ghost"
            size="sm"
            iconOnly
            label={commandLabel(command)}
            disabled={locked}
            disabledReason={lockedReason}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => run(command)}
          >
            <Icon className="icon-sm" />
          </Button>
        ))}
        {onImages ? (
          // Images sit with the other formatting commands; dropping or pasting still works on the editor.
          <Button
            type="button"
            variant="ghost"
            size="sm"
            iconOnly
            label={t("Insert image")}
            disabled={locked}
            disabledReason={lockedReason}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => imagePicker.current?.click()}
          >
            <ImagePlus className="icon-sm" />
          </Button>
        ) : null}
      </ButtonGroup>
      {onImages ? (
        // ui-drift-ignore: raw-native-control -- File picker backs a compact editor toolbar button.
        <input
          hidden
          type="file"
          multiple
          accept={JIRA_IMAGE_TYPES.join(",")}
          ref={imagePicker}
          onChange={(event) => {
            const files = Array.from(event.target.files ?? []);
            // Clear the value so the same file can be picked again after a failure.
            event.target.value = "";
            if (files.length)
              void addFiles(files).catch((error) => setImageError(errorText(error)));
          }}
        />
      ) : null}
    </div>
  );
  const editor = (
    <div className="min-w-0 px-3 py-2" inert={locked}>
      <NoteMarkdownEditor
        value={value}
        onChange={onChange}
        // Notes' Mod+S must never publish a public comment.
        onSave={() => {}}
        onPasteImages={
          onImages
            ? (files) => {
                void addFiles(files).catch((error) => setImageError(errorText(error)));
              }
            : undefined
        }
        viewRef={viewRef}
        minHeight={64}
        showLineNumbers={false}
        label={t("Comment")}
        autoFocus={autoFocus}
        placeholder={placeholder}
        presentation={formatted && !source ? formattedMarkdown : undefined}
      />
    </div>
  );
  return (
    // oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- Drop zone wrapper; Ctrl+Enter bubbles from the editor textbox, this wrapper is not a focus target.
    <div
      ref={dropZone}
      data-inbox-comment-editor
      className="flex flex-col gap-2"
      onKeyDown={(event) => {
        if (
          event.key === "Enter" &&
          (event.ctrlKey || event.metaKey) &&
          !isImeComposition(event.nativeEvent)
        ) {
          event.preventDefault();
          if (!locked) void onSubmit().catch(() => {});
        }
      }}
      onDragOver={(event) => {
        if (onImages && event.dataTransfer.types.includes("Files")) event.preventDefault();
      }}
      onDrop={(event) => {
        if (!onImages || !event.dataTransfer.files.length) return;
        event.preventDefault();
        event.stopPropagation();
        void addFiles(Array.from(event.dataTransfer.files)).catch((error) =>
          setImageError(errorText(error)),
        );
      }}
    >
      {formatted ? (
        <Surface variant="card" padding="none" className="flex flex-col overflow-hidden">
          <div
            {...surfaceAttributes(
              { frame: "pane", edge: "bottom" },
              "flex min-w-0 items-center justify-between gap-2 px-2 py-1",
            )}
          >
            {toolbar()}
            <Button
              type="button"
              size="sm"
              variant="ghost"
              pressed={source}
              disabled={locked}
              disabledReason={lockedReason}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                setSource(!source);
                viewRef.current?.focus();
              }}
            >
              {t("Markdown")}
            </Button>
          </div>
          {editor}
        </Surface>
      ) : (
        <Surface variant="card" padding="none" className="flex flex-col overflow-hidden">
          <InboxCommentPreview draftIdentity={draftIdentity} value={value} toolbar={toolbar}>
            {editor}
          </InboxCommentPreview>
        </Surface>
      )}
      {images.length > 0 ? (
        <div className="flex flex-wrap gap-2">
          {images.map((image) => (
            <div key={image.id} className="flex items-center gap-1">
              <img src={image.dataUrl} alt={image.name} width={64} height={64} />
              <Button
                type="button"
                variant="ghost"
                size="sm"
                iconOnly
                label={t("Remove {p0}", { p0: image.name })}
                disabled={locked}
                disabledReason={lockedReason}
                onClick={() => onImages?.(images.filter((item) => item.id !== image.id))}
              >
                <X className="icon-sm" strokeWidth={1.5} />
              </Button>
            </div>
          ))}
        </div>
      ) : null}
      {imageError ? <InlineError details={imageError} /> : null}
    </div>
  );
}
