import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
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
/** A 2x1 PNG header is enough for the Host's image check. */
function png(size = 32): Buffer {
  const bytes = Buffer.alloc(size);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(bytes);
  bytes.write("IHDR", 12);
  bytes.writeUInt32BE(2, 16);
  bytes.writeUInt32BE(1, 20);
  return bytes;
}
const record = ({ owner, jobId, kind }: AppearanceJobKey, startedAt = 1) => ({
  owner,
  job: { jobId, kind, name: "Lake", prompt: "A lake", status: "running" as const, startedAt },
});
async function saveImage(key: AppearanceJobKey) {
  const path = join(root, "drawn.png");
  await writeFile(path, png());
  await store.saveResult(key, { design: { kind: "image", name: "Background", path } });
  return join(directory, `${base(key)}.png`);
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

it("saves a drawn image in one write, as the whole result", async () => {
  const key = newKey();
  const path = await saveImage(key);
  expect(await readdir(root)).not.toContain("drawn.png");
  expect(await readdir(directory)).toEqual([`${base(key)}.png`]);
  expect(await store.readResult(key)).toEqual({
    design: { kind: "image", name: "Background", path },
  });
  expect(await readFile(path)).toEqual(png());
  await rm(path);
  expect(await store.readResult(key)).toBeUndefined();
});

it("keeps the drawn image when the app may still read it, and never saves a damaged one", async () => {
  const key = newKey();
  const path = join(root, "drawn.png");
  const result = { design: { kind: "image" as const, name: "Background", path } };
  await writeFile(path, "");
  expect(await store.isUsable(result)).toBe(false);
  await expect(store.saveResult(key, result)).rejects.toThrow("missing or damaged");
  expect(await store.readResult(key)).toBeUndefined();
  await writeFile(path, png());
  expect(await store.isUsable(result)).toBe(true);
  await store.saveResult(key, result, { keepSource: true });
  expect(await readFile(path)).toEqual(png());
});

it("refuses an empty, oversized or wrong image, and anything that is not a file", async () => {
  const key = newKey();
  const path = await saveImage(key);
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, 0, 1, 0, 2, ...Array(20).fill(0)]);
  for (const bytes of [
    Buffer.alloc(0),
    png(5 * 1024 * 1024 + 1),
    Buffer.from("<html>not an image</html>"),
    jpeg,
  ]) {
    await writeFile(path, bytes);
    expect(await store.readResult(key)).toBeUndefined();
  }
  await rm(path);
  await mkdir(path);
  expect(await store.readResult(key)).toBeUndefined();
});

it("never follows a link to another file", async ({ skip }) => {
  const key = newKey();
  const path = await saveImage(key);
  const outside = join(root, "outside.png");
  await writeFile(outside, png());
  await rm(path);
  try {
    await symlink(outside, path, "file");
  } catch (error) {
    // Windows allows file links only with a special permission.
    if ((error as NodeJS.ErrnoException).code === "EPERM") skip();
    throw error;
  }
  expect(await store.readResult(key)).toBeUndefined();
});

it("refuses oversized JSON and a path in a result that has no image", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const key: AppearanceJobKey = { ...newKey(), kind: "scene" };
  const file = join(directory, `${base(key)}.result.json`);
  const design = { kind: "scene" as const, name: "Lake", html: "<canvas></canvas>" };
  await store.saveResult(key, { design });
  expect(await store.readResult(key)).toEqual({ design });
  await writeFile(file, JSON.stringify({ design }) + " ".repeat(13 * 1024 * 1024));
  expect(await store.readResult(key)).toBeUndefined();
  await writeFile(file, JSON.stringify({ design: { ...design, path: join(root, "secret.png") } }));
  expect(await store.readResult(key)).toBeUndefined();

  await writeFile(
    join(directory, `${base(key)}.json`),
    JSON.stringify({ version: 1, ...record(key) }) + " ".repeat(64 * 1024),
  );
  expect(await store.load()).toEqual([{ key }]);
});

it("reads the largest allowed scene, even when JSON has to escape every character", async () => {
  const key: AppearanceJobKey = { ...newKey(), kind: "scene" };
  const html = "\u0001".repeat(2_097_152);
  await store.saveResult(key, { design: { kind: "scene", name: "Lake", html } });
  expect((await store.readResult(key))?.design?.html === html).toBe(true);
});

it("keeps when owners went out of reach, and treats damaged times as none", async () => {
  expect(await store.readUnreachable()).toEqual({});
  await store.saveUnreachable({ ["a".repeat(64)]: 5 });
  expect(await store.readUnreachable()).toEqual({ ["a".repeat(64)]: 5 });
  await writeFile(join(directory, "unreachable.json"), "{");
  expect(await store.readUnreachable()).toEqual({});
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
    [`${base(kept)}.json`, `${base(kept)}.png`, "notes.txt"].sort(),
  );
  await store.remove(kept);
  expect(await readdir(directory)).toEqual(["notes.txt"]);
});
