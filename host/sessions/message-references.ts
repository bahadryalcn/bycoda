import {
  fileReferences,
  hasFileReference,
  unresolvedFileMentions,
} from "../../src/features/files/model/fileMentions";
import {
  noteImageAssets,
  noteReferences,
  noteSlugsInText,
} from "../../src/features/notes/noteContext";
import { findServerMentionIds } from "../../src/features/sessions/model/serverMentionIds";
import type { Attachment } from "../../src/features/sessions/model/session";
import { truncateCodeUnits } from "../../src/shared/lib/text/truncate";
import type { NoteImageFile } from "../notes/note-assets";

/**
 * Resolves each kind of reference in the owner's own words. Every resolver returns context for
 * after the message, says what it could not resolve, and stays within these limits. Callers
 * remove quoted content first. A new kind belongs here.
 */
export const REFERENCE_LIMITS = {
  notes: 10,
  /** Note text in one message, all notes together: as much as one note card may hold. */
  noteCharacters: 64_000,
  files: 50,
  /** Attachments of one message, the owner's own files included. */
  attachments: 20,
  noteImageBytes: 20 * 1024 * 1024,
  /** A saved server is only checked; a slow desktop must not hold the message. */
  serverCheckMs: 1_500,
} as const;

export type ReferencedNote = { id: string; title: string; body: string };
export type ReferencedImages = { files: Attachment[]; note: string };

/** What the Host knows about a server id: it is saved, it is gone, or nobody could say. */
export type ServerCheck = "saved" | "missing" | "unknown";

const lines = (...found: (string | false)[]) => found.filter(Boolean).join("\n");

export async function resolveNotes(
  own: string,
  bySlug: (slug: string) => Promise<ReferencedNote | null>,
): Promise<string> {
  const slugs = noteSlugsInText(own);
  const found = new Map<string, ReferencedNote>();
  const missing: string[] = [];
  let room: number = REFERENCE_LIMITS.noteCharacters;
  for (const slug of slugs.slice(0, REFERENCE_LIMITS.notes)) {
    const note = await bySlug(slug);
    if (!note) {
      missing.push(`@notes:${slug}`);
      continue;
    }
    if (found.has(note.id)) continue;
    const full = note.body.trim();
    const body = truncateCodeUnits(full, room);
    room -= body.length;
    found.set(note.id, {
      ...note,
      body:
        body.length < full.length
          ? `${body}\n\n[This note was cut to fit. Read the rest with the notes tools.]`
          : body,
    });
  }
  const skipped = slugs.slice(REFERENCE_LIMITS.notes).map((slug) => `@notes:${slug}`);
  return lines(
    noteReferences([...found.values()]),
    missing.length > 0 &&
      `These notes do not exist on this computer. Tell the owner: ${missing.join(", ")}`,
    skipped.length > 0 &&
      `One message takes at most ${REFERENCE_LIMITS.notes} notes. ${skipped.length} more were not added. Tell the owner.`,
  );
}

/**
 * The images of the named notes as attachments, because no agent can open a `/note-assets/`
 * path. `attached` counts the owner's own files. `note` says how many could not be added.
 */
export async function resolveNoteImages(
  own: string,
  attached: number,
  ports: {
    bySlug(slug: string): Promise<ReferencedNote | null>;
    image(asset: string): Promise<NoteImageFile>;
  },
): Promise<ReferencedImages> {
  const assets = new Set<string>();
  for (const slug of noteSlugsInText(own).slice(0, REFERENCE_LIMITS.notes)) {
    const note = await ports.bySlug(slug);
    for (const asset of noteImageAssets(note?.body ?? "")) assets.add(asset);
  }
  const files: Attachment[] = [];
  let bytes = 0;
  let missing = 0;
  for (const asset of assets) {
    try {
      if (attached + files.length >= REFERENCE_LIMITS.attachments) throw new Error("Too many");
      const image = await ports.image(asset);
      if (bytes + image.size > REFERENCE_LIMITS.noteImageBytes) throw new Error("Too large");
      bytes += image.size;
      files.push({
        id: asset,
        name: asset.slice(asset.lastIndexOf("/") + 1),
        kind: "image",
        ...image,
      });
    } catch (error) {
      console.warn("Could not attach an image of a mentioned note:", error);
      missing += 1;
    }
  }
  return {
    files,
    note: missing
      ? `Images of the mentioned notes that could not be attached: ${missing}. Tell the owner.`
      : "",
  };
}

export async function resolveFiles(
  own: string,
  cwd: string,
  list: (cwd: string) => Promise<string[]>,
): Promise<string> {
  if (!hasFileReference(own)) return "";
  let paths: string[];
  try {
    paths = await list(cwd);
  } catch (error) {
    console.warn("Could not list the files a message refers to:", error);
    return unresolvedFileMentions(own, []).length
      ? "The project's files could not be listed, so the @ file names above were not checked."
      : "";
  }
  const missing = unresolvedFileMentions(own, paths);
  return lines(
    fileReferences(own, paths, REFERENCE_LIMITS.files),
    missing.length > 0 &&
      `Not in this project's file list: ${missing
        .slice(0, REFERENCE_LIMITS.files)
        .map((name) => `@${name}`)
        .join(", ")}. If one names a file, look for it and tell the owner if it is gone.`,
  );
}

/** Only ids reach the model. It reads a server itself with `servers.get`, as before. */
export async function resolveServers(
  own: string,
  check: (id: string) => Promise<ServerCheck>,
): Promise<string> {
  const ids = findServerMentionIds(own);
  const checked = await Promise.all(
    ids.map(async (id) => ({
      id,
      state: await check(id).catch((): ServerCheck => "unknown"),
    })),
  );
  const named = (state: ServerCheck) =>
    checked
      .filter((server) => server.state === state)
      .map((server) => server.id)
      .join(", ");
  const saved = named("saved");
  const missing = named("missing");
  const unknown = named("unknown");
  return lines(
    saved !== "" && `Saved server references (resolve by id using servers.get): ${saved}`,
    missing !== "" &&
      `These saved servers do not exist. Tell the owner, and do not use another server instead: ${missing}`,
    unknown !== "" &&
      `These saved servers could not be checked, because the computer that runs this chat has no bycoda app connected or it did not answer. Try servers.get, and tell the owner if it fails: ${unknown}`,
  );
}
