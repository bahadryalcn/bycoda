import { useEffect, useRef, useState, type ClipboardEvent, type DragEvent } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { isTauri } from "@tauri-apps/api/core";
import { nativeClipboardAttachments } from "../../../platform/tauri/clipboard";
import { t } from "../../../shared/i18n";
import {
  endExternalDrop,
  nativeDropPointer,
  showExternalDrop,
  type ExternalDropPointer,
} from "../../../shared/lib/externalDrop";
import { errorText } from "../../../shared/lib/errors";
import { Button } from "../../../shared/ui/Button";
import { InlineError } from "../../../shared/ui/InlineError";
import { FilePlus } from "../../../shared/ui/icons";
import { AttachmentChip } from "../../sessions/public/AttachmentChip";
import {
  attachmentsFromFiles,
  attachmentsFromPaths,
  beginAttachmentRead,
  filesFromClipboard,
  isAttachmentFolder,
  MAX_ATTACHMENTS,
  mergeAttachments,
  pickAttachments,
  revokeAttachment,
  type Attachment,
  type AttachmentReadCapacity,
} from "../../sessions/public/attachments";

export type WorkFileControl = {
  value?: readonly Attachment[];
  onChange: (files: Attachment[]) => void;
  reading: boolean;
  onReading: (reading: boolean) => void;
  disabledReason?: string;
};

function WorkChips({
  files,
  onChange,
}: Pick<WorkFileControl, "onChange"> & { files: readonly Attachment[] }) {
  return (
    <div className="flex min-w-0 flex-wrap gap-1 px-1 pt-1">
      {files.map((file) => (
        <AttachmentChip
          key={file.id}
          attachment={file}
          draft={{ projectRoot: "" }}
          onRemove={() => onChange(files.filter((item) => item.id !== file.id))}
        />
      ))}
    </div>
  );
}

/** Read on the user's computer. Only the submit path knows which Host will own the files. */
export function useWorkPromptFiles(
  control: WorkFileControl | undefined,
  disabled?: boolean,
  pickerLabel?: string,
) {
  const frame = useRef<HTMLDivElement>(null);
  const [error, setError] = useState("");
  const active = useRef(false);
  const [loading, setLoading] = useState(false);
  const dragging = useRef(false);
  const files = control?.value ?? [];
  const blocked =
    control?.disabledReason ??
    (disabled || control?.reading
      ? t("Wait for the current action to finish.")
      : files.length >= MAX_ATTACHMENTS
        ? t("You can attach up to {p0} files.", { p0: MAX_ATTACHMENTS })
        : undefined);
  const latest = useRef(control);
  latest.current = control;
  const read = async (load: (capacity: AttachmentReadCapacity) => Promise<Attachment[]>) => {
    if (!control || active.current) return;
    if (blocked) {
      setError(blocked);
      return;
    }
    active.current = true;
    setLoading(true);
    control.onReading(true);
    setError("");
    const capacity = beginAttachmentRead(() => latest.current?.value ?? [], new Set());
    try {
      const incoming = await load(capacity);
      // Previews in retained drafts use the embedded image or its persisted path.
      for (const file of incoming) revokeAttachment(file);
      if (!frame.current || !latest.current) return;
      const usable = incoming
        .filter((file) => !isAttachmentFolder(file))
        .map(({ previewUrl: _previewUrl, ...file }) => file);
      if (usable.length)
        latest.current.onChange(mergeAttachments([...(latest.current.value ?? [])], usable));
      if (usable.length !== incoming.length) setError(t("The file could not be attached."));
      else if (capacity.notice()) setError(capacity.notice()!);
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      capacity.finish();
      active.current = false;
      setLoading(false);
      control.onReading(false);
    }
  };
  const addFiles = (items: File[]) =>
    read((capacity) =>
      attachmentsFromFiles(items, {
        capacity,
        persistBlobs: isTauri(),
        onSkipped: () => setError(t("The selected file list is too large to attach.")),
      }),
    );
  const stop = () => {
    if (dragging.current) endExternalDrop();
    dragging.current = false;
  };
  const hover = (pointer: ExternalDropPointer) => {
    dragging.current = true;
    showExternalDrop(
      frame.current,
      blocked
        ? { kind: "blocked", reason: blocked }
        : { kind: "accept", label: t("Drop files to attach") },
      pointer,
    );
  };
  const onNative = useRef({ read, hover });
  onNative.current = { read, hover };
  const enabled = Boolean(control);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Subscribes to webview drops while an attachment target is visible.
  useEffect(() => {
    if (!enabled || !isTauri()) return;
    let disposed = false;
    let off: (() => void) | undefined;
    void getCurrentWebview()
      .onDragDropEvent(({ payload }) => {
        if (disposed) return;
        if (payload.type === "leave") return stop();
        const point = nativeDropPointer(payload.position, { clientX: -1, clientY: -1 });
        if (!frame.current?.contains(document.elementFromPoint(point.clientX, point.clientY)))
          return stop();
        if (payload.type !== "drop") return onNative.current.hover(point);
        stop();
        void onNative.current.read((capacity) => attachmentsFromPaths(payload.paths, capacity));
      })
      .then((release) => {
        if (disposed) release();
        else off = release;
      })
      .catch((reason) => console.warn("Workflow file drop unavailable", reason));
    return () => {
      disposed = true;
      off?.();
      stop();
    };
  }, [enabled]);
  if (!control) return;
  return {
    frameProps: {
      ref: frame,
      onPasteCapture(event: ClipboardEvent<HTMLDivElement>) {
        const items = filesFromClipboard(event.clipboardData);
        if (!items.length && (event.clipboardData.getData("text/plain") || !isTauri())) return;
        event.preventDefault();
        event.stopPropagation();
        if (items.length) void addFiles(items);
        else
          void read(async (capacity) => {
            const result = await nativeClipboardAttachments("", capacity);
            if (result.warning) setError(result.warning);
            return result.files;
          });
      },
      onDragOver(event: DragEvent<HTMLDivElement>) {
        if (!event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        event.stopPropagation();
        hover(event);
      },
      onDragLeave: stop,
      onDrop(event: DragEvent<HTMLDivElement>) {
        stop();
        if (!event.dataTransfer.files.length) return;
        event.preventDefault();
        event.stopPropagation();
        void addFiles(Array.from(event.dataTransfer.files));
      },
    },
    header: (
      <>
        {files.length ? (
          <WorkChips
            files={files}
            onChange={(next) => {
              setError("");
              control.onChange(next);
            }}
          />
        ) : null}
        {error ? <InlineError details={error} /> : null}
      </>
    ),
    button: (
      <Button
        variant="ghost"
        type="button"
        size="sm"
        iconOnly={!pickerLabel}
        label={pickerLabel ?? t("Attach files")}
        tooltip={pickerLabel ? undefined : t("Attach files")}
        disabled={Boolean(blocked)}
        disabledReason={blocked}
        loading={loading}
        onClick={() => read((capacity) => pickAttachments(undefined, capacity))}
      >
        <FilePlus className="icon-sm" />
        {pickerLabel}
      </Button>
    ),
  };
}
