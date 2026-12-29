import { errorText } from "../../shared/lib/errors";
import { invoke } from "@tauri-apps/api/core";
import { localHostRequest } from "../connections/public/localHost";
import {
  attachmentsFromFiles,
  attachmentsFromPaths,
  MAX_ATTACHMENTS,
  MAX_TOTAL_EMBED_BYTES,
  revokeAttachment,
  type SkippedAttachment,
} from "../sessions/model/attachments";
import type { Attachment } from "../sessions/model/session";
import {
  noteTitleError,
  resolveNoteImagePath,
  peekNoteImagePath,
  readNoteImage,
  forgetNoteImagePaths,
  upsertNote,
  type Note,
  type NoteUpsert,
} from "./notes";
import { NOTE_ASSET_RE, noteImageAssets } from "./noteContext";
import { requireNoteWork, type NoteInputWork } from "./notesInputOwners";
import { beginNoteServiceIntent } from "./noteServiceIntents";
import { t } from "../../shared/i18n";

export const NOTE_IMAGE_PREFIX = "/note-assets/";

export type NoteImageAsset = {
  name: string;
  markdownPath: string;
};

/** The asset write succeeded; only its following display application failed. */
export class NoteImageApplicationError extends Error {
  constructor(
    readonly asset: Readonly<NoteImageAsset>,
    cause: unknown,
  ) {
    super(t("Image saved; display preparation failed: {p0}", { p0: errorText(cause) }));
    this.name = "NoteImageApplicationError";
  }
}
const imageApplicationOutcomes = new WeakMap<object, readonly NoteImageApplicationError[]>();
export function noteImageApplicationErrors(outcome: unknown): readonly NoteImageApplicationError[] {
  return outcome && typeof outcome === "object"
    ? (imageApplicationOutcomes.get(outcome) ?? [])
    : [];
}

/** A single image that could not be added, kept separate from saved-but-unapplied assets. */
export type NoteImageFailure = {
  name: string;
  reason: string;
};
const imageFailureOutcomes = new WeakMap<object, readonly NoteImageFailure[]>();
export function noteImageFailures(outcome: unknown): readonly NoteImageFailure[] {
  return outcome && typeof outcome === "object" ? (imageFailureOutcomes.get(outcome) ?? []) : [];
}

export function formatNoteImageFailures(
  failures: readonly NoteImageFailure[],
  insertedCount = 0,
): string {
  const details = failures
    .map((item) => t("{p0}: {p1}", { p0: item.name, p1: item.reason }))
    .join("; ");
  if (insertedCount === 1) {
    return t("Added 1 image, but could not add {p0}: {p1}", {
      p0: failures.length,
      p1: details,
    });
  }
  if (insertedCount > 1) {
    return t("Added {p0} images, but could not add {p1}: {p2}", {
      p0: insertedCount,
      p1: failures.length,
      p2: details,
    });
  }
  return t("Could not add images: {p0}", { p0: details });
}

export type MarkdownInsertion = {
  value: string;
  cursor: number;
};

/** Keep the original save intent owned through its actual grant/cache outcome. */
async function saveResolvedImage(
  noteId: string,
  source: { fileName: string; dataBase64: string },
  parent: NoteInputWork,
): Promise<NoteImageAsset> {
  const work = requireNoteWork("note-image-save-and-resolve", parent);
  let applied = false;
  let applicationError: unknown;
  try {
    // The conserved intent keeps the small request; the image bytes stay out of its byte budget.
    const args = { noteId, fileName: source.fileName };
    const saved = await beginNoteServiceIntent("notes_save_image", args, work).execute(
      () =>
        localHostRequest<NoteImageAsset>(
          "notes.images.save",
          { noteId, fileName: source.fileName, dataBase64: source.dataBase64 },
          true,
        ),
      async (image) => {
        try {
          const path = await resolveNoteImagePath(image.markdownPath, work);
          if (peekNoteImagePath(image.markdownPath) !== path)
            throw new Error(t("Image path resolution was not observed."));
          work.apply(() => {
            applied = true;
          });
        } catch (error) {
          applicationError = error;
          throw error;
        }
      },
    );
    // Native save success stays success in the intent observer. This composite
    // pipeline publishes no Markdown until its separate path application exists.
    if (!applied)
      throw new NoteImageApplicationError(
        Object.freeze({ ...saved }),
        applicationError ?? new Error(t("Image path resolution was not observed.")),
      );
    return saved;
  } finally {
    work();
  }
}

export { noteImageAssets };

/**
 * The note's images as message attachments: no agent can open a `/note-assets/` path, and a
 * connected Host does not have the file. `missing` names the images that could not be attached.
 */
export async function noteImageAttachments(
  body: string,
): Promise<{ files: Attachment[]; missing: string[] }> {
  const files: Attachment[] = [];
  const missing: string[] = [];
  let embedded = 0;
  for (const asset of noteImageAssets(body)) {
    const name = asset.slice(asset.lastIndexOf("/") + 1);
    if (files.length >= MAX_ATTACHMENTS) {
      missing.push(name);
      continue;
    }
    try {
      const { mimeType, dataBase64 } = await readNoteImage(asset);
      const bytes = Uint8Array.from(atob(dataBase64), (char) => char.charCodeAt(0));
      const [file] = await attachmentsFromFiles([new File([bytes], name, { type: mimeType })]);
      if (!file) throw new Error("The image could not be attached");
      embedded += file.data ? file.size : 0;
      // Past the budget the saved file goes without its bytes, like any other attachment.
      files.push(
        embedded > MAX_TOTAL_EMBED_BYTES && file.path ? { ...file, data: undefined } : file,
      );
    } catch (error) {
      console.warn("Could not attach a note image:", error);
      missing.push(name);
    }
  }
  return { files, missing };
}

/** Recovery copies own their note assets so either note can later be deleted. */
export async function createRecoveredNote(
  input: Omit<NoteUpsert, "id" | "expectedUpdatedAt">,
  parent?: NoteInputWork,
): Promise<Note> {
  const titleError = noteTitleError(input.title);
  if (titleError) throw new Error(titleError);
  const work = requireNoteWork("recovered-note", parent);
  const id = crypto.randomUUID();
  const assets = noteImageAssets(input.body);
  const replacements = new Map<string, string>();
  let copyingStarted = false;
  try {
    for (const asset of assets) {
      const source = await readNoteImage(asset);
      copyingStarted = true;
      const saved = await saveResolvedImage(
        id,
        { fileName: asset.slice(asset.lastIndexOf("/") + 1), dataBase64: source.dataBase64 },
        work,
      );
      work.apply(() => replacements.set(asset, saved.markdownPath));
    }
    // Never create the replacement until every referenced note image is copied.
    const body = input.body.replace(NOTE_ASSET_RE, (asset) => replacements.get(asset)!);
    return await upsertNote({ ...input, id, body, expectedUpdatedAt: 0 }, work);
  } catch (error) {
    if (copyingStarted) {
      try {
        // The Host checks that no note row exists: an ambiguous successful
        // upsert must retain its copied assets even if its response was lost.
        const args = { id };
        await beginNoteServiceIntent("notes_discard_recovery_assets", args, work).execute(
          () => localHostRequest<unknown>("notes.images.discard", { noteId: id }, true),
          () => {
            forgetNoteImagePaths(id);
          },
        );
      } catch (cleanupError) {
        throw new Error(
          `${errorText(error)}\n\n${t("Could not remove unused recovery images: {p0}", { p0: errorText(cleanupError) })}`,
        );
      }
    }
    throw error;
  } finally {
    work();
  }
}

export async function saveNoteImagesFromFiles(
  noteId: string,
  files: File[],
  parent?: NoteInputWork,
): Promise<NoteImageAsset[]> {
  const work = requireNoteWork("note-image-files", parent);
  try {
    const skipped: SkippedAttachment[] = [];
    const attachments = await attachmentsFromFiles(files, {
      persistBlobs: false,
      onSkipped: (items) => skipped.push(...items),
    });
    return await saveNoteImageAttachments(noteId, attachments, work, skipped);
  } finally {
    work();
  }
}

export async function saveNoteImagesFromPaths(
  noteId: string,
  paths: string[],
  parent?: NoteInputWork,
): Promise<NoteImageAsset[]> {
  const work = requireNoteWork("note-image-paths", parent);
  try {
    return await saveNoteImageAttachments(noteId, await attachmentsFromPaths(paths), work);
  } finally {
    work();
  }
}

function skippedImageFailure(item: SkippedAttachment): NoteImageFailure {
  return {
    name: item.name,
    reason:
      item.reason === "too-large"
        ? t("Image is too large to add.")
        : t("Could not read image data."),
  };
}

async function saveNoteImageAttachments(
  noteId: string,
  attachments: Attachment[],
  work: NoteInputWork,
  skipped: readonly SkippedAttachment[] = [],
): Promise<NoteImageAsset[]> {
  const images = attachments.filter((file) => file.kind === "image");
  const rejected = attachments.filter((file) => file.kind !== "image");
  const preFailures: NoteImageFailure[] = [
    ...skipped.map(skippedImageFailure),
    ...rejected.map((file) => ({ name: file.name, reason: t("Unsupported image type.") })),
  ];
  if (images.length === 0) {
    if (skipped.length > 0) {
      const error = new Error(formatNoteImageFailures(preFailures));
      imageFailureOutcomes.set(error, Object.freeze(preFailures));
      throw error;
    }
    throw new Error(t("Drop a PNG, JPG, GIF, WebP, or SVG image."));
  }

  const saved: NoteImageAsset[] = [];
  const applicationErrors: NoteImageApplicationError[] = [];
  const failures: NoteImageFailure[] = [...preFailures];
  let failure: unknown;
  try {
    for (const image of images) {
      try {
        const dataBase64 =
          image.data ??
          (image.path ? await invoke<string>("read_file_base64", { path: image.path }) : undefined);
        if (!dataBase64) {
          const missing = new Error(t("Could not read image data."));
          failure ??= missing;
          failures.push({ name: image.name, reason: errorText(missing) });
          continue;
        }
        const result = await saveResolvedImage(noteId, { fileName: image.name, dataBase64 }, work);
        work.apply(() => saved.push(result));
      } catch (err: unknown) {
        failure ??= err;
        if (err instanceof NoteImageApplicationError) applicationErrors.push(err);
        failures.push({ name: image.name, reason: errorText(err) });
      }
    }
  } finally {
    for (const image of images) revokeAttachment(image);
  }

  if (saved.length === 0) {
    if (failure instanceof Error) {
      if (applicationErrors.length)
        imageApplicationOutcomes.set(failure, Object.freeze(applicationErrors));
      if (failures.length) imageFailureOutcomes.set(failure, Object.freeze(failures));
      throw failure;
    }
    if (failure) {
      const error = new Error(String(failure));
      if (failures.length) imageFailureOutcomes.set(error, Object.freeze(failures));
      throw error;
    }
    throw new Error(t("None of the dropped images could be added to the note."));
  }
  if (applicationErrors.length)
    imageApplicationOutcomes.set(saved, Object.freeze(applicationErrors));
  if (failures.length) imageFailureOutcomes.set(saved, Object.freeze(failures));
  return saved;
}

export function noteImageMarkdown(image: NoteImageAsset): string {
  const alt = image.name
    .replace(/[\r\n]+/g, " ")
    .replace(/\\/g, "\\\\")
    .replace(/([\[\]])/g, "\\$1");
  return `![${alt}](${image.markdownPath})`;
}

export function insertNoteImagesMarkdown(
  value: string,
  start: number,
  end: number,
  images: NoteImageAsset[],
): MarkdownInsertion {
  if (images.length === 0) {
    const cursor = Math.max(0, Math.min(start, value.length));
    return { value, cursor };
  }

  const from = Math.max(0, Math.min(start, value.length));
  const to = Math.max(from, Math.min(end, value.length));
  const before = value.slice(0, from);
  const after = value.slice(to);
  const block = images.map(noteImageMarkdown).join("\n\n");
  const leading = before
    ? before.endsWith("\n\n")
      ? ""
      : before.endsWith("\n")
        ? "\n"
        : "\n\n"
    : "";
  const trailing = after
    ? after.startsWith("\n\n")
      ? ""
      : after.startsWith("\n")
        ? "\n"
        : "\n\n"
    : "";
  const inserted = `${leading}${block}`;

  return {
    value: `${before}${inserted}${trailing}${after}`,
    cursor: before.length + inserted.length,
  };
}

export function isNoteImagePath(value: string): boolean {
  return value.startsWith(NOTE_IMAGE_PREFIX);
}
