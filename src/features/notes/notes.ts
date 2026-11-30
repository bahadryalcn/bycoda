import { projectDisplayName } from "../projects/model/projectNames";
import { localHostRequest } from "../connections/public/localHost";
import { beginNoteServiceIntent } from "./noteServiceIntents";
import { fuzzyMatch } from "../../shared/lib/fuzzy";
import { truncateGraphemes } from "../../shared/lib/text/truncate";
import type { ProjectFile } from "../../platform/tauri/fs";
import type { RankedFile } from "../files/model/fileIndex";
import { isMarkdownBlockquotePosition } from "../sessions/model/quoteDraft";

import { looksLikeProject } from "../projects/model/recents";
import { t } from "../../shared/i18n";
import { composeNoteContext, noteContextMeta } from "./noteContext";
import {
  requireNoteWork,
  deriveNoteInputResult,
  publishNoteInputResult,
  type NoteInputWork,
} from "./notesInputOwners";

export const NOTE_TITLE_MAX = 200;
export function noteTitleError(title: string): string | undefined {
  return Array.from(title.trim()).length > NOTE_TITLE_MAX
    ? t("The title must be at most 200 characters. Shorten it before saving.")
    : undefined;
}

export const NOTE_MENTION_PREFIX = "note/";
export const NOTES_MENTION_SCOPE = "notes:";
export const NOTE_PATH_PREFIX = "note:";

export type Note = {
  id: string;
  slug: string;
  title: string;
  body: string;
  tags: string[];
  sourceSessionId?: string;
  sourceCwd?: string;
  /** Generated for a blank title; finalized once when title editing finishes. */
  slugPending?: boolean;
  createdAt: number;
  updatedAt: number;
  /** Content ordering is independent of the mutation token above. */
  contentUpdatedAt?: number;
};

/** Browsing and mention pickers never need an entire note body. */
export type NoteMetadata = Omit<Note, "body">;
export type NoteSummary = NoteMetadata & { preview: string };

export function summarizeNote(note: Note | NoteSummary): NoteSummary {
  const { body, preview, ...metadata } = note as Note & Partial<NoteSummary>;
  return deriveNoteInputResult(
    { ...metadata, preview: notePreview(body ?? preview ?? "", note.title) },
    note,
  );
}

/** The voice assistant keeps its own notebook: unscoped notes tagged `assistant`. */
export function isAssistantNote(note: NoteMetadata): boolean {
  return !note.sourceCwd && !note.sourceSessionId && note.tags.includes("assistant");
}

/** The Notes library lists the owner's notes only; the assistant notebook has its own surface. */
export function withoutAssistantNotes<T extends NoteMetadata>(notes: readonly T[]): T[] {
  return notes.filter((note) => !isAssistantNote(note));
}

export function peekLibraryNoteSummaries(): NoteSummary[] | null {
  const cached = peekNoteSummaries();
  return cached && withoutAssistantNotes(cached);
}

export async function loadLibraryNoteSummaries(refresh = false): Promise<NoteSummary[]> {
  return withoutAssistantNotes(await loadNoteSummaries(refresh));
}

export type NoteUpsert = {
  id: string;
  /** Zero explicitly creates; updates must carry the version the writer read. */
  expectedUpdatedAt?: number;
  title: string;
  body: string;
  tags: string[];
  sourceSessionId?: string;
  /** Omit on update to keep the saved project directory. */
  sourceCwd?: string;
  finalizeSlug?: boolean;
};

/** Note chip shown in the composer and on the user turn in the thread. */
export type NoteCardMeta = {
  id: string;
  slug: string;
  title: string;
  sourceCwd?: string;
};

/** Composer chip: display fields plus the body injected into the harness prompt. */
export type NoteComposerCard = NoteCardMeta & {
  body: string;
};

/** One navigation request; destination is never persisted in note context. */
export type NoteChatRequest = NoteComposerCard & { targetCwd?: string };

export function noteCardMeta(card: NoteComposerCard): NoteCardMeta {
  return noteContextMeta(card);
}

export const ADD_NOTE_TO_CHAT_EVENT = "bycoda:add-note-to-chat";
export const NOTES_CHANGED_EVENT = "bycoda:notes-changed";

const MAX_TITLE = 200;
export const MAX_NOTE_TAGS = 20;
export const MAX_NOTE_TAG_LENGTH = 48;
const MAX_NOTE_PICKER = 8;
const NOTE_SLUG_RE = /(^|\s)@(?:note\/|notes:)([A-Za-z0-9_-]+)/gi;

let cache: Note[] | null = null;
let inflight: Promise<Note[]> | null = null;
// Retain the newest outcome for superseded callers, including its rejection.
let latestRequest: Promise<Note[]> | null = null;
let generation = 0;
let summaryCache: NoteSummary[] | null = null;
let summaryInflight: Promise<NoteSummary[]> | null = null;
let latestSummaryRequest: Promise<NoteSummary[]> | null = null;
let summaryGeneration = 0;
// Only selected/referenced notes have bodies in this bounded cache.
const detailCache = new Map<string, Note>();
const detailInflight = new Map<string, Promise<Note | null>>();
const MAX_CACHED_NOTE_BODIES = 8;
// Fulfilled local Native results only, scoped to this renderer/profile lifetime.
// Reading this data never refreshes a file grant or bypasses the asset protocol.
const noteImagePathCache = new Map<string, string>();
let noteImagePathGeneration = {};
const MAX_CACHED_NOTE_IMAGE_PATHS = 256;
export function peekNoteImagePath(asset: string): string | null {
  return noteImagePathCache.get(asset) ?? null;
}
/** Discard derived display data on a physical profile/window reset, not note writes. */
export function invalidateNoteImagePaths() {
  noteImagePathGeneration = {};
  noteImagePathCache.clear();
}
export function forgetNoteImagePaths(id: string) {
  noteImagePathGeneration = {};
  const prefix = `/note-assets/${id}/`;
  for (const asset of noteImagePathCache.keys())
    if (asset.startsWith(prefix)) noteImagePathCache.delete(asset);
}

function cacheNoteDetail(note: Note) {
  detailCache.delete(note.id);
  detailCache.set(note.id, note);
  while (detailCache.size > MAX_CACHED_NOTE_BODIES)
    detailCache.delete(detailCache.keys().next().value!);
}

export function peekNoteDetail(id: string, updatedAt: number): Note | null {
  const note = detailCache.get(id);
  return note?.updatedAt === updatedAt ? note : null;
}

export function peekNoteSummaries(): NoteSummary[] | null {
  return summaryCache;
}

export function peekNotes(): Note[] | null {
  return cache;
}

export function invalidateNotes() {
  generation += 1;
  cache = null;
  inflight = null;
  latestRequest = null;
  summaryGeneration += 1;
  summaryCache = null;
  summaryInflight = null;
  latestSummaryRequest = null;
  detailCache.clear();
  detailInflight.clear();
}

type HostNotePage = { notes: (Note & { preview?: true })[]; total: number };

/**
 * The Host's note list: bodies are cut to a preview, the full text comes from `notes.get`.
 * One reply holds a bounded number of notes, so the rest is read page by page. A change between
 * two pages can move a note past them; the list is then read again, a few times at most.
 */
async function listHostNotes(attempts = 3): Promise<Note[]> {
  const found = new Map<string, Note>();
  let page = await localHostRequest<HostNotePage>("notes.list");
  const { total } = page;
  let offset = 0;
  let changed = false;
  for (;;) {
    for (const { preview: _preview, ...note } of page.notes) found.set(note.id, note);
    offset += page.notes.length;
    if (!page.notes.length || !(offset < total)) break;
    page = await localHostRequest<HostNotePage>("notes.list", { offset });
    changed ||= page.total !== total;
  }
  if ((changed || found.size < total) && attempts > 1) return listHostNotes(attempts - 1);
  return [...found.values()];
}

export async function loadNotes(refresh = false): Promise<Note[]> {
  if (!refresh && cache) return cache;
  if (!refresh && inflight) return inflight;

  const requestGeneration = ++generation;
  const promise = listHostNotes()
    .then(
      (notes) => {
        if (requestGeneration !== generation) return latestRequest ?? loadNotes(refresh);
        cache = notes;
        summaryCache = notes.map(summarizeNote);
        return notes;
      },
      (error: unknown) => {
        if (requestGeneration !== generation) return latestRequest ?? loadNotes(refresh);
        // Background mention pickers retain their fallback; list screens report failures.
        if (refresh) throw error;
        return cache ?? [];
      },
    )
    .finally(() => {
      if (inflight === promise) inflight = null;
    });
  inflight = promise;
  latestRequest = promise;
  return promise;
}

/** The legacy full-list API stays available; all browsing uses this bounded payload. */
export async function loadNoteSummaries(refresh = false): Promise<NoteSummary[]> {
  if (!refresh && summaryCache) return summaryCache;
  if (!refresh && summaryInflight) return summaryInflight;
  const requestGeneration = ++summaryGeneration;
  const promise = listHostNotes()
    .then(
      (values) => {
        if (requestGeneration !== summaryGeneration)
          return latestSummaryRequest ?? loadNoteSummaries(refresh);
        // The Host cuts bodies to a preview, so none of them may stand in for the full note.
        summaryCache = values.map(summarizeNote);
        return summaryCache;
      },
      (error: unknown) => {
        if (requestGeneration !== summaryGeneration)
          return latestSummaryRequest ?? loadNoteSummaries(refresh);
        if (refresh) throw error;
        return summaryCache ?? [];
      },
    )
    .finally(() => {
      if (summaryInflight === promise) summaryInflight = null;
    });
  summaryInflight = promise;
  latestSummaryRequest = promise;
  return promise;
}

/** Search runs beside the body index, returning IDs rather than body bytes. */
export async function searchNotes(query: string): Promise<string[]> {
  const { ids } = await localHostRequest<{ ids: string[] }>("notes.search", { query });
  return ids;
}

export async function getNote(id: string, parent?: NoteInputWork): Promise<Note | null> {
  const existing = detailInflight.get(id);
  if (existing) return existing;
  const work = requireNoteWork("notes-detail-read", parent);
  const requestGeneration = summaryGeneration;
  let request: Promise<Note | null>;
  try {
    request = localHostRequest<Note | null>("notes.get", { id });
  } catch (error) {
    work();
    throw error;
  }
  const promise = request
    .then((note) => {
      if (note && requestGeneration === summaryGeneration) cacheNoteDetail(note);
      return note;
    })
    .finally(() => {
      if (detailInflight.get(id) === promise) detailInflight.delete(id);
      work();
    });
  detailInflight.set(id, promise);
  return promise;
}

/** The bytes of a note image, as the Host stores them. */
export async function readNoteImage(
  asset: string,
): Promise<{ mimeType: string; dataBase64: string }> {
  return localHostRequest<{ mimeType: string; dataBase64: string }>("notes.images.read", { asset });
}

/** A `data:` URL for a note image; the renderer owns no files, so the Host serves the bytes. */
export async function resolveNoteImagePath(asset: string, parent?: NoteInputWork): Promise<string> {
  // A rendered image can consume an already fulfilled result while admission is
  // closed. Explicit original work always performs the real current Host read.
  const cached = !parent && peekNoteImagePath(asset);
  if (cached) return cached;
  const work = requireNoteWork("note-image-path", parent);
  const generation = noteImagePathGeneration;
  try {
    const args = { asset };
    return await beginNoteServiceIntent("notes_image_path", args, work).execute(
      async () => {
        const image = await readNoteImage(asset);
        return `data:${image.mimeType};base64,${image.dataBase64}`;
      },
      (path) => {
        if (generation !== noteImagePathGeneration)
          throw new Error("Image path source changed before display preparation.");
        if (typeof path !== "string" || !path)
          throw new Error("Image path resolution was not observed.");
        noteImagePathCache.delete(asset);
        noteImagePathCache.set(asset, path);
        while (noteImagePathCache.size > MAX_CACHED_NOTE_IMAGE_PATHS)
          noteImagePathCache.delete(noteImagePathCache.keys().next().value!);
      },
    );
  } finally {
    work();
  }
}

/** One save on the Host. It reads the version the save is based on beside the note, not in it. */
function saveOnHost({
  expectedUpdatedAt,
  ...note
}: NoteUpsert & { linkSession?: boolean }): Promise<Note> {
  return localHostRequest<Note>("notes.upsert", { note, expectedUpdatedAt }, true);
}

export async function upsertNote(input: NoteUpsert, parent?: NoteInputWork): Promise<Note> {
  // The first heading names the note, so the stored name and the text never differ.
  const heading = noteHeading(input.body ?? "");
  const note = heading ? { ...input, title: heading } : input;
  const titleError = noteTitleError(note.title ?? "");
  if (titleError) throw new Error(titleError);
  const work = requireNoteWork("notes-upsert", parent);
  try {
    const args = { note };
    return await beginNoteServiceIntent("notes_upsert", args, work).execute(
      () => saveOnHost(note),
      (saved) => {
        publishNoteInputResult(work, saved);
        const previous = cache;
        const previousSummaries = summaryCache;
        invalidateNotes();
        if (previous) cache = [saved, ...previous.filter((item) => item.id !== saved.id)];
        if (previousSummaries)
          summaryCache = [
            summarizeNote(saved),
            ...previousSummaries.filter((item) => item.id !== saved.id),
          ];
        cacheNoteDetail(saved);
      },
    );
  } finally {
    work();
  }
}

export async function deleteNote(
  id: string,
  expectedUpdatedAt?: number,
  parent?: NoteInputWork,
): Promise<void> {
  if (expectedUpdatedAt === undefined) throw new Error(t("Refresh this note before deleting it."));
  const work = requireNoteWork("notes-delete", parent);
  try {
    const args = { id, expectedUpdatedAt };
    await beginNoteServiceIntent("notes_delete", args, work).execute(
      () => localHostRequest<void>("notes.delete", args, true),
      () => {
        forgetNoteImagePaths(id);
        const previous = cache;
        const previousSummaries = summaryCache;
        invalidateNotes();
        if (previous) cache = previous.filter((item) => item.id !== id);
        if (previousSummaries) summaryCache = previousSummaries.filter((item) => item.id !== id);
      },
    );
  } finally {
    work();
  }
}

/** Explicitly associate an existing note with a session; ordinary saves preserve it. */
export async function linkNoteToSession(
  id: string,
  sessionId: string,
  parent?: NoteInputWork,
): Promise<Note> {
  const work = requireNoteWork("notes-link", parent);
  try {
    const args = { id, sessionId };
    return await beginNoteServiceIntent("notes_link_session", args, work).execute(
      async () => {
        const note = await localHostRequest<Note | null>("notes.get", { id });
        if (!note) throw new Error(t("Refresh this note before linking it."));
        return saveOnHost({
          id,
          expectedUpdatedAt: note.updatedAt,
          title: note.title,
          body: note.body,
          tags: note.tags,
          sourceSessionId: sessionId,
          linkSession: true,
          ...(note.sourceCwd ? { sourceCwd: note.sourceCwd } : {}),
        });
      },
      (saved) => {
        publishNoteInputResult(work, saved);
        const previous = cache;
        const previousSummaries = summaryCache;
        invalidateNotes();
        if (previous) cache = previous.map((item) => (item.id === id ? saved : item));
        if (previousSummaries)
          summaryCache = previousSummaries.map((item) =>
            item.id === id ? summarizeNote(saved) : item,
          );
        cacheNoteDetail(saved);
      },
    );
  } finally {
    work();
  }
}

export async function createNote(
  input: {
    title?: string;
    body?: string;
    tags?: string[];
    sourceSessionId?: string;
    sourceCwd?: string;
  },
  parent?: NoteInputWork,
): Promise<Note> {
  const work = requireNoteWork("notes-create", parent);
  try {
    const body = (input.body ?? "").replace(/\r\n?/g, "\n");
    return await upsertNote(
      {
        id: crypto.randomUUID(),
        expectedUpdatedAt: 0,
        title: (input.title ?? noteTitle(body)).slice(0, MAX_TITLE),
        body,
        tags: normalizeNoteTags(input.tags ?? []),
        ...(input.sourceSessionId ? { sourceSessionId: input.sourceSessionId } : {}),
        ...(input.sourceCwd ? { sourceCwd: input.sourceCwd } : {}),
      },
      work,
    );
  } finally {
    work();
  }
}

/** Canonical, case-insensitive tags for storage and filtering. */
export function normalizeNoteTags(tags: readonly string[]): string[] {
  const normalized: string[] = [];
  const seen = new Set<string>();
  for (const input of tags) {
    const tag = input
      .trim()
      .replace(/^#+/, "")
      .replace(/\s+/g, "-")
      .toLowerCase()
      .slice(0, MAX_NOTE_TAG_LENGTH)
      .replace(/-+$/g, "");
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    normalized.push(tag);
    if (normalized.length === MAX_NOTE_TAGS) break;
  }
  return normalized;
}

export function isNoteMentionPath(path: string): boolean {
  return path.startsWith(NOTE_PATH_PREFIX);
}

export function noteMentionLabel(note: NoteMetadata): string {
  return `${NOTE_MENTION_PREFIX}${note.slug}`;
}

export function notesAsProjectFiles(notes: readonly NoteMetadata[]): ProjectFile[] {
  return notes.map((note) => ({
    name: note.title,
    path: `${NOTE_PATH_PREFIX}${note.id}`,
    relative: noteMentionLabel(note),
  }));
}

export function rankNoteFiles(
  notes: readonly NoteMetadata[],
  query: string,
  limit = MAX_NOTE_PICKER,
): RankedFile[] {
  const needle = query.replace(/\/+$/, "").trim().toLowerCase();
  if (!needle) {
    return [...notes]
      .sort((a, b) => (b.contentUpdatedAt ?? b.updatedAt) - (a.contentUpdatedAt ?? a.updatedAt))
      .slice(0, limit)
      .map((note) => ({
        ...notesAsProjectFiles([note])[0]!,
        score: 0,
        positions: [],
      }));
  }

  const scored: { note: NoteMetadata; score: number; positions: number[] }[] = [];
  for (const note of notes) {
    const titleHit = fuzzyMatch(needle, note.title);
    const slugHit = titleHit ? null : fuzzyMatch(needle, note.slug);
    const tagHit =
      titleHit || slugHit
        ? null
        : note.tags.map((tag) => fuzzyMatch(needle.replace(/^#/, ""), tag)).find(Boolean);
    const hit = titleHit ?? slugHit ?? tagHit;
    if (!hit) continue;
    scored.push({
      note,
      score: titleHit ? hit.score + 400 : tagHit ? hit.score + 200 : hit.score,
      positions: titleHit ? hit.positions : [],
    });
  }
  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return (
      (b.note.contentUpdatedAt ?? b.note.updatedAt) - (a.note.contentUpdatedAt ?? a.note.updatedAt)
    );
  });
  return scored.slice(0, limit).map((row) => ({
    ...notesAsProjectFiles([row.note])[0]!,
    score: row.score,
    positions: row.positions,
  }));
}

const HEADING_LINE = /^ {0,3}#[ \t]+(.+?)[ \t]*#*[ \t]*$/;

/** Line index and text of the first level-one heading outside code fences. */
function firstHeading(body: string): { index: number; lines: string[]; title: string } | undefined {
  const lines = body.split("\n");
  let inFence = false;
  for (const [index, line] of lines.entries()) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const match = line.match(HEADING_LINE);
    const title = match ? unwrapMarkdown(match[1]).slice(0, MAX_TITLE) : "";
    if (title) return { index, lines, title };
  }
  return undefined;
}

/** A note's name is its first level-one heading; without one the stored name stands. */
export function noteHeading(body: string): string | undefined {
  return firstHeading(body)?.title;
}

/** Writes a new name into the first level-one heading; a body without one is unchanged. */
export function withNoteHeading(body: string, title: string): string {
  const found = firstHeading(body);
  if (!found) return body;
  const lines = [...found.lines];
  lines[found.index] = `# ${title.trim()}`;
  return lines.join("\n");
}

/** First markdown heading, or the first non-empty prose line. */
export function noteTitle(text: string): string {
  const heading = text.match(/^\s{0,3}#{1,6}\s+(.+)$/m);
  if (heading) {
    const title = unwrapMarkdown(heading[1]).slice(0, MAX_TITLE);
    if (title) return title;
  }
  let inFence = false;
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const trimmed = line.trim();
    if (!trimmed || trimmed === "---") continue;
    const title = unwrapMarkdown(trimmed).slice(0, MAX_TITLE);
    if (title) return title;
  }
  return "Untitled";
}

/** Project display name for a note saved from a session, or null without a project. */
export function noteSourceProject(cwd?: string, labels?: Record<string, string>): string | null {
  if (!cwd || !looksLikeProject(cwd)) return null;
  const name = projectDisplayName(cwd, labels);
  return name || null;
}

export function notePreview(text: string, title: string): string {
  const parts: string[] = [];
  let inFence = false;
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence || /^\s{0,3}#{1,6}\s+/.test(line)) continue;
    const trimmed = line.trim();
    if (!trimmed || trimmed === "---") continue;
    const next = unwrapMarkdown(trimmed.replace(/^[-*+]\s+/, ""));
    if (!next || next === title) continue;
    parts.push(next);
    if (parts.join(" ").length >= 120) break;
  }
  const preview = parts.join(" ");
  if (!preview) return "";
  return truncateGraphemes(preview, 120);
}

export function appendNoteReference(draft: string, title: string, body: string): string {
  const content = body.replace(/\r\n?/g, "\n").trim();
  if (!content) return draft;
  const heading = title.trim() || "Untitled";
  const block = `Note: ${heading}\n\n${content}`;
  const separator =
    draft.length === 0 ? "" : draft.endsWith("\n\n") ? "" : draft.endsWith("\n") ? "\n" : "\n\n";
  return `${draft}${separator}${block}\n\n`;
}

export function noteSlugsInText(text: string): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  NOTE_SLUG_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = NOTE_SLUG_RE.exec(text))) {
    if (isMarkdownBlockquotePosition(text, match.index + match[1].length)) continue;
    const slug = match[2];
    if (!slug || seen.has(slug)) continue;
    seen.add(slug);
    found.push(slug);
  }
  return found;
}

export function injectNotePrompt(text: string, notes: Note[]): string {
  if (notes.length === 0) return text;
  const blocks = notes.map((note) => {
    const heading = note.title.trim() || "Untitled";
    return [`Referenced note "${heading}":`, "", note.body.trim()].join("\n");
  });
  return [text.trimEnd(), "", "---", ...blocks].join("\n");
}

export async function applyNotesToTurn(text: string): Promise<string> {
  const slugs = noteSlugsInText(text);
  if (slugs.length === 0) return text;
  const notes = await loadNoteSummaries();
  const picked: NoteSummary[] = [];
  const seen = new Set<string>();
  for (const slug of slugs) {
    const note = notes.find((item) => item.slug === slug);
    if (!note || seen.has(note.id)) continue;
    seen.add(note.id);
    picked.push(note);
  }
  if (picked.length === 0) return text;
  const details = await Promise.all(picked.map((note) => getNote(note.id)));
  return injectNotePrompt(
    text,
    details.filter((note): note is Note => note !== null),
  );
}

export function noteComposerCard(note: Note): NoteComposerCard {
  return {
    id: note.id,
    slug: note.slug,
    title: note.title,
    body: note.body,
    ...(note.sourceCwd ? { sourceCwd: note.sourceCwd } : {}),
  };
}

export function requestAddNoteToChat(note: Note, targetCwd?: string) {
  if (typeof window === "undefined") return;
  if (!note.body.replace(/\r\n?/g, "\n").trim()) return;
  window.dispatchEvent(
    new CustomEvent<NoteChatRequest>(ADD_NOTE_TO_CHAT_EVENT, {
      detail: {
        ...noteComposerCard(note),
        ...(targetCwd && looksLikeProject(targetCwd) ? { targetCwd } : {}),
      },
    }),
  );
}

export function composeNoteMessage(card: NoteComposerCard | undefined, text: string): string {
  return composeNoteContext(card, text);
}

function unwrapMarkdown(value: string): string {
  return value
    .replace(/!\[[^\]]*]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)]\([^)]*\)/g, "$1")
    .replace(/[*_`]+/g, "")
    .trim();
}
