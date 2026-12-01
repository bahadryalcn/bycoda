import { randomUUID } from "node:crypto";
import { cp, mkdir, readdir, readFile, rm, stat } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import {
  NOTE_IMAGE_EXTENSIONS,
  NOTE_IMAGE_MAX_BYTES,
  type NoteImageAsset,
  type NoteImageContent,
} from "../../src/shared/model/host-contracts/notes-assets";
import { writeFileAtomic } from "../storage/atomic-write";
import { noteIdentifier } from "./note-id";

/** Directory name below the Host data directory; note bodies refer to `/note-assets/<id>/<name>`. */
export const NOTE_ASSET_DIR = "note-assets";
const MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
};

export const noteAssetsRoot = (dataDir: string) => join(dataDir, NOTE_ASSET_DIR);

/** The stored name and display name of an incoming image, or a refusal for other file types. */
function imageNames(fileName: string): { display: string; safe: string } {
  const extension = extname(fileName).slice(1).toLowerCase();
  if (!(NOTE_IMAGE_EXTENSIONS as readonly string[]).includes(extension))
    throw new Error("Image must be a PNG, JPG, GIF, WebP, or SVG file.");
  const display = basename(fileName);
  const stem = basename(fileName, extname(fileName));
  const safeStem =
    Array.from(stem)
      .map((character) => (/[A-Za-z0-9_-]/.test(character) ? character : "-"))
      .slice(0, 80)
      .join("")
      .replace(/^-+|-+$/g, "") || "image";
  return { display, safe: `${safeStem}.${extension}` };
}

/** Each accepted image owns a fresh file; a retry or a second image never overwrites one. */
export async function saveNoteImage(
  dataDir: string,
  noteId: string,
  fileName: string,
  dataBase64: string,
): Promise<NoteImageAsset> {
  noteIdentifier(noteId);
  const names = imageNames(fileName);
  const bytes = Buffer.from(dataBase64, "base64");
  if (bytes.length === 0) throw new Error("Image is empty.");
  if (bytes.length > NOTE_IMAGE_MAX_BYTES)
    throw new Error(`Image is too large (maximum ${NOTE_IMAGE_MAX_BYTES / 1024 / 1024} MB).`);
  const stored = `${randomUUID()}-${names.safe}`;
  await writeFileAtomic(join(noteAssetsRoot(dataDir), noteId, stored), bytes);
  return { name: names.display, markdownPath: `/${NOTE_ASSET_DIR}/${noteId}/${stored}` };
}

function assetPath(dataDir: string, asset: string): string {
  const parts = asset.startsWith("/") ? asset.slice(1).split("/") : [];
  if (
    parts.length !== 3 ||
    parts[0] !== NOTE_ASSET_DIR ||
    !/^[A-Za-z0-9_-]{1,200}$/.test(parts[1]!) ||
    !/^[A-Za-z0-9_.-]+$/.test(parts[2]!) ||
    parts[2]!.includes("..")
  )
    throw new Error("Invalid note image path");
  return join(noteAssetsRoot(dataDir), parts[1]!, parts[2]!);
}

export type NoteImageFile = { path: string; mimeType: string; size: number };

/** The checked file behind a `/note-assets/…` path of a note body. */
export async function noteImageFile(dataDir: string, asset: string): Promise<NoteImageFile> {
  const path = assetPath(dataDir, asset);
  const info = await stat(path).catch(() => undefined);
  if (!info?.isFile()) throw new Error("Note image was not found");
  if (info.size > NOTE_IMAGE_MAX_BYTES) throw new Error("Note image is too large");
  const extension = extname(path).slice(1).toLowerCase();
  return { path, mimeType: MIME[extension] ?? "application/octet-stream", size: info.size };
}

export async function readNoteImage(dataDir: string, asset: string): Promise<NoteImageContent> {
  const { path, mimeType } = await noteImageFile(dataDir, asset);
  return { mimeType, dataBase64: (await readFile(path)).toString("base64") };
}

/** Removes every image of a note; used when the note is deleted or was never saved. */
export async function discardNoteImages(dataDir: string, noteId: string): Promise<void> {
  noteIdentifier(noteId);
  await rm(join(noteAssetsRoot(dataDir), noteId), { recursive: true, force: true });
}

/** Copies one note's image directory (importer): existing files are kept, never overwritten. */
export async function copyNoteImages(
  sourceRoot: string,
  dataDir: string,
  noteId: string,
): Promise<number> {
  noteIdentifier(noteId);
  const source = join(sourceRoot, noteId);
  if (!(await stat(source).catch(() => undefined))?.isDirectory()) return 0;
  const destination = join(noteAssetsRoot(dataDir), noteId);
  await mkdir(destination, { recursive: true });
  await cp(source, destination, { recursive: true, force: false, errorOnExist: false });
  return (await readdir(source)).length;
}
