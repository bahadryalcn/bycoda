import { useEffect, useRef, type RefObject } from "react";
import { getCurrentWebview, type DragDropEvent } from "@tauri-apps/api/webview";
import { t } from "../../../shared/i18n";
import { retainAsyncSubscription } from "../../../shared/lib/asyncSubscription";
import {
  EXPLORER_FILE_POINTER_DRAG_EVENT,
  type ExplorerFilePointerDragDetail,
} from "../../../shared/lib/drag";
import {
  droppedFileCount,
  endExternalDrop,
  showExternalDrop,
} from "../../../shared/lib/externalDrop";
import { dragPointToClient } from "../../../shared/lib/dragPoint";
import {
  attachmentsFromFiles,
  attachmentsFromPaths,
  filesFromClipboard,
  type SkippedAttachment,
} from "../model/attachments";
import { attachmentDropVerdict, type AttachmentDropBlock } from "../model/attachmentDrop";
import type { Attachment } from "../model/session";
import type { AttachmentReadCapacity } from "../model/attachmentReadCapacity";
import { hasFiles } from "./composerTextareaEdit";
import type { AttachmentSink } from "./useComposerAttachments";

const nativeDropTargets = new Set<(event: DragDropEvent) => void>();
let stopNativeDrops: (() => void) | undefined;
let visibleComposerHint: (() => void) | undefined;

function listenForNativeDrops(target: (event: DragDropEvent) => void) {
  nativeDropTargets.add(target);
  if (!stopNativeDrops) {
    const stop: () => void = retainAsyncSubscription(
      Promise.resolve().then(() =>
        getCurrentWebview().onDragDropEvent(({ payload }) => {
          if (stopNativeDrops === stop) {
            for (const receive of nativeDropTargets) receive(payload);
          }
        }),
      ),
      (error) => {
        if (stopNativeDrops === stop) stopNativeDrops = undefined;
        console.warn("Composer operation failed", error);
      },
    );
    stopNativeDrops = stop;
  }
  return () => {
    nativeDropTargets.delete(target);
    if (nativeDropTargets.size) return;
    // Panel switches replace the target within one commit. Release after its effects settle.
    queueMicrotask(() => {
      if (nativeDropTargets.size) return;
      stopNativeDrops?.();
      stopNativeDrops = undefined;
    });
  };
}

type Options = {
  enabled: boolean;
  disabled: boolean;
  attachmentsSupported: boolean;
  paneDrop?: boolean;
  boxRef: RefObject<HTMLElement | null>;
  sinkRef: RefObject<AttachmentSink>;
  /** The draft's current attachments, so the badge can say how many will fit. */
  attachmentsRef?: RefObject<readonly unknown[]>;
  persistBlobs?: boolean;
  readDroppedAttachments: (
    read: (
      onSkipped: (skipped: SkippedAttachment[]) => void,
      capacity?: AttachmentReadCapacity,
    ) => Promise<Attachment[]>,
  ) => void;
  setPasteError: (value: string | null) => void;
};

/**
 * DOM, Explorer and native file drops share one target. Embedded forms keep
 * their own box, while the main draft can claim the surrounding chat pane.
 */
export function useComposerFileDrop({
  enabled,
  disabled,
  attachmentsSupported,
  paneDrop,
  boxRef,
  sinkRef,
  attachmentsRef,
  persistBlobs,
  readDroppedAttachments,
  setPasteError,
}: Options): void {
  const hideRef = useRef<(() => void) | null>(null);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Register DOM and native drop targets only while this composer accepts input.
  useEffect(() => {
    // A disabled composer is not a drop target at all: no mark, no badge, no native listener.
    if (!enabled || disabled) return;
    const box = boxRef.current;
    if (!box) return;
    const pane = paneDrop ? box.closest<HTMLElement>("[data-session-drop]") : null;
    const root = pane ?? box;
    // Keep the workspace's native file opener from opening the same file in an editor.
    if (pane) pane.dataset.externalDropOwner = "chat";
    const owns = (target: Element) => {
      if (!root.contains(target) || target.closest("[inert]")) return false;
      if (!pane || box.contains(target)) return true;
      return (
        target.closest(
          "[data-external-drop-owner], [data-session-drop], [data-composer-box], [data-question-form], [role=dialog], .cm-editor, .bycoda-terminal",
        ) === pane
      );
    };
    let nativeDropAt = 0;
    let nativeCount = 0;

    const hide = () => {
      if (visibleComposerHint !== hide) return;
      visibleComposerHint = undefined;
      endExternalDrop();
    };
    hideRef.current = hide;

    const blockedBy = (explorer: boolean): AttachmentDropBlock | null => {
      const sink = sinkRef.current;
      if (!sink.attachmentsSupported) return "unsupported";
      if (explorer && sink.remote) return "remote";
      return null;
    };
    const show = (
      count: number,
      explorer: boolean,
      pointer: { clientX: number; clientY: number },
    ) => {
      visibleComposerHint = hide;
      showExternalDrop(
        root,
        attachmentDropVerdict(count, attachmentsRef?.current.length ?? 0, blockedBy(explorer)),
        pointer,
        pane,
      );
    };

    const overTarget = (x: number, y: number) => {
      if (root.closest("[inert]")) return false;
      const rect = root.getBoundingClientRect();
      if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) return false;
      if (typeof document.elementFromPoint === "function") {
        const top = document.elementFromPoint(x, y);
        if (top && !owns(top)) return false;
      }
      return true;
    };

    const onDragOver = (event: DragEvent) => {
      const data = event.dataTransfer;
      if (!hasFiles(data)) return;
      if (!(event.target instanceof Element) || !owns(event.target)) return;
      event.preventDefault();
      data.dropEffect = blockedBy(false) ? "none" : "copy";
      show(droppedFileCount(data), false, event);
    };
    const onDragLeave = (event: DragEvent) => {
      const next = event.relatedTarget;
      if (next instanceof Element && owns(next)) return;
      hide();
    };
    const onDrop = (event: DragEvent) => {
      const data = event.dataTransfer;
      if (!hasFiles(data)) return;
      if (!(event.target instanceof Element) || !owns(event.target)) return;
      event.preventDefault();
      hide();
      if (blockedBy(false)) return;
      if (Date.now() - nativeDropAt < 250) return;
      const files = filesFromClipboard(data);
      if (files.length === 0) return;
      readDroppedAttachments((onSkipped, capacity) =>
        attachmentsFromFiles(files, { persistBlobs, onSkipped, capacity }),
      );
    };

    const onExplorerFilePointerDrag = (event: Event) => {
      const detail = (event as CustomEvent<ExplorerFilePointerDragDetail>).detail;
      if (!detail || detail.type === "end") {
        hide();
        return;
      }
      const over = overTarget(detail.x, detail.y);
      if (detail.type === "move") {
        if (!over) hide();
        else
          show((detail.paths ?? [detail.path]).length, true, {
            clientX: detail.x,
            clientY: detail.y,
          });
        return;
      }
      hide();
      if (!over || blockedBy(true)) return;
      readDroppedAttachments((_onSkipped, capacity) =>
        attachmentsFromPaths(detail.paths ?? [detail.path], capacity),
      );
    };

    // Escape and losing the window end the gesture without a drop or a leave.
    const onEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") hide();
    };

    root.addEventListener("dragover", onDragOver);
    root.addEventListener("dragleave", onDragLeave);
    root.addEventListener("drop", onDrop);
    window.addEventListener(EXPLORER_FILE_POINTER_DRAG_EVENT, onExplorerFilePointerDrag);
    window.addEventListener("keydown", onEscape);
    window.addEventListener("blur", hide);
    window.addEventListener("dragend", hide);

    const unlisten = listenForNativeDrops((event) => {
      if (event.type === "leave") {
        nativeCount = 0;
        hide();
        return;
      }
      const { x, y } = event.position;
      const point = dragPointToClient(x, y);
      const over = overTarget(point.x, point.y);
      if (event.type === "enter" || event.type === "over") {
        if (event.type === "enter") nativeCount = event.paths.length;
        if (!over) hide();
        else show(nativeCount, false, { clientX: point.x, clientY: point.y });
        return;
      }
      if (event.type !== "drop") return;
      nativeCount = 0;
      hide();
      if (!over || blockedBy(false)) return;
      if (event.paths.length === 0) {
        setPasteError(
          t("This drag did not provide a file. Save the image, then drag the saved file here."),
        );
        return;
      }
      nativeDropAt = Date.now();
      const paths = event.paths;
      readDroppedAttachments((_onSkipped, capacity) => attachmentsFromPaths(paths, capacity));
    });

    return () => {
      hide();
      if (hideRef.current === hide) hideRef.current = null;
      if (pane) delete pane.dataset.externalDropOwner;
      root.removeEventListener("dragover", onDragOver);
      root.removeEventListener("dragleave", onDragLeave);
      root.removeEventListener("drop", onDrop);
      window.removeEventListener(EXPLORER_FILE_POINTER_DRAG_EVENT, onExplorerFilePointerDrag);
      window.removeEventListener("keydown", onEscape);
      window.removeEventListener("blur", hide);
      window.removeEventListener("dragend", hide);
      unlisten();
    };
  }, [
    attachmentsRef,
    boxRef,
    disabled,
    enabled,
    paneDrop,
    persistBlobs,
    readDroppedAttachments,
    setPasteError,
    sinkRef,
  ]);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Clear the external drop badge when its provider capability changes.
  useEffect(() => {
    hideRef.current?.();
  }, [attachmentsSupported]);
}
