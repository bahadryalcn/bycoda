import { ignoredMentionMarkdown } from "../../shared/lib/text/ignoredMentionMarkdown";
import type { Note, NoteCardMeta, NoteComposerCard } from "./notes";

const NOTE_SLUG_RE = /(^|[\s([{])@(?:note\/|notes:)([A-Za-z0-9_-]+)/gi;

/** Shared desktop/host context shape; display metadata never stores the body. */
export function readNoteContext(value: unknown): NoteComposerCard {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid note context");
  const row = value as Record<string, unknown>;
  const bounded = (text: unknown, max: number) =>
    typeof text === "string" && text.length <= max && !text.includes("\0");
  if (
    Object.keys(row).some((key) => !["id", "slug", "title", "body", "sourceCwd"].includes(key)) ||
    typeof row.id !== "string" ||
    !/^[A-Za-z0-9_-]{1,200}$/.test(row.id) ||
    !bounded(row.slug, 256) ||
    !bounded(row.title, 400) ||
    Array.from(row.title as string).length > 200 ||
    !bounded(row.body, 64_000) ||
    !(row.body as string).trim() ||
    (row.sourceCwd !== undefined && !bounded(row.sourceCwd, 4096))
  )
    throw new Error("Invalid or oversized note context");
  return {
    id: row.id,
    slug: row.slug as string,
    title: row.title as string,
    body: row.body as string,
    ...(row.sourceCwd === undefined ? {} : { sourceCwd: row.sourceCwd as string }),
  };
}

/**
 * The notes a text refers to with `@note/<slug>` or `@notes:<slug>`, each once. Quotes and code
 * are left out, as in the chips (`scopedMentionRanges`).
 */
export function noteSlugsInText(text: string): string[] {
  const found = new Set<string>();
  let ignored: Uint8Array | undefined;
  for (const match of text.matchAll(NOTE_SLUG_RE)) {
    ignored ??= ignoredMentionMarkdown(text);
    if (!ignored[match.index + match[1].length]) found.add(match[2]);
  }
  return [...found];
}

export const NOTE_ASSET_RE = /(?<![\w:/])\/note-assets\/[A-Za-z0-9_-]{1,200}\/[A-Za-z0-9_.-]+/g;

/** The images a note body shows, each once. */
export function noteImageAssets(body: string): Set<string> {
  return new Set(body.match(NOTE_ASSET_RE) ?? []);
}

/** Referenced notes as context for after a message. */
export function noteReferences(notes: readonly Pick<Note, "title" | "body">[]): string {
  return notes
    .map((note) => `Referenced note "${note.title.trim() || "Untitled"}":\n\n${note.body.trim()}`)
    .join("\n");
}

export function noteContextMeta(card: NoteComposerCard): NoteCardMeta {
  return {
    id: card.id,
    slug: card.slug,
    title: card.title,
    ...(card.sourceCwd ? { sourceCwd: card.sourceCwd } : {}),
  };
}

export function composeNoteContext(card: NoteComposerCard | undefined, text: string): string {
  if (!card) return text.trim();
  return `${text.trim() || "Use this note."}\n\n---\n${noteReferences([card])}`;
}
