import { t } from "../../../shared/i18n/core";
import type { AttachmentReadCapacity } from "../model/attachmentReadCapacity";
import { revokeAttachment } from "../model/attachments";
import {
  attachPastedImages,
  missingImagesNotice,
  type PastedImageText,
} from "../model/pastedImages";
import { editDraftText } from "../model/queuedMessageEdit";
import type { Attachment } from "../model/session";
import { releaseOverLimit } from "./useComposerAttachments";

export type ComposerDraftVersion = {
  text: string;
  attachments: Attachment[];
  start: number;
  end: number;
};

/** The Composer keeps its draft, undo history and Send. This paste changes them only through here. */
type ComposerPasteTarget = {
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
  /** A Send that waits for this paste must not leave without an image that just failed. */
  stopWaitingSend: () => void;
  notify: (notice: string | null) => void;
};

/** The text lands at once; each attached image then takes its marker's place. */
export function pasteComposerImages(
  el: HTMLTextAreaElement,
  { value, start, end }: { value: string; start: number; end: number },
  { text, images }: PastedImageText,
  target: ComposerPasteTarget,
) {
  // The inline editor reports an edit in a microtask, and that report clears the notice.
  const notifyAfterEdit = (notice: string | null) => queueMicrotask(() => target.notify(notice));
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
  if (!target.attachmentsSupported || !images.some(({ file }) => file)) {
    notifyAfterEdit(
      [
        target.attachmentsSupported ? null : t("This conversation does not accept attachments."),
        missingImagesNotice(images.map(({ name }) => name)),
      ]
        .filter(Boolean)
        .join(" "),
    );
    return;
  }
  target.read(async (accepted) => {
    const pasted = await attachPastedImages(
      images,
      () => target.field()?.value ?? target.text(),
      accepted.capacity,
    );
    accepted.apply(() => {
      if (!accepted.isCurrent()) {
        pasted.files.forEach(revokeAttachment);
        return;
      }
      const previous = target.attachments();
      const said = [pasted.notice, accepted.capacity.notice()];
      target.addAttachments(pasted.files, null, (next) => {
        said.push(releaseOverLimit(previous, next, pasted.files));
        const field = target.field();
        const current = field?.value ?? target.text();
        const at = field?.selectionStart ?? current.length;
        const placed = pasted.place(current, at, next);
        if (field)
          target.record(
            field,
            { text: current, attachments: previous, start: at, end: at },
            { text: placed.text, attachments: next, start: placed.caret, end: placed.caret },
          );
        else target.publish(placed.text);
        return true;
      });
      if (pasted.failed) target.stopWaitingSend();
      const notice = said.filter(Boolean).join(" ");
      if (notice) notifyAfterEdit(notice);
    });
  });
}
