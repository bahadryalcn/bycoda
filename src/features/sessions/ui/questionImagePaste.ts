import { errorText } from "../../../shared/lib/errors";
import { insertRestoredText, type CapturedDraft } from "../../../shared/lib/draftRestore";
import { beginAttachmentRead } from "../model/attachmentReadCapacity";
import { attachmentsFromFiles, type SkippedAttachment } from "../model/attachments";
import {
  missingImagesNotice,
  readLongPaste,
  releasePastedImages,
  settlePastedImages,
  type PastedImage,
  type PastedImageText,
} from "../model/pastedImages";
import type { QuestionDraft } from "../model/questionDrafts";
import type { Attachment } from "../model/session";

/** A pasted text whose images are read into the answer. Answers have no image tokens. */
export type QuestionImagePaste = {
  /** Finds the images of a paste that was too large to read at once. Their markers go in after. */
  prepare?: () => Promise<(draft: QuestionDraft) => QuestionDraft>;
  hasFiles: () => boolean;
  read: (onSkipped: (skipped: SkippedAttachment[]) => void) => Promise<Attachment[]>;
  /** False once the owner deleted the image's marker. Check it again just before staging. */
  wanted: (file: Attachment) => boolean;
  /** Put each attached image's file name at its marker. The other markers stay. */
  place: (draft: QuestionDraft, attached: readonly Attachment[]) => QuestionDraft;
  /** Names the images that are not among the attached files, and why. */
  notice: (attached: readonly Attachment[]) => string | null;
  /** Call it last, however the paste ended. Another paste can use its markers then. */
  release: () => void;
};

/**
 * Puts the text in the field at once. Returns null when the draft refused the text, so no image
 * is read for text that is not there.
 */
export function pasteQuestionImages(
  landing: CapturedDraft,
  paste: PastedImageText,
  questionId: string,
  draft: () => QuestionDraft,
): QuestionImagePaste | null {
  const before = draft();
  insertRestoredText(landing, paste.text);
  const after = draft();
  const part = (["custom", "notes"] as const).find(
    (key) => after[key]?.[questionId] !== before[key]?.[questionId],
  );
  if (!part) {
    releasePastedImages(paste);
    return null;
  }

  const files = new Map<PastedImage, Attachment>();
  const reasons = new Set<string>();
  const currentText = () => draft()[part]?.[questionId] ?? "";
  const isMarked = (image: PastedImage) => currentText().includes(image.marker);
  const attachedFile = (image: PastedImage, attached: readonly Attachment[]) => {
    const id = files.get(image)?.id;
    return attached.find((file) => file.id === id && !file.missing);
  };
  return {
    ...(paste.longText
      ? {
          async prepare() {
            await readLongPaste(paste, currentText);
            return (current: QuestionDraft) => {
              const value = current[part]?.[questionId] ?? "";
              const { text } = settlePastedImages(paste, value, 0);
              return { ...current, [part]: { ...current[part], [questionId]: text } };
            };
          },
        }
      : {}),
    hasFiles: () => paste.images.some(({ file }) => file),
    async read(onSkipped) {
      const capacity = beginAttachmentRead(
        () => Object.values(draft().attachments ?? {}).flat(),
        new Set(),
      );
      for (const image of paste.images) {
        // A text that was changed while it was read has no markers.
        if (!image.file || !isMarked(image)) continue;
        try {
          // One at a time, so each marker gets its own file.
          const [file] = await attachmentsFromFiles([image.file], {
            persistBlobs: false,
            onSkipped,
            capacity,
          });
          if (file) files.set(image, file);
        } catch (error) {
          reasons.add(errorText(error));
        }
      }
      const limit = capacity.notice();
      if (limit) reasons.add(limit);
      capacity.finish();
      return [...files.values()];
    },
    wanted: (file) => {
      const image = paste.images.find((item) => files.get(item)?.id === file.id);
      return !!image && isMarked(image);
    },
    place(current, attached) {
      let value = current[part]?.[questionId] ?? "";
      for (const image of paste.images) {
        const file = attachedFile(image, attached);
        if (file) value = value.split(image.marker).join(file.name);
      }
      return { ...current, [part]: { ...current[part], [questionId]: value } };
    },
    notice: (attached) =>
      [
        ...reasons,
        ...(paste.reasons ?? []),
        missingImagesNotice(
          paste.images.filter((image) => !attachedFile(image, attached)).map(({ name }) => name),
        ),
      ]
        .filter(Boolean)
        .join(" ") || null,
    release: () => releasePastedImages(paste),
  };
}
