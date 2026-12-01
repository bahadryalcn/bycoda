import { lstat, readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import {
  AppearanceJobResultSchema,
  AppearanceJobSchema,
} from "../../src/shared/model/host-contracts/appearance";
import { validateGeneratedImage } from "../social/social-image-core";
import { readStateFile, writeFileAtomic } from "../storage/atomic-write";

type AppearanceJob = z.infer<typeof AppearanceJobSchema>;
type AppearanceJobResult = z.infer<typeof AppearanceJobResultSchema>;

/** Names one job's files. `owner` is a digest, so a file name never holds a credential. */
export type AppearanceJobKey = { owner: string; jobId: string; kind: AppearanceJob["kind"] };

const RecordSchema = z.strictObject({
  version: z.literal(1),
  owner: z.string().regex(/^[0-9a-f]{64}$/),
  job: AppearanceJobSchema,
  finishedAt: z.number().optional(),
  /** When the app first read the result. It may still be the only copy, so it is kept. */
  readAt: z.number().optional(),
});
export type AppearanceJobRecord = Omit<z.infer<typeof RecordSchema>, "version">;

/** Since when no known device can open an owner's jobs. */
const UnreachableSchema = z.record(z.string().regex(/^[0-9a-f]{64}$/), z.number());
const UNREACHABLE = "unreachable.json";

const MAX_RECORD_BYTES = 64 * 1024;
/** A scene has up to 2 MiB of characters, and JSON writes a character in up to 6 bytes. */
const MAX_RESULT_BYTES = 13 * 1024 * 1024;
/** The limit of `validateGeneratedImage`, checked before the file is read. */
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const IMAGE_TYPES = ["png", "jpg"] as const;

const FILE =
  /^([0-9a-f]{64})\.([0-9a-f-]{36})\.(themes|image|scene|motion)\.(json|result\.json|png|jpg)$/;
/** What a crash in the middle of `writeFileAtomic` leaves behind. */
const TEMPORARY = /^\.\d+-[0-9a-f]{12}\.tmp$/;

const baseName = ({ owner, jobId, kind }: AppearanceJobKey) => `${owner}.${jobId}.${kind}`;

/** Whether it is a file of at most `limit` bytes; never a link. `undefined` when it is missing. */
async function isFileUpTo(path: string, limit: number): Promise<boolean | undefined> {
  try {
    const file = await lstat(path);
    return file.isFile() && file.size <= limit;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

/** `undefined` when it is missing or is not an image the Host accepts. Read errors throw. */
async function readImage(path: string) {
  if (!(await isFileUpTo(path, MAX_IMAGE_BYTES))) return undefined;
  const bytes = await readFile(path);
  try {
    validateGeneratedImage(bytes);
  } catch {
    return undefined;
  }
  const type: (typeof IMAGE_TYPES)[number] = bytes[0] === 0xff ? "jpg" : "png";
  return { bytes, type };
}

/**
 * Generation jobs on disk. Each job has its own files: a small record and its result. The result
 * of an image job is the image itself, so one write saves all of it. A damaged file therefore
 * never affects another job. The record is written before any provider work starts and deleted
 * first, so files without a record belong to a removed job.
 */
export class AppearanceJobStore {
  constructor(private readonly directory: string) {}

  /** Every stored job, oldest first. `record` is missing when it is damaged or unreadable. */
  async load(): Promise<{ key: AppearanceJobKey; record?: AppearanceJobRecord }[]> {
    let names: string[];
    try {
      names = await readdir(this.directory);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    const present = new Set(names);
    const jobs: { key: AppearanceJobKey; record?: AppearanceJobRecord }[] = [];
    for (const name of names) {
      const match = FILE.exec(name);
      if (!match) {
        if (TEMPORARY.test(name)) await this.discard(name);
        continue;
      }
      const key = { owner: match[1], jobId: match[2], kind: match[3] as AppearanceJob["kind"] };
      if (match[4] !== "json") {
        if (!present.has(`${baseName(key)}.json`)) await this.discard(name);
        continue;
      }
      const path = join(this.directory, name);
      try {
        if ((await isFileUpTo(path, MAX_RECORD_BYTES)) === false) {
          console.error("Damaged appearance job record: not a file, or too large");
          jobs.push({ key });
          continue;
        }
        const state = await readStateFile(
          path,
          (text) => {
            const { version: _version, ...record } = RecordSchema.parse(JSON.parse(text));
            const { owner, job } = record;
            if (owner !== key.owner || job.jobId !== key.jobId || job.kind !== key.kind)
              throw new Error("The record belongs to another job");
            return record;
          },
          { quarantine: false },
        );
        if (state.status === "corrupt")
          console.error("Damaged appearance job record:", state.error);
        if (state.status !== "missing") jobs.push({ key, record: state.value });
      } catch (error) {
        console.error("Could not read an appearance job record:", error);
        jobs.push({ key });
      }
    }
    return jobs.sort((a, b) => (a.record?.job.startedAt ?? 0) - (b.record?.job.startedAt ?? 0));
  }

  async saveRecord(key: AppearanceJobKey, record: AppearanceJobRecord): Promise<void> {
    await writeFileAtomic(
      join(this.directory, `${baseName(key)}.json`),
      JSON.stringify({ version: 1, ...record }),
      { mode: 0o600 },
    );
  }

  /** `keepSource`: the app may be reading the drawn image right now, so it is only copied. */
  async saveResult(
    key: AppearanceJobKey,
    result: AppearanceJobResult,
    { keepSource = false } = {},
  ): Promise<void> {
    const base = join(this.directory, baseName(key));
    if (key.kind !== "image") {
      await writeFileAtomic(`${base}.result.json`, JSON.stringify(result), { mode: 0o600 });
      return;
    }
    const source = result.design?.path;
    const image = source && (await readImage(source));
    if (!image) throw new Error("The drawn image is missing or damaged");
    await writeFileAtomic(`${base}.${image.type}`, image.bytes, { mode: 0o600 });
    if (!keepSource) await rm(source, { force: true }).catch(() => undefined);
  }

  /** Whether a result that is not saved can still be used: its drawn image has to be intact. */
  async isUsable({ design }: AppearanceJobResult): Promise<boolean> {
    return !design?.path || !!(await readImage(design.path));
  }

  /** `undefined` when the result is missing or damaged. Other read errors throw. */
  async readResult(key: AppearanceJobKey): Promise<AppearanceJobResult | undefined> {
    const base = join(this.directory, baseName(key));
    if (key.kind === "image") {
      for (const type of IMAGE_TYPES) {
        const path = `${base}.${type}`;
        if ((await readImage(path))?.type === type)
          return { design: { kind: "image", name: "Background", path } };
      }
      return undefined;
    }
    const path = `${base}.result.json`;
    if (!(await isFileUpTo(path, MAX_RESULT_BYTES))) return undefined;
    const state = await readStateFile(
      path,
      (text) => AppearanceJobResultSchema.parse(JSON.parse(text)),
      { quarantine: false },
    );
    // Only an image job has a file of its own, so no other result may name one.
    return state.status === "ok" && !state.value.design?.path ? state.value : undefined;
  }

  /** Damaged times count as none. Their period then starts again, so nothing is deleted early. */
  async readUnreachable(): Promise<Record<string, number>> {
    const path = join(this.directory, UNREACHABLE);
    if (!(await isFileUpTo(path, MAX_RECORD_BYTES))) return {};
    const state = await readStateFile(path, (text) => UnreachableSchema.parse(JSON.parse(text)), {
      quarantine: false,
    });
    return state.value ?? {};
  }

  async saveUnreachable(since: Record<string, number>): Promise<void> {
    await writeFileAtomic(join(this.directory, UNREACHABLE), JSON.stringify(since), {
      mode: 0o600,
    });
  }

  /** The job is gone once its record is. `load` removes any file that stays behind. */
  async remove(key: AppearanceJobKey): Promise<void> {
    const base = baseName(key);
    await rm(join(this.directory, `${base}.json`), { force: true });
    for (const extension of ["result.json", "png", "jpg"])
      await this.discard(`${base}.${extension}`);
  }

  private async discard(name: string): Promise<void> {
    await rm(join(this.directory, name), { force: true }).catch((error: unknown) =>
      console.error("Could not remove an appearance job file:", error),
    );
  }
}
