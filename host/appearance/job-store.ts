import { readdir, readFile, rm, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { z } from "zod";
import {
  AppearanceJobResultSchema,
  AppearanceJobSchema,
} from "../../src/shared/model/host-contracts/appearance";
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

const FILE =
  /^([0-9a-f]{64})\.([0-9a-f-]{36})\.(themes|image|scene|motion)\.(json|result\.json|png|jpg)$/;
/** What a crash in the middle of `writeFileAtomic` leaves behind. */
const TEMPORARY = /^\.\d+-[0-9a-f]{12}\.tmp$/;

const baseName = ({ owner, jobId, kind }: AppearanceJobKey) => `${owner}.${jobId}.${kind}`;

/**
 * Generation jobs on disk. Each job has its own files: a small record, its result and its image.
 * A damaged file therefore never affects another job. The record is written before any provider
 * work starts and deleted first, so files without a record belong to a removed job.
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
      try {
        const state = await readStateFile(
          join(this.directory, name),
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

  /** Moves a drawn image in first, so a saved result never points at a missing file. */
  async saveResult(key: AppearanceJobKey, result: AppearanceJobResult): Promise<void> {
    const source = result.design?.path;
    let stored = result;
    if (source && result.design) {
      const name = `${baseName(key)}.${source.toLowerCase().endsWith(".jpg") ? "jpg" : "png"}`;
      await writeFileAtomic(join(this.directory, name), await readFile(source), { mode: 0o600 });
      stored = { ...result, design: { ...result.design, path: name } };
    }
    await writeFileAtomic(
      join(this.directory, `${baseName(key)}.result.json`),
      JSON.stringify(stored),
      { mode: 0o600 },
    );
    if (source) await rm(source, { force: true }).catch(() => undefined);
  }

  /** `undefined` when the result or its image is missing or damaged. Other read errors throw. */
  async readResult(key: AppearanceJobKey): Promise<AppearanceJobResult | undefined> {
    const base = baseName(key);
    const state = await readStateFile(
      join(this.directory, `${base}.result.json`),
      (text) => AppearanceJobResultSchema.parse(JSON.parse(text)),
      { quarantine: false },
    );
    if (state.status !== "ok") return undefined;
    const { design } = state.value;
    if (!design?.path) return state.value;
    // Only this job's own image, whatever the file says.
    if (design.path !== `${base}.png` && design.path !== `${base}.jpg`) return undefined;
    const path = join(this.directory, basename(design.path));
    try {
      if (!(await stat(path)).isFile()) return undefined;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
    return { ...state.value, design: { ...design, path } };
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
