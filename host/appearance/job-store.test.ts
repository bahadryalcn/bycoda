import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AppearanceJobStore, type AppearanceJobKey } from "./job-store";

let root: string;
let directory: string;
let store: AppearanceJobStore;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "appearance-store-"));
  directory = join(root, "jobs");
  store = new AppearanceJobStore(directory);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(root, { recursive: true, force: true });
});

const newKey = (): AppearanceJobKey => ({
  owner: "a".repeat(64),
  jobId: randomUUID(),
  kind: "image",
});
const record = ({ owner, jobId, kind }: AppearanceJobKey, startedAt = 1) => ({
  owner,
  job: { jobId, kind, name: "Lake", prompt: "A lake", status: "running" as const, startedAt },
});
async function saveImage(key: AppearanceJobKey) {
  const path = join(root, "drawn.png");
  await writeFile(path, "image");
  await store.saveResult(key, { design: { kind: "image", name: "Background", path } });
}
const base = (key: AppearanceJobKey) => `${key.owner}.${key.jobId}.${key.kind}`;

it("has no jobs before the first one, and loads the oldest first", async () => {
  expect(await store.load()).toEqual([]);
  const [newer, older] = [newKey(), newKey()];
  await store.saveRecord(newer, record(newer, 2));
  await store.saveRecord(older, record(older, 1));
  expect(await store.load()).toEqual([
    { key: older, record: record(older, 1) },
    { key: newer, record: record(newer, 2) },
  ]);
});

it("moves a drawn image in and needs both the image and its result file", async () => {
  const key = newKey();
  await store.saveRecord(key, record(key));
  await saveImage(key);
  expect(await readdir(root)).not.toContain("drawn.png");
  const path = join(directory, `${base(key)}.png`);
  expect((await store.readResult(key))?.design?.path).toBe(path);
  expect(await readFile(path, "utf8")).toBe("image");
  await rm(path);
  expect(await store.readResult(key)).toBeUndefined();
});

it("never returns a path outside its own job", async () => {
  const key = newKey();
  for (const path of ["../../secret.png", join(root, "secret.png"), `${base(newKey())}.png`]) {
    await saveImage(key);
    await writeFile(
      join(directory, `${base(key)}.result.json`),
      JSON.stringify({ design: { kind: "image", name: "Background", path } }),
    );
    expect(await store.readResult(key)).toBeUndefined();
  }
});

it("treats a record that names another job as damaged", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const [key, other] = [newKey(), newKey()];
  await store.saveRecord(key, record(other));
  expect(await store.load()).toEqual([{ key, record: undefined }]);
});

it("removes the files of a removed job and an unfinished write, and nothing else", async () => {
  const [kept, removed] = [newKey(), newKey()];
  await store.saveRecord(kept, record(kept));
  await saveImage(kept);
  // A crash right after the record was deleted.
  await saveImage(removed);
  await writeFile(join(directory, ".123-0123456789ab.tmp"), "partial");
  await writeFile(join(directory, "notes.txt"), "not ours");
  expect((await store.load()).map(({ key }) => key)).toEqual([kept]);
  expect((await readdir(directory)).sort()).toEqual(
    [`${base(kept)}.json`, `${base(kept)}.png`, `${base(kept)}.result.json`, "notes.txt"].sort(),
  );
  await store.remove(kept);
  expect(await readdir(directory)).toEqual(["notes.txt"]);
});
