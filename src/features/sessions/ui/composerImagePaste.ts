import type { Dispatch, SetStateAction } from "react";
import { t } from "../../../shared/i18n/core";
import { errorText } from "../../../shared/lib/errors";
import type { AttachmentReadCapacity } from "../model/attachmentReadCapacity";
import { collectSkippedAttachments } from "../model/attachmentSkips";
import { attachmentsFromFiles, revokeAttachment } from "../model/attachments";
import {
  attachPastedImages,
  pasteNeedsRead,
  releasePastedImages,
  settlePastedImages,
  type PastedImageText,
} from "../model/pastedImages";
import { placePastedText, type PastedTextAttachment } from "../model/pastedTextAttachment";
import { editDraftText } from "../model/attachmentDraftEdit";
import type { Attachment } from "../model/session";
import type { ComposerFeedback } from "./ComposerNotices";
import { applyTextareaEdit } from "./composerTextareaEdit";
import { releaseOverLimit } from "./useComposerAttachments";

export type ComposerDraftVersion = {
  text: string;
  attachments: Attachment[];
  start: number;
  end: number;
};

/** The Composer keeps its draft, undo history and Send. This paste changes them only through here. */
export type ComposerPasteTarget = {
  attachmentsSupported: boolean;
  field: () => HTMLTextAreaElement | null;
  text: () => string;
  attachments: () => Attachment[];
  /** The owner's edit: change the text and its attachments together, as one undo step. */
  replace: (
    el: HTMLTextAreaElement,
    before: ComposerDraftVersion,
    after: ComposerDraftVersion,
  ) => void;
  /** One undo step after `addAttachments` has already changed the attachments. */
  record: (
    el: HTMLTextAreaElement,
    before: ComposerDraftVersion,
    after: ComposerDraftVersion,
  ) => void;
  /** Save the text when the view no longer has its field. */
  publish: (text: string) => void;
  addAttachments: (
    files: Attachment[],
    notice: string | null,
    place: (attachments: Attachment[]) => boolean,
  ) => void;
  read: (
    run: (accepted: {
      capacity: AttachmentReadCapacity;
      isCurrent: () => boolean;
      apply: (change: () => void) => void;
    }) => Promise<void>,
  ) => void;
  /** All reads that have not finished. Without it, a paste is not checked again after them. */
  pendingReads?: () => Promise<void> | null;
  /** Changes when the Composer shows another conversation. */
  identity?: () => unknown;
  /**
   * Changes only when the owner throws the draft away, for example with Cancel edit. A read that
   * is out of date for another reason must still keep its text.
   */
  discards?: () => number;
  /**
   * A Send that waits for this paste must not leave without a file that just failed. Other
   * pastes that are still read belong to the same draft and must go on.
   */
  stopWaitingSend: () => void;
  notify: Dispatch<SetStateAction<ComposerFeedback>>;
};

/** The text lands at once; each attached image then takes its marker's place. */
export function pasteComposerImages(
  el: HTMLTextAreaElement,
  { value, start, end }: { value: string; start: number; end: number },
  paste: PastedImageText,
  target: ComposerPasteTarget,
) {
  const { text } = paste;
  const attachments = target.attachments();
  const edit = editDraftText(
    { text: value, attachments },
    value.slice(0, start) + text + value.slice(end),
    start + text.length,
  );
  target.replace(
    el,
    { text: value, attachments, start, end },
    { ...edit.draft, start: edit.caret, end: edit.caret },
  );
  const unsupported = target.attachmentsSupported
    ? null
    : t("This conversation does not accept attachments.");
  const settle = () => settlePastedImages(paste, currentText(target), caretOf(target));
  if (!pasteNeedsRead(paste) || (unsupported && !paste.longText)) {
    const before = draftVersion(target, target.attachments());
    const settled = settle();
    changeDraft(target, before, { ...settled, attachments: before.attachments });
    notifyAfterEdit(target, [unsupported, settled.notice]);
    releasePastedImages(paste);
    return;
  }
  readPaste(
    target,
    async (accepted) => {
      const pasted = await attachPastedImages(
        paste,
        () => currentText(target),
        unsupported ? null : accepted.capacity,
      );
      accepted.apply(() => {
        if (!accepted.isCurrent()) {
          pasted.files.forEach(revokeAttachment);
          return;
        }
        const previous = target.attachments();
        const said = [unsupported, accepted.capacity.notice()];
        let placed = false;
        const place = (next: Attachment[]) => {
          placed = true;
          const before = draftVersion(target, previous);
          const after = pasted.place(before.text, before.start, next);
          changeDraft(target, before, { ...after, attachments: next });
          return true;
        };
        if (pasted.files.length)
          target.addAttachments(pasted.files, null, (next) => {
            said.push(releaseOverLimit(previous, next, pasted.files));
            return place(next);
          });
        // Nothing was added, but long text still has to go back into the draft.
        if (!placed) {
          pasted.files.forEach(revokeAttachment);
          place(previous);
        }
        const settled = settle();
        if (settled.failed) target.stopWaitingSend();
        notifyAfterEdit(target, [settled.notice, ...said]);
      });
    },
    () => {
      const before = draftVersion(target, target.attachments());
      const settled = settle();
      changeDraft(target, before, { ...settled, attachments: before.attachments });
      // An empty draft was sent or cleared, so nothing in it is missing.
      return settled.text.trim() ? settled.notice : null;
    },
    () => releasePastedImages(paste),
  );
}

/** The caret after a late edit at `range`. One that has moved on from the paste keeps its place. */
function caretAfterPaste(
  before: { text: string; at: number },
  range: { start: number; end: number },
  after: { text: string; caret: number },
): number {
  if (before.at < range.start) return before.at;
  if (before.at <= range.end) return after.caret;
  return before.at + after.text.length - before.text.length;
}

/** Long text without images. It becomes a file, and stays in the draft when that fails. */
export function pasteComposerText(paste: PastedTextAttachment, target: ComposerPasteTarget) {
  let done = false;
  let notice: string | null = null;
  const keepText = (reason: string | null) => {
    done = true;
    const before = draftVersion(target, target.attachments());
    const { start, end } = paste.range(before.text);
    const kept = placePastedText(paste, before.text, undefined, before.attachments);
    const at = target.field()?.selectionEnd ?? before.start;
    const edit = editDraftText(
      { text: before.text, attachments: before.attachments },
      kept.text,
      caretAfterPaste({ text: before.text, at }, { start, end }, kept),
    );
    const field = target.field();
    if (field)
      target.replace(
        field,
        { ...before, start, end },
        { ...edit.draft, start: edit.caret, end: edit.caret },
      );
    else target.publish(kept.text);
    notice = [
      t("The pasted text could not be saved as a file, so it stays in the message."),
      reason,
    ]
      .filter(Boolean)
      .join(" ");
  };
  readPaste(
    target,
    async (accepted) => {
      const skips = collectSkippedAttachments();
      let incoming: Attachment[] = [];
      let reason: string | null = null;
      try {
        incoming = await attachmentsFromFiles([paste.file], {
          onSkipped: skips.onSkipped,
          capacity: accepted.capacity,
        });
      } catch (error) {
        reason = errorText(error);
      }
      accepted.apply(() => {
        if (!accepted.isCurrent()) {
          incoming.forEach(revokeAttachment);
          return;
        }
        const skipped = skips.notice(accepted.capacity);
        if (incoming.length)
          target.addAttachments(incoming, skipped, (attachments) => {
            const el = target.field();
            const added = attachments.some(({ id }) => id === incoming[0].id);
            if (!added) return true;
            done = true;
            if (el && el === paste.field) {
              const edit = placePastedText(paste, el.value, incoming[0], attachments);
              const caret = caretAfterPaste(
                { text: el.value, at: el.selectionEnd },
                paste.range(el.value),
                edit,
              );
              applyTextareaEdit(el, edit.text, caret);
            }
            return true;
          });
        if (done) return;
        incoming.forEach(revokeAttachment);
        keepText(reason ?? skipped);
        target.stopWaitingSend();
        notifyAfterEdit(target, [notice]);
      });
    },
    () => {
      if (!done) keepText(null);
      return notice;
    },
  );
}

/**
 * `finish` runs after every pending read. It saves what a read that failed or no longer applies
 * left behind. Its notice is shown again, because another paste that succeeds clears it.
 * `release` runs last, however the paste ended.
 */
function readPaste(
  target: ComposerPasteTarget,
  run: Parameters<ComposerPasteTarget["read"]>[0],
  finish: () => string | null,
  release: () => void = () => {},
) {
  const identity = target.identity?.();
  const discards = target.discards?.();
  const isSameDraft = () => target.identity?.() === identity && target.discards?.() === discards;
  const { pendingReads } = target;
  if (!pendingReads) {
    target.read((accepted) => run(accepted).finally(release));
    return;
  }
  target.read(run);
  const finishAfterReads = async () => {
    for (let pending = pendingReads(); pending; pending = pendingReads()) await pending;
    if (!isSameDraft()) return;
    const notice = finish();
    if (notice)
      queueMicrotask(() => {
        if (isSameDraft()) target.notify((current) => withNotice(current, notice));
      });
  };
  finishAfterReads()
    .catch((error: unknown) => {
      if (isSameDraft()) target.notify(errorText(error));
    })
    .finally(release);
}

function withNotice(current: ComposerFeedback, notice: string): ComposerFeedback {
  if (!current) return notice;
  const title = typeof current === "string" ? current : current.title;
  if (title.includes(notice)) return current;
  const joined = `${title} ${notice}`;
  return typeof current === "string" ? joined : { ...current, title: joined };
}

/** The inline editor reports an edit in a microtask, and that report clears the notice. */
function notifyAfterEdit(target: ComposerPasteTarget, said: (string | null)[]) {
  const notice = said.filter(Boolean).join(" ");
  if (notice) queueMicrotask(() => target.notify(notice));
}

function currentText(target: ComposerPasteTarget): string {
  return target.field()?.value ?? target.text();
}

function caretOf(target: ComposerPasteTarget): number {
  return target.field()?.selectionStart ?? currentText(target).length;
}

function draftVersion(
  target: ComposerPasteTarget,
  attachments: Attachment[],
): ComposerDraftVersion {
  const at = caretOf(target);
  return { text: currentText(target), attachments, start: at, end: at };
}

function changeDraft(
  target: ComposerPasteTarget,
  before: ComposerDraftVersion,
  { text, caret, attachments }: { text: string; caret: number; attachments: Attachment[] },
) {
  if (text === before.text && attachments === before.attachments) return;
  const field = target.field();
  if (field) target.record(field, before, { text, attachments, start: caret, end: caret });
  else target.publish(text);
}
