import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
  type RefObject,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import {
  attachPastedImages,
  type AttachedPastedImages,
  attachmentsFromFiles,
  attachmentsFromPaths,
  beginAttachmentRead,
  type AttachmentReadCapacity,
  capturePastedTextAttachment,
  filesFromClipboard,
  MAX_ATTACHMENTS,
  MAX_EMBED_BYTES,
  mergeAttachments,
  pastedImageText,
  pasteNeedsRead,
  pastedTextFiles,
  pasteLimitNotice,
  type PastedImageText,
  pickAttachments,
  placePastedText,
  retainAttachmentPickerSelection,
  revokeAttachment,
  releasePastedImages,
  settlePastedImages,
} from "../../sessions/public/attachments";
import {
  attachmentDropVerdict,
  type AttachmentDropBlock,
} from "../../sessions/model/attachmentDrop";
import { collectSkippedAttachments } from "../../sessions/model/attachmentSkips";
import { insertAtSelection, isStandaloneDraftReference } from "../../sessions/model/attachmentTokens";
import { editDraftText } from "../../sessions/model/attachmentDraftEdit";
import { selectedComposerAttachments } from "../../sessions/public/composerMentions";
import { t } from "../../../shared/i18n";
import { harnessSupportsAttachments, type Attachment } from "../../sessions/model/session";
import {
  clipboardTextWithAttachments,
  copyMessage,
  isFileReferenceText,
  messageFromClipboard,
  readClipboardFilePaths,
  readClipboardImage,
} from "../../../platform/tauri/clipboard";
import { captureNotice, type QuickNotice } from "../model/screenCaptureAccess";
import {
  AttachmentFailureError,
  selectionExceedsCapacity,
} from "../../sessions/public/attachmentFailure";
import { storeQuickAttachments } from "../model/quickAttachments";
import type { QuickComposerOwner, QuickPreparation } from "../model/quickComposerClosure";
import {
  captureDraft,
  dropPastedText,
  insertRestoredText,
  type CapturedDraft,
} from "../../../shared/lib/draftRestore";
import {
  droppedFileCount,
  nativeDropPointer,
  pointerInside,
  type ExternalDropPointer,
} from "../../../shared/lib/externalDrop";
import { useExternalDropFeedback } from "../../../shared/hooks/useExternalDropFeedback";
import { useStableCallback } from "../../../shared/hooks/useStableCallback";
import { errorText } from "../../../shared/lib/errors";

type QuickHistoryVersion = CapturedDraft & { attachments: Attachment[] };

async function releaseCaptures(files: Attachment[]) {
  const paths = files.flatMap((file) => (file.path ? [file.path] : []));
  if (paths.length) await invoke("quick_composer_release_capture", { paths });
}
function localPreparation(): QuickPreparation {
  const values = new Map<string, unknown>();
  const captured = new Map<string, Promise<unknown>>();
  return {
    apply: (operation) => operation(),
    fail: (error) => {
      throw error;
    },
    async stage(key, operation) {
      if (values.has(key)) return values.get(key) as never;
      const value = await operation();
      values.set(key, value);
      return value;
    },
    once(key, operation) {
      if (!captured.has(key)) captured.set(key, operation());
      return captured.get(key) as never;
    },
  };
}

export function useQuickAttachments(
  supported: boolean,
  showError: (notice: QuickNotice | null) => void,
  onAdded?: (added: Attachment[], previous: Attachment[]) => void,
  owner?: QuickComposerOwner,
  /** The element that receives drops; it carries the shared drop mark. */
  dropTarget?: RefObject<HTMLElement | null>,
  promptField?: RefObject<HTMLTextAreaElement | null>,
) {
  const [files, setFiles] = useState<Attachment[]>(() => owner?.draft().attachments ?? []);
  const [loading, setLoading] = useState(false);
  const filesRef = useRef(files);
  const history = useRef<
    { intent: string | undefined; before: QuickHistoryVersion; after: QuickHistoryVersion }[]
  >([]);
  const queueRef = useRef(
    owner?.queue ?? { tail: Promise.resolve(), pending: 0, screenshot: false },
  );
  const alive = useRef(true);
  // What the last read said, so a paste can add to it instead of replacing it.
  const said = useRef<QuickNotice | null>(null);
  const onError = useStableCallback((notice: QuickNotice | null) => {
    said.current = notice;
    showError(notice);
  });
  const nativeDropAt = useRef(0);
  const { show: showFeedback, hide: hideDrop } = useExternalDropFeedback();
  const supportedRef = useRef(supported);
  const onAddedRef = useRef(onAdded);
  useLayoutEffect(() => {
    supportedRef.current = supported;
    onAddedRef.current = onAdded;
  }, [supported, onAdded]);
  const currentFiles = () => owner?.draft().attachments ?? filesRef.current;
  const withPathCapacity = useStableCallback(
    async (read: (capacity: AttachmentReadCapacity) => Promise<Attachment[]>) => {
      const capacity = beginAttachmentRead(currentFiles, new Set());
      const files = await read(capacity);
      const message = capacity.notice();
      if (message && alive.current) onError({ title: message });
      return files;
    },
  );
  const updateFiles = (next: Attachment[]) => {
    filesRef.current = next;
    if (owner) owner.update((draft) => ({ ...draft, attachments: next }));
    if (alive.current) setFiles(next);
  };
  const record = (before: QuickHistoryVersion | null) => {
    if (!before) return;
    const after = captureDraft(before.field);
    if (!after || before.value === after.value) return;
    history.current = [
      { intent: owner?.intentId, before, after: { ...after, attachments: currentFiles() } },
      ...history.current.filter((item) => item.intent === owner?.intentId),
    ].slice(0, 12);
  };
  const applyVersion = ({ field, value, start, end, attachments }: QuickHistoryVersion) => {
    updateFiles(attachments);
    field.value = value;
    field.setSelectionRange(start, end);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const historyKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((!event.ctrlKey && !event.metaKey) || event.altKey || !/^[zy]$/i.test(event.key))
      return false;
    const undo = event.key.toLowerCase() === "z" && !event.shiftKey;
    const text = event.currentTarget.value;
    const present = currentFiles();
    const entry = history.current.find(({ intent, before, after }) => {
      const from = undo ? after : before;
      return (
        intent === owner?.intentId &&
        from.field === event.currentTarget &&
        from.value === text &&
        from.attachments.length === present.length &&
        from.attachments.every(({ id }, index) => id === present[index].id)
      );
    });
    if (!entry) return false;
    event.preventDefault();
    applyVersion(undo ? entry.before : entry.after);
    return true;
  };
  const copySelection = (event: ClipboardEvent<HTMLTextAreaElement>, cut: boolean) => {
    const captured = captureDraft(event.currentTarget);
    const attachments = currentFiles();
    if (!captured) return;
    const { value, start, end, field } = captured;
    const intent = owner?.intentId;
    const selected = selectedComposerAttachments(value, start, end, attachments);
    if (!selected) return;
    event.preventDefault();
    if (!canMutate()) return;
    void copyMessage(selected.text, selected.selected)
      .then(() => {
        if (
          !cut ||
          !field.isConnected ||
          intent !== owner?.intentId ||
          !canMutate() ||
          currentFiles() !== attachments ||
          field.value !== value ||
          field.selectionStart !== start ||
          field.selectionEnd !== end
        )
          return;
        const edit = editDraftText(
          { text: value, attachments },
          value.slice(0, selected.start) + value.slice(selected.end),
          selected.start,
        );
        const before = { ...captured, attachments };
        applyVersion({
          field,
          value: edit.draft.text,
          start: edit.caret,
          end: edit.caret,
          attachments: edit.draft.attachments,
        });
        record(before);
      })
      .catch((error: unknown) => {
        if (canMutate())
          onError({ title: t("Could not copy the selection."), message: errorText(error) });
      });
  };

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      // The actual QuickComposer window owner retains raw draft/captures and
      // admitted jobs across view unmount/HMR. A view is not Native destruction.
      if (!owner) {
        filesRef.current.forEach(revokeAttachment);
        void releaseCaptures(filesRef.current).catch(() => {});
      }
    };
  }, [owner]);

  const canMutate = () => !owner || owner.canMutate();
  const isSupported = useCallback(
    () =>
      owner
        ? harnessSupportsAttachments(owner.draft().choice.harness) && !owner.launching
        : supportedRef.current,
    [owner],
  );
  const canCollect = useCallback(
    () => isSupported() && queueRef.current.pending === 0 && (!owner || owner.canMutate()),
    [owner, isSupported],
  );

  const collect = useCallback(
    (
      read: (accepted: QuickPreparation) => Promise<Attachment[]>,
      captureEarly = false,
      /** Wait behind a pending read instead of dropping this one; for pastes that already hold their files. */
      queued = false,
      restorePaste?: (additions: Attachment[], attachments: Attachment[]) => boolean,
      paste?: {
        /** False once the text this file belongs to is gone or back in the prompt. */
        wanted: (file: Attachment) => boolean;
        /** Runs once, however the read ends, after its error is shown. */
        finish: () => void;
        before?: (current: CapturedDraft) => CapturedDraft;
      },
    ): Promise<void> => {
      const queue = queueRef.current;
      if (
        !isSupported() ||
        (owner && !owner.canMutate()) ||
        (!captureEarly && !queued && queue.pending > 0) ||
        (captureEarly && queue.screenshot)
      ) {
        paste?.finish();
        return Promise.resolve();
      }
      if (captureEarly) queue.screenshot = true;
      const previous = queue.tail;
      queue.pending++;
      owner?.touch();
      if (alive.current) {
        setLoading(true);
        onError(null);
      }
      let incoming: Attachment[] = [];
      const operation = async (accepted: QuickPreparation) => {
        // Capture the queued clipboard NOW, after its own admission. Observe a
        // rejection immediately even while an earlier spill is still pending.
        const early = captureEarly
          ? read(accepted).then(
              (value) => ({ value }),
              (error: unknown) => ({ error }),
            )
          : undefined;
        await previous;
        incoming = await accepted.stage("incoming", async () => {
          if (!early) return read(accepted);
          const result = await early;
          if ("error" in result) throw result.error;
          return result.value;
        });
        if ((!alive.current && !owner) || !isSupported()) {
          if (owner)
            throw new AttachmentFailureError(
              "provider-changed",
              "The attachment's provider changed; its accepted selection is retained.",
            );
          incoming.forEach(revokeAttachment);
          return;
        }
        const selected = await accepted.stage("accepted", async () => {
          const before = currentFiles();
          const picked: Attachment[] = [];
          for (const file of incoming) {
            if (
              before.length + picked.length >= MAX_ATTACHMENTS ||
              [...before, ...picked].some(
                (item) => item.id === file.id || (item.path && item.path === file.path),
              )
            ) {
              revokeAttachment(file);
              continue;
            }
            picked.push(file);
          }
          if (
            incoming.length > picked.length &&
            before.length + picked.length >= MAX_ATTACHMENTS &&
            alive.current
          )
            onError({ title: t("You can attach up to {p0} files.", { p0: MAX_ATTACHMENTS }) });
          return picked;
        });
        const stored = await accepted.stage("stored", () =>
          storeQuickAttachments(selected, accepted.stage),
        );
        if ((!alive.current && !owner) || !isSupported()) {
          if (owner)
            throw new AttachmentFailureError(
              "provider-changed",
              "The attachment's provider changed; its accepted bytes are retained.",
            );
          stored.forEach(revokeAttachment);
          return;
        }
        accepted.apply(() => {
          const before = currentFiles();
          const draftBefore = captureDraft(promptField?.current ?? null);
          // The window owner can retry this after the paste was already put back as text.
          const unwanted = stored.filter((file) => paste && !paste.wanted(file));
          unwanted.forEach(revokeAttachment);
          const additions = stored.filter(
            (file) =>
              !unwanted.includes(file) &&
              !before.some((item) => item.id === file.id || (item.path && item.path === file.path)),
          );
          const attachments = [...before, ...additions];
          updateFiles(attachments);
          if (additions.length && !restorePaste?.(additions, attachments))
            onAddedRef.current?.(additions, before);
          if (additions.length && draftBefore) {
            const original = paste?.before?.(draftBefore) ?? draftBefore;
            record({ ...original, attachments: before });
          }
        });
      };
      const actual = owner ? owner.prepare(operation) : operation(localPreparation());
      const settled = actual.then(
        () => paste?.finish(),
        (reason: unknown) => {
          if (!owner) incoming.forEach(revokeAttachment);
          if (alive.current) onError(captureNotice(reason));
          paste?.finish();
        },
      );
      queue.tail = settled;
      void settled.then(() => {
        queue.pending--;
        if (captureEarly) queue.screenshot = false;
        owner?.touch();
        if (alive.current) setLoading(queue.pending > 0);
      });
      return settled;
    },
    [owner, isSupported, onError],
  );

  // One mark on the composer frame and one badge: "Attach N files", or why the drop is refused.
  const dropBlock = (): AttachmentDropBlock | null => {
    if (owner?.launching) return "unavailable";
    if (!isSupported()) return "unsupported";
    if (owner && !owner.canMutate()) return "unavailable";
    return queueRef.current.pending > 0 ? "reading" : null;
  };
  const showDrop = (
    count: number,
    pointer: ExternalDropPointer | { position?: { x: number; y: number } },
  ) => {
    const target = dropTarget?.current ?? null;
    showFeedback(
      target,
      attachmentDropVerdict(
        count,
        (owner?.draft().attachments ?? filesRef.current).length,
        dropBlock(),
      ),
      "clientX" in pointer ? pointer : nativeDropPointer(pointer.position, pointerInside(target)),
    );
  };
  // The native listener outlives renders; it reads the latest verdict through this ref.
  const showDropRef = useRef(showDrop);
  useLayoutEffect(() => {
    showDropRef.current = showDrop;
  });

  useEffect(() => {
    let disposed = false;
    let stop: (() => void) | undefined;
    let nativeCount = 0;
    void getCurrentWebview()
      .onDragDropEvent(({ payload }) => {
        if (payload.type === "leave") {
          nativeCount = 0;
          hideDrop();
          return;
        }
        if (payload.type === "drop") {
          nativeCount = 0;
          hideDrop();
          nativeDropAt.current = Date.now();
          const paths = [...payload.paths];
          void collect(() => withPathCapacity((capacity) => attachmentsFromPaths(paths, capacity)));
        } else {
          if (payload.type === "enter") nativeCount = payload.paths?.length ?? 0;
          showDropRef.current(nativeCount, { position: payload.position });
        }
      })
      .then((unlisten) => {
        if (disposed) unlisten();
        else stop = unlisten;
      })
      .catch(() => {});
    return () => {
      disposed = true;
      stop?.();
    };
  }, [collect, hideDrop, withPathCapacity]);

  const readFiles = async (selected: File[], accepted: QuickPreparation, overflow = false) => {
    const skips = collectSkippedAttachments();
    const incoming: Attachment[] = [];
    let start = 0;
    while (start < selected.length) {
      const room = MAX_ATTACHMENTS - mergeAttachments(currentFiles(), incoming).length;
      if (room === 0) break;
      // A skipped or duplicate file leaves a slot for the next wave. Durable stage
      // keys keep the original input index when the window owner retries this job.
      const batch = selected.slice(start, start + room);
      const results = await Promise.allSettled(
        batch.map((file, index) =>
          accepted.stage(`file:${start + index}`, () =>
            attachmentsFromFiles([file], { onSkipped: skips.onSkipped }),
          ),
        ),
      );
      const failed = results.find((result) => result.status === "rejected");
      if (failed?.status === "rejected") throw failed.reason;
      for (const result of results)
        if (result.status === "fulfilled") incoming.push(...result.value);
      start += batch.length;
    }
    const message = [
      overflow || start < selected.length
        ? t("You can attach up to {p0} files.", { p0: MAX_ATTACHMENTS })
        : null,
      skips.notice(),
    ]
      .filter(Boolean)
      .join(" ");
    if (message && alive.current) onError({ title: message });
    return incoming;
  };
  const clipboard = async (text: string, accepted: QuickPreparation, previous?: Promise<void>) => {
    const paths = await accepted.once("clipboard-paths", async () => {
      const selected = await readClipboardFilePaths();
      if (selectionExceedsCapacity(selected))
        throw new AttachmentFailureError(
          "selection-too-large",
          "The clipboard selection exceeds retained attachment capacity.",
        );
      return Object.freeze([...selected]);
    });
    if (paths.length) {
      await previous;
      const chosen = paths.slice(0, MAX_ATTACHMENTS);
      const capacity = beginAttachmentRead(currentFiles, new Set());
      const files = await attachmentsFromPaths(chosen, capacity);
      const limit = capacity.notice();
      if (!files.length && !limit)
        throw new Error(t("Nothing to attach. The file may have been moved, renamed, or deleted."));
      return {
        files,
        ...(chosen.length < paths.length
          ? {
              warning: t("Attached {p0} of {p1} copied files. A turn carries up to {p2}.", {
                p0: files.length,
                p1: paths.length,
                p2: MAX_ATTACHMENTS,
              }),
            }
          : limit
            ? { warning: limit }
            : {}),
      };
    }
    if (text) return { files: [] };
    if (currentFiles().length >= MAX_ATTACHMENTS)
      return { files: [], warning: t("You can attach up to {p0} files.", { p0: MAX_ATTACHMENTS }) };
    const file = await accepted.once("clipboard-image", async () => {
      const selected = await readClipboardImage();
      if (selected && selected.size > MAX_EMBED_BYTES)
        throw new AttachmentFailureError(
          "image-too-large",
          "The clipboard image exceeds retained attachment capacity.",
        );
      return selected;
    });
    await previous;
    return { files: file ? await readFiles([file], accepted) : [] };
  };
  /** Adds to what the read already said, so neither its reason nor the notice is lost. */
  const addNotice = (notice: string | null) => {
    if (!notice || !alive.current) return;
    const current = said.current;
    if (current?.title.includes(notice)) return;
    onError({ ...current, title: current ? `${current.title} ${notice}` : notice });
  };
  /** The text lands at once; each attached image then takes its marker's place. */
  const pasteImages = (landing: CapturedDraft, paste: PastedImageText) => {
    const { field } = landing;
    // The browser's own insertion keeps the paste in the field's undo history.
    if (
      field.ownerDocument.activeElement !== field ||
      !field.ownerDocument.execCommand?.("insertText", false, paste.text)
    )
      insertRestoredText(landing, paste.text);
    const pending = field.value;
    // The window owner keeps the prompt when this view is gone.
    const currentText = () =>
      field.isConnected ? field.value : (owner?.draft().prompt ?? field.value);
    const caretAt = (value: string) =>
      field.isConnected ? (field.selectionStart ?? value.length) : value.length;
    const changeText = (value: string, next: { text: string; caret: number }) => {
      if (next.text === value) return;
      if (field.isConnected) {
        insertRestoredText({ field, value, start: 0, end: value.length }, next.text);
        field.setSelectionRange(next.caret, next.caret);
      } else owner?.update((draft) => ({ ...draft, prompt: next.text }));
    };
    const finish = () => {
      if (canMutate()) {
        const value = currentText();
        const settled = settlePastedImages(paste, value, caretAt(value));
        changeText(value, settled);
        addNotice(settled.notice);
      }
      releasePastedImages(paste);
    };
    if (!pasteNeedsRead(paste) || (!supported && !paste.longText)) {
      onError(null);
      finish();
      return;
    }
    if (!isSupported()) {
      // Nothing can be attached, but a large paste still gets its markers.
      onError(null);
      attachPastedImages(paste, currentText, null)
        .then(finish)
        .catch((error: unknown) => {
          releasePastedImages(paste);
          onError(captureNotice(error));
        });
      return;
    }
    let pastedImages: AttachedPastedImages | undefined;
    void collect(
      async () => {
        const capacity = beginAttachmentRead(currentFiles, new Set());
        pastedImages = await attachPastedImages(paste, currentText, capacity);
        addNotice(capacity.notice());
        return pastedImages.files;
      },
      false,
      true,
      (_additions, attachments) => {
        const value = currentText();
        const placed = pastedImages?.place(value, caretAt(value), attachments);
        if (!placed) return false;
        changeText(value, placed);
        return true;
      },
      {
        wanted: (file) => pastedImages?.wanted(file, currentText()) ?? true,
        finish,
        before: (current) => current.value === pending ? landing : current,
      },
    );
  };
  const onPaste = (event: ClipboardEvent) => {
    if (!canMutate()) {
      event.preventDefault();
      return;
    }
    const message = messageFromClipboard(event.clipboardData);
    const target = captureDraft(event.target);
    const full = currentFiles().length >= MAX_ATTACHMENTS;
    const tooLong =
      target &&
      pasteLimitNotice(
        event.clipboardData,
        target,
        pastedTextFiles(isSupported(), full),
        message?.text,
      );
    if (tooLong) {
      event.preventDefault();
      onError({ title: tooLong });
      return;
    }
    const landing = message ? null : captureDraft(event.target);
    const withImages =
      landing &&
      pastedImageText(
        event.clipboardData,
        landing,
        isSupported() && currentFiles().length < MAX_ATTACHMENTS,
      );
    if (withImages) {
      event.preventDefault();
      pasteImages(landing, withImages);
      return;
    }
    const pasted = message?.files ?? filesFromClipboard(event.clipboardData);
    if (pasted.length) {
      if (!supported) return;
      event.preventDefault();
      const captured = message ? captureDraft(event.target) : null;
      if (captured && message?.text) insertRestoredText(captured, message.text);
      const pasteEnd = captured ? captured.start + (message?.text.length ?? 0) : 0;
      const expected = captured?.field.value;
      const selected = pasted.slice(0, MAX_ATTACHMENTS);
      const overflow = selected.length < pasted.length;
      void collect(
        (accepted) => readFiles(selected, accepted, overflow),
        false,
        true,
        (additions, attachments) => {
          if (!message || !captured || !captured.field.isConnected) return false;
          if (captured.field.value !== expected) return false;
          const restored = clipboardTextWithAttachments(message, additions, attachments);
          if (restored === undefined) return false;
          const range = { start: captured.start, end: message.text ? pasteEnd : captured.end };
          if (restored.endsWith("]")) {
            const edit = insertAtSelection(captured.field.value, range, restored, true);
            applyVersion({
              field: captured.field,
              value: edit.text,
              start: edit.caret,
              end: edit.caret,
              attachments,
            });
          } else insertRestoredText({ ...captured, value: captured.field.value, ...range }, restored);
          return true;
        },
      );
      return;
    }
    const text = event.clipboardData.getData("text/plain");
    if (target && isStandaloneDraftReference(text, currentFiles())) {
      event.preventDefault();
      const { value, start, end, field } = target;
      const edit = insertAtSelection(value, { start, end }, text, true);
      const attachments = currentFiles();
      const next = editDraftText({ text: value, attachments }, edit.text, edit.caret);
      applyVersion({
        field,
        value: next.draft.text,
        start: next.caret,
        end: next.caret,
        attachments: next.draft.attachments,
      });
      record({ ...target, attachments });
      return;
    }
    if (!supported) return;
    const paste =
      !message && !isFileReferenceText(text)
        ? capturePastedTextAttachment(event.target, text)
        : undefined;
    if (paste) {
      event.preventDefault();
      const field = paste.field;
      let done = false;
      /** Puts in the file's reference, or the text itself when there is no file. */
      const place = (file: Attachment | undefined, attachments: Attachment[]) => {
        done = true;
        if (field.isConnected) {
          const { value } = field;
          const range = paste.range(value);
          const edit = placePastedText(paste, value, file, attachments);
          insertRestoredText({ field, value, ...range }, edit.text.slice(range.start, edit.caret));
        } else if (!file) {
          // The window owner keeps the prompt when this view is gone.
          owner?.update((draft) => ({
            ...draft,
            prompt: placePastedText(paste, draft.prompt, undefined, []).text,
          }));
        }
      };
      void collect(
        (accepted) => readFiles([paste.file], accepted),
        false,
        true,
        (additions, attachments) => {
          place(additions[0], attachments);
          return true;
        },
        {
          wanted: () => !done,
          finish: () => {
            if (done || !canMutate()) return;
            place(undefined, currentFiles());
            addNotice(
              t("The pasted text could not be saved as a file, so it stays in the message."),
            );
          },
        },
      );
      return;
    }
    if (text && !isFileReferenceText(text)) return;
    if (!canCollect()) {
      if (!text) {
        event.preventDefault();
        const previous = queueRef.current.tail;
        void collect(async (accepted) => {
          const result = await clipboard("", accepted, previous);
          if (result.warning && alive.current) onError({ title: result.warning });
          return result.files;
        }, true);
      }
      return;
    }
    event.preventDefault();
    const captured = isFileReferenceText(text) ? captureDraft(event.target) : null;
    void collect(async (accepted) => {
      const result = await clipboard(text, accepted);
      accepted.apply(() => {
        if (result.warning && alive.current) onError({ title: result.warning });
        if (result.files.length || result.warning) {
          if (captured) dropPastedText(captured, text);
        } else if (captured) insertRestoredText(captured, text);
      });
      return result.files;
    });
  };
  const remove = (id: string): void => {
    if (!canMutate()) return;
    const removed = currentFiles().filter((file) => file.id === id);
    const operation = async (accepted: QuickPreparation) => {
      accepted.apply(() => {
        removed.forEach(revokeAttachment);
        updateFiles(currentFiles().filter((file) => file.id !== id));
      });
      await releaseCaptures(removed);
    };
    const actual = owner ? owner.prepare(operation) : operation(localPreparation());
    void actual.catch(() => {});
  };
  const clearAfterHandoff = (covered?: readonly { id: string; path?: string }[]): Promise<void> => {
    if (!canMutate()) return Promise.resolve();
    if (owner && !owner.admitted)
      return Promise.reject(new Error("Quick attachment cleanup requires its accepted owner."));
    const before = currentFiles().filter(
      (file) => !covered || covered.some((sent) => sent.id === file.id && sent.path === file.path),
    );
    before.forEach(revokeAttachment);
    const removed = new Set(before);
    updateFiles(currentFiles().filter((file) => !removed.has(file)));
    return releaseCaptures(before).catch(() => {
      owner?.unknown();
    });
  };
  return {
    files: owner?.draft().attachments ?? files,
    loading: owner ? owner.attachmentPending > 0 : loading,
    remove,
    clear: () => {
      if (!canMutate()) return;
      if (owner)
        void owner
          .prepare(async (accepted) => {
            const release = accepted.apply(clearAfterHandoff);
            await release;
          })
          .catch(() => {});
      else void clearAfterHandoff();
    },
    clearAfterHandoff,
    onPaste,
    historyKey,
    copySelection,
    onDragOver: (event: DragEvent) => {
      if (!Array.from(event.dataTransfer.types).includes("Files")) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = canCollect() ? "copy" : "none";
      showDrop(droppedFileCount(event.dataTransfer), event);
    },
    onDragLeave: (event: DragEvent) => {
      if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))
        return;
      hideDrop();
    },
    onDrop: (event: DragEvent) => {
      event.preventDefault();
      hideDrop();
      if (Date.now() - nativeDropAt.current < 250) return;
      const input = Array.from(event.dataTransfer.files).slice(0, MAX_ATTACHMENTS);
      const overflow = event.dataTransfer.files.length > input.length;
      if (input.length) void collect((accepted) => readFiles(input, accepted, overflow));
    },
    chooseFiles: () => {
      const selection = retainAttachmentPickerSelection();
      return collect((accepted) =>
        withPathCapacity((capacity) =>
          pickAttachments(
            { read: () => accepted.once("picker-selection", selection.read) },
            capacity,
          ),
        ),
      );
    },
    takeScreenshot: () => {
      let captured: string | null = null;
      return collect(async (accepted) => {
        if (currentFiles().length >= MAX_ATTACHMENTS) {
          if (alive.current)
            onError({ title: t("You can attach up to {p0} files.", { p0: MAX_ATTACHMENTS }) });
          return [];
        }
        captured = await accepted.once("screen-selection", () =>
          invoke<string | null>("quick_composer_capture"),
        );
        const path = captured;
        return path ? withPathCapacity((capacity) => attachmentsFromPaths([path], capacity)) : [];
      }).then(async () => {
        if (!owner && captured && !currentFiles().some((file) => file.path === captured))
          await releaseCaptures([{ path: captured } as Attachment]).catch(() => {});
      });
    },
  };
}
