import { randomUUID } from "node:crypto";
import type {
  LibraryAddInput,
  LibraryItem,
  LibraryListResult,
} from "../../../src/features/social/model/publishingKit";
import type { SocialMedia } from "../../../src/features/social/model/social";
import { exact, finite, str, url } from "../core/social-helpers";
import type { SocialActionContext, SocialActionModule } from "../core/social-actions";
import type { SocialAudienceStore } from "../store/social-audience-store";
import { allRecords, kitProject, kitScope } from "./kit-scope";

const LIBRARY_LIMIT = 2000;
const DEFAULT_PAGE = 50;
const MAX_PAGE = 100;
const MEDIA_KINDS: readonly SocialMedia["kind"][] = ["image", "video", "document", "audio"];
const SOURCES: readonly LibraryItem["source"][] = ["upload", "studio", "clip", "post"];

function mediaKind(value: unknown): SocialMedia["kind"] {
  const kind = MEDIA_KINDS.find((item) => item === value);
  if (!kind) throw new Error("Invalid media kind.");
  return kind;
}

function parseMedia(raw: unknown): SocialMedia {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Invalid media.");
  const media = raw as Record<string, unknown>;
  exact(media, ["kind", "url", "uploadId", "alt", "title"]);
  if (media.url === undefined && media.uploadId === undefined)
    throw new Error("Media needs an HTTPS URL or a host upload.");
  if (
    media.uploadId !== undefined &&
    (typeof media.uploadId !== "string" || !/^[a-f0-9-]{36}$/.test(media.uploadId))
  )
    throw new Error("Invalid media upload ID.");
  return {
    kind: mediaKind(media.kind),
    ...(media.url !== undefined ? { url: url(media.url, "media URL") } : {}),
    ...(media.uploadId !== undefined ? { uploadId: media.uploadId as string } : {}),
    ...(media.alt ? { alt: str(media.alt, "alt text", 1000) } : {}),
    ...(media.title ? { title: str(media.title, "document title", 58) } : {}),
  };
}

export function parseTags(raw: unknown): string[] {
  if (!Array.isArray(raw) || raw.length > 20) throw new Error("Use at most 20 tags.");
  return [...new Set(raw.map((tag) => str(tag, "tag", 40)))];
}

/** The upload must still exist: in this owner's media custody, or as readable Host media. */
async function assertUpload(ctx: SocialActionContext, id: string): Promise<void> {
  const managed = (await ctx.service
    .call(ctx.principal, "media.status", { id })
    // Media of another owner device or of a program has no status here; its bytes decide.
    .catch(() => undefined)) as { state?: string } | undefined;
  if (managed?.state === "active") return;
  if (!managed)
    try {
      await ctx.service.readOwnerMedia(ctx.principal, id);
      return;
    } catch {
      // The owner needs the outcome, not a file system path.
    }
  throw new Error("This upload is no longer available on this host. Upload the file again.");
}

function optionalNumber(value: unknown, field: string, minimum: number, maximum: number) {
  return value === undefined ? undefined : finite(value, field, minimum, maximum);
}

/**
 * Stores one item. The record holds `media.uploadId`, so the media custody triggers keep the file
 * while the item exists. Studio and clip results use it after they registered their upload.
 */
export async function addLibraryItem(
  store: SocialAudienceStore,
  now: number,
  input: LibraryAddInput,
): Promise<LibraryItem> {
  return await store.transaction(async () => {
    if ((await allRecords(store, "library-item", LIBRARY_LIMIT)).length >= LIBRARY_LIMIT)
      throw new Error(
        `The media library holds at most ${LIBRARY_LIMIT} items. Delete some items first.`,
      );
    const item: LibraryItem = {
      id: randomUUID(),
      name: input.name,
      ...(input.projectId ? { projectId: input.projectId } : {}),
      media: input.media,
      source: input.source ?? "upload",
      ...(input.width !== undefined ? { width: input.width } : {}),
      ...(input.height !== undefined ? { height: input.height } : {}),
      ...(input.durationSeconds !== undefined ? { durationSeconds: input.durationSeconds } : {}),
      tags: input.tags ?? [],
      createdAt: now,
    };
    return await store.putRecord("library-item", item.id, item);
  });
}

const cursorOf = (item: LibraryItem) => `${item.createdAt}:${item.id}`;
function parseCursor(value: unknown): { at: number; id: string } {
  const match = /^(\d{1,16}):([\w-]{1,100})$/.exec(str(value, "library cursor", 200));
  if (!match) throw new Error("Invalid library cursor.");
  return { at: Number(match[1]), id: match[2] };
}
const newestFirst = (a: { at: number; id: string }, b: { at: number; id: string }) =>
  b.at - a.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const position = (item: LibraryItem) => ({ at: item.createdAt, id: item.id });

export const mediaLibraryActions: SocialActionModule = {
  "library.list": {
    readOnly: true,
    ownerOnly: false,
    tool: true,
    run: async (ctx, input): Promise<LibraryListResult> => {
      exact(input, ["projectId", "kind", "query", "cursor", "limit"]);
      const scope = await kitScope(ctx, input.projectId);
      const kind = input.kind === undefined ? undefined : mediaKind(input.kind);
      if (
        input.query !== undefined &&
        (typeof input.query !== "string" || input.query.length > 200)
      )
        throw new Error("Invalid library search.");
      const query = (input.query as string | undefined)?.trim().toLocaleLowerCase();
      const after = input.cursor === undefined ? undefined : parseCursor(input.cursor);
      const limit = Math.floor(finite(input.limit ?? DEFAULT_PAGE, "page limit", 1, MAX_PAGE));
      const items = (await allRecords(ctx.store, "library-item", LIBRARY_LIMIT))
        .filter(
          (item) =>
            scope.includes(item) &&
            (!kind || item.media.kind === kind) &&
            (!query ||
              [item.name, ...item.tags].some((text) => text.toLocaleLowerCase().includes(query))) &&
            (!after || newestFirst(after, position(item)) < 0),
        )
        .sort((a, b) => newestFirst(position(a), position(b)));
      const page = items.slice(0, limit);
      return {
        items: page,
        ...(items.length > page.length ? { next: cursorOf(page[page.length - 1]) } : {}),
      };
    },
  },
  "library.add": {
    readOnly: false,
    ownerOnly: true,
    run: async (ctx, input) => {
      exact(input, [
        "name",
        "media",
        "projectId",
        "source",
        "width",
        "height",
        "durationSeconds",
        "tags",
      ]);
      const name = str(input.name, "media name", 200);
      const media = parseMedia(input.media);
      const source = SOURCES.find((item) => item === (input.source ?? "upload"));
      if (!source) throw new Error("Invalid media source.");
      const add: LibraryAddInput = {
        name,
        media,
        source,
        projectId: await kitProject(ctx, input.projectId),
        width: optionalNumber(input.width, "media width", 1, 100_000),
        height: optionalNumber(input.height, "media height", 1, 100_000),
        durationSeconds: optionalNumber(input.durationSeconds, "media duration", 0, 7 * 86_400),
        tags: parseTags(input.tags ?? []),
      };
      if (media.uploadId) await assertUpload(ctx, media.uploadId);
      return await addLibraryItem(ctx.store, ctx.now(), add);
    },
  },
  "library.update": {
    readOnly: false,
    ownerOnly: true,
    run: async (ctx, input) => {
      exact(input, ["id", "name", "tags"]);
      const id = str(input.id, "library item", 100);
      const name = input.name === undefined ? undefined : str(input.name, "media name", 200);
      const tags = input.tags === undefined ? undefined : parseTags(input.tags);
      return await ctx.store.transaction(async () => {
        const item = await ctx.store.getRecord("library-item", id);
        if (!item) throw new Error("Library item not found.");
        return await ctx.store.putRecord("library-item", id, {
          ...item,
          ...(name !== undefined ? { name } : {}),
          ...(tags ? { tags } : {}),
        });
      });
    },
  },
  "library.delete": {
    readOnly: false,
    ownerOnly: true,
    run: async (ctx, input) => {
      exact(input, ["id"]);
      return {
        deleted: await ctx.store.deleteRecord("library-item", str(input.id, "library item", 100)),
      };
    },
  },
};
