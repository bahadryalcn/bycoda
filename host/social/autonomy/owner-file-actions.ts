// oxlint-disable-next-line no-restricted-imports -- the export is the owner's new file, created with "wx" and never read back; an atomic rename could replace an existing file
import { readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join } from "node:path";
import { AUDIENCE_IMPORT_MAX_BYTES } from "../../../src/features/social/model/socialContactImport";
import { importAudience, type ImportResult } from "../audience/audience-import";
import { exportPeople } from "../audience/audience-people";
import { clipHost } from "../clips/clip-runtime";
import { addHostFile } from "../clips/clip-studio";
import type { SocialActionContext, SocialActionModule } from "../core/social-actions";
import { exact, str } from "../core/social-helpers";
import { kitProject } from "../publishing/kit-scope";
import { parseTags } from "../publishing/media-library";

/**
 * Files on this computer that a conversation names instead of the owner's file picker. They run
 * only through `owner.run`, whose question shows the resolved path.
 */
function assertFromChat(ctx: SocialActionContext) {
  ctx.service.owner(ctx.principal);
  if (!ctx.principal.actorId.startsWith("owner-chat:"))
    throw new Error("Choose the file in the app.");
}

/** A full path on a local drive. A network path would contact its server before the owner answers. */
function localPath(value: unknown): string {
  const path = str(value, "file path", 1000);
  if (!isAbsolute(path) || /^[\\/]{2}/.test(path))
    throw new Error("Give the full path of a file on this computer.");
  return path;
}

/** What the owner reviews: the real file behind the path, its size and its last change. */
export async function hostFileFacts(value: unknown) {
  const path = localPath(value);
  const file = await realpath(path).catch(() => undefined);
  // A link may lead to a network folder, which this feature does not read.
  const found =
    file && !/^[\\/]{2}/.test(file) ? await stat(file).catch(() => undefined) : undefined;
  if (!file || !found?.isFile())
    throw new Error(`${basename(path)} was not found on this computer.`);
  return { file, bytes: found.size, modifiedAt: Math.trunc(found.mtimeMs) };
}

/** The new file an export writes. An existing file is never replaced. */
export async function newExportFile(value: unknown): Promise<string> {
  const path = localPath(value);
  if (extname(path).toLowerCase() !== ".json")
    throw new Error("Give a file name that ends in .json.");
  const folder = await realpath(dirname(path)).catch(() => undefined);
  if (!folder || /^[\\/]{2}/.test(folder)) throw new Error("The export folder was not found.");
  const file = join(folder, basename(path));
  if (await stat(file).catch(() => undefined))
    throw new Error(`${basename(path)} already exists. Choose another name.`);
  return file;
}

export const ownerFileActions: SocialActionModule = {
  "library.addFile": {
    readOnly: false,
    ownerOnly: true,
    run: async (ctx, input) => {
      exact(input, ["path", "name", "projectId", "tags", "alt"]);
      assertFromChat(ctx);
      const { file } = await hostFileFacts(input.path);
      return await addHostFile(clipHost(ctx.service).runtime, ctx.store, ctx.now, {
        actorId: ctx.principal.actorId,
        file,
        name: input.name === undefined ? basename(file) : str(input.name, "media name", 200),
        projectId: await kitProject(ctx, input.projectId),
        tags: parseTags(input.tags ?? []),
        ...(input.alt === undefined ? {} : { alt: str(input.alt, "alt text", 1000) }),
      });
    },
  },
  "people.exportFile": {
    readOnly: false,
    ownerOnly: true,
    run: async (ctx, input) => {
      exact(input, ["path", "personId", "listId"]);
      assertFromChat(ctx);
      const file = await newExportFile(input.path);
      const { path: _path, ...scope } = input;
      // people.export has no page for a filtered list and would return everyone instead.
      if (scope.listId !== undefined) {
        const list = await ctx.store.getList(str(scope.listId, "list", 300));
        if (list?.kind !== "static")
          throw new Error("Only a list with fixed members can be exported.");
      }
      const people: unknown[] = [];
      let cursor: string | undefined;
      do {
        const page: { json: string; next?: string } = await exportPeople(ctx, {
          ...scope,
          ...(cursor ? { cursor } : {}),
        });
        people.push(...(JSON.parse(page.json) as { people: unknown[] }).people);
        cursor = page.next;
      } while (cursor);
      try {
        // "wx": a file that appeared meanwhile is never replaced.
        await writeFile(file, JSON.stringify({ exportedAt: ctx.now(), people }, null, 2), {
          flag: "wx",
          mode: 0o600,
        });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST")
          throw new Error(`${basename(file)} already exists. Choose another name.`, {
            cause: error,
          });
        await rm(file, { force: true }).catch(() => undefined);
        throw new Error("The export file could not be written.", { cause: error });
      }
      // Personal data goes to the owner's file, not into the conversation.
      return { file, people: people.length };
    },
  },
  "audience.importFile": {
    readOnly: false,
    ownerOnly: true,
    run: async (ctx, input): Promise<ImportResult> => {
      exact(input, ["path", "mapping", "accountId", "listId"]);
      assertFromChat(ctx);
      const { path, ...rest } = input;
      const { file, bytes } = await hostFileFacts(path);
      const format = extname(file).toLowerCase().slice(1);
      if (!["csv", "xlsx", "json"].includes(format))
        throw new Error("Import a .csv, .xlsx or .json file.");
      if (bytes > AUDIENCE_IMPORT_MAX_BYTES) throw new Error("The file is larger than 5 MiB.");
      const content = await readFile(file, format === "xlsx" ? "base64" : "utf8");
      return await importAudience(ctx, { ...rest, format, content });
    },
  },
};
