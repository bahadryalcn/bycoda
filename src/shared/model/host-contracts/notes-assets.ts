import { z } from "zod";
import { IdentifierSchema } from "./schemas";

/**
 * Note search and note images beside the typed `notes.*` operations. Images stay files in the
 * Host's `note-assets/<noteId>/` directory; a note body refers to them as
 * `/note-assets/<noteId>/<name>`. Bytes travel base64 encoded so remote clients work too.
 */
export const NOTES_SEARCH_METHOD = "notes.search";
export const NOTES_IMAGES_SAVE_METHOD = "notes.images.save";
export const NOTES_IMAGES_READ_METHOD = "notes.images.read";
export const NOTES_IMAGES_DISCARD_METHOD = "notes.images.discard";
export const NOTES_ASSETS_CAPABILITY = "notes.assets.v1";

export const NOTE_IMAGE_MAX_BYTES = 20 * 1024 * 1024;
export const NOTE_IMAGE_EXTENSIONS = ["png", "jpg", "jpeg", "gif", "webp", "svg"] as const;

export const NotesSearchParamsSchema = z.strictObject({ query: z.string().max(500) });
/** Matching note ids, newest content first. */
export type NotesSearchResult = { ids: string[] };

export const NotesImageSaveParamsSchema = z.strictObject({
  noteId: IdentifierSchema,
  /** The original file name; only its extension and a sanitized stem are kept. */
  fileName: z.string().min(1).max(260),
  dataBase64: z.string().min(1),
});
export type NoteImageAsset = { name: string; markdownPath: string };

export const NotesImageReadParamsSchema = z.strictObject({
  /** `/note-assets/<noteId>/<name>` as written into a note body. */
  asset: z.string().min(1).max(600),
});
export type NoteImageContent = { mimeType: string; dataBase64: string };

/** Removes every image of a note that was never saved (a recovered or discarded draft). */
export const NotesImageDiscardParamsSchema = z.strictObject({ noteId: IdentifierSchema });
