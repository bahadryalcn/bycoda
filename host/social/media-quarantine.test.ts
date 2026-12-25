import { afterEach, expect, it, vi } from "vitest";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HostStore } from "../store";
import { SocialMediaCustody } from "./media-custody";
import { SocialMediaQuarantine } from "./media-quarantine";
import { SocialVideoUploads } from "./social-media";

const DAY_MS = 86_400_000;
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const dispose of cleanup.splice(0).reverse()) await dispose();
});

function createGate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { pause: () => opened, release: () => open() };
}

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

async function fixture(pause?: () => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), "social-quarantine-"));
  const store = new HostStore(join(directory, "host.db"));
  await store.ready;
  await store.db
    .exec(`CREATE TABLE social_records(kind TEXT,id TEXT,value TEXT,PRIMARY KEY(kind,id));
    CREATE TABLE social_jobs(id TEXT PRIMARY KEY,value TEXT);
    CREATE TABLE social_jobs_cold(id TEXT PRIMARY KEY,value TEXT);
    CREATE TABLE social_programs(id TEXT PRIMARY KEY,value TEXT);
    CREATE TABLE social_occurrences(id TEXT PRIMARY KEY,value TEXT);`);
  const custody = new SocialMediaCustody(store, directory, pause);
  await custody.initialize();
  if (!pause) await custody.reconciled();
  const quarantine = new SocialMediaQuarantine(store, directory, custody);
  cleanup.push(async () => {
    await custody.reconciled().catch(() => undefined);
    await store.close();
    await rm(directory, { recursive: true, force: true });
  });
  return { directory, store, custody, quarantine };
}

/** Registers an owned upload, releases its owner claim, and ages the file past retention. */
async function unownedUpload(f: Awaited<ReturnType<typeof fixture>>) {
  const id = randomUUID();
  const scope = { accountId: "owner:a" };
  await f.custody.registerManagedUpload(scope, id, Buffer.from("unowned"));
  const path = join(f.directory, "media", id);
  const old = new Date(Date.now() - 8 * DAY_MS);
  await utimes(path, old, old);
  return { id, scope, path };
}

const stateOf = async (f: Awaited<ReturnType<typeof fixture>>, id: string) =>
  (await f.store.db.prepare("SELECT state FROM social_media_files WHERE id=?").get(id))!.state;

it("deletes a partial upload its sender abandoned and leaves one that is still arriving", async () => {
  const f = await fixture();
  const uploads = new SocialVideoUploads(f.directory);
  const begin = async () =>
    (await uploads.call("owner", { mode: "begin", size: 64 }, "clip-source")).uploadId;
  const [abandoned, arriving] = [await begin(), await begin()];
  const staging = join(f.directory, "media", "incoming");
  const old = new Date(Date.now() - 61 * 60_000);
  await utimes(join(staging, abandoned), old, old);
  await f.quarantine.sweep();
  expect(await readdir(staging)).toEqual([arriving]);
});

it("sweep waits for the reference rebuild before retiring an unowned upload", async () => {
  const gate = createGate();
  const f = await fixture(gate.pause);
  cleanup.push(async () => gate.release());
  const { id } = await unownedUpload(f);
  // Only a non-empty batch reaches the gate, so this row keeps the rebuild paused.
  await f.store.db
    .prepare("INSERT INTO social_jobs VALUES (?,?)")
    .run("plain", JSON.stringify({ id: "plain" }));
  await f.custody.initialize();

  let swept = false;
  const sweep = f.quarantine.sweep().then(() => {
    swept = true;
  });
  await flush();
  await flush();
  expect(swept).toBe(false);
  expect(await stateOf(f, id)).toBe("active");

  gate.release();
  await sweep;
  expect(await stateOf(f, id)).toBe("quarantined");
});

it("sweep skips the pass when the rebuild failed and keeps the upload", async () => {
  const f = await fixture(async () => {
    throw new Error("rebuild stopped");
  });
  const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const { id, scope } = await unownedUpload(f);
  await f.store.db
    .prepare("INSERT INTO social_jobs VALUES (?,?)")
    .run("plain", JSON.stringify({ id: "plain" }));
  await f.custody.initialize();
  await expect(f.custody.reconciled()).rejects.toThrow("rebuild stopped");

  await expect(f.quarantine.sweep()).resolves.toBeUndefined();
  expect(await stateOf(f, id)).toBe("active");
  await expect(f.quarantine.quarantine(scope, id, 1)).rejects.toThrow("rebuild stopped");
  expect(await stateOf(f, id)).toBe("active");
  expect(errors).toHaveBeenCalled();
});

it("manual quarantine waits for the rebuild before checking owners", async () => {
  const gate = createGate();
  const f = await fixture(gate.pause);
  cleanup.push(async () => gate.release());
  const { id, scope } = await unownedUpload(f);
  await f.store.db
    .prepare("INSERT INTO social_jobs VALUES (?,?)")
    .run("plain", JSON.stringify({ id: "plain" }));
  await f.custody.initialize();
  // Release the upload owner first so only the rebuild gate decides the outcome.
  await f.custody.releaseLogicalClaim(
    scope,
    id,
    { ownerKind: "upload", ownerId: scope.accountId, claimId: id },
    1,
  );

  let settled = false;
  const request = f.quarantine.quarantine(scope, id, 2).then((status) => {
    settled = true;
    return status;
  });
  await flush();
  expect(settled).toBe(false);
  expect(await stateOf(f, id)).toBe("active");

  gate.release();
  await expect(request).resolves.toMatchObject({ state: "quarantined", activeClaims: 0 });
});

const mp4 = Buffer.from([0, 0, 0, 20, 102, 116, 121, 112, 105, 115, 111, 109, 0, 0, 0, 0]);

/** Uploads a video in two chunks through the production finish path into custody. */
async function uploadVideo(f: Awaited<ReturnType<typeof fixture>>, uploads: SocialVideoUploads) {
  const scope = { accountId: "owner:a" };
  const finish = {
    registerVideo: (id: string, staged: string, size: number, sha256: string) =>
      f.custody.registerStagedUpload(scope, id, staged, size, sha256),
  };
  const { uploadId } = await uploads.call("a", { mode: "begin", size: mp4.length });
  for (const offset of [0, 8])
    await uploads.call("a", {
      mode: "chunk",
      uploadId,
      offset,
      base64: mp4.subarray(offset, offset + 8).toString("base64"),
    });
  return { uploadId, scope, finish };
}

// #1626: finished videos were renamed into media/ without custody, so nothing retired them.
it("registers a finished video so jobs claim it and the sweep retires it once unreferenced", async () => {
  const f = await fixture();
  const uploads = new SocialVideoUploads(f.directory);
  const { uploadId, scope, finish } = await uploadVideo(f, uploads);
  const result = await uploads.call("a", { mode: "finish", uploadId }, "post", finish);
  expect(result.managed).toEqual({ mediaId: uploadId, uploadClaimId: uploadId, revision: 1 });
  const path = join(f.directory, "media", uploadId);
  expect(await readFile(path)).toEqual(mp4);
  const row = await f.store.db
    .prepare("SELECT sha256,state FROM social_media_files WHERE id=?")
    .get(uploadId);
  expect(row).toMatchObject({
    sha256: createHash("sha256").update(mp4).digest("hex"),
    state: "active",
  });

  // A queued job references the video the same way it references an image.
  await f.store.db
    .prepare("INSERT INTO social_jobs VALUES (?,?)")
    .run(
      "job-1",
      JSON.stringify({ id: "job-1", payload: { media: [{ kind: "video", uploadId }] } }),
    );
  const old = new Date(Date.now() - 8 * DAY_MS);
  await utimes(path, old, old);
  await f.quarantine.sweep();
  expect(await stateOf(f, uploadId)).toBe("active");

  await f.store.db.prepare("DELETE FROM social_jobs WHERE id=?").run("job-1");
  await f.quarantine.sweep();
  // Quarantine verifies the digest computed while the chunks were written.
  expect(await stateOf(f, uploadId)).toBe("quarantined");
  await expect(readFile(path)).rejects.toThrow();
  await expect(f.quarantine.status(scope, uploadId)).resolves.toMatchObject({
    state: "quarantined",
    identityKnown: true,
  });
});

it("keeps a video staged and finishable when its custody registration fails", async () => {
  const f = await fixture();
  const uploads = new SocialVideoUploads(f.directory);
  const { uploadId, finish } = await uploadVideo(f, uploads);
  // A conflicting row makes the registration insert fail after the file was moved.
  await f.store.db
    .prepare("INSERT INTO social_media_files VALUES (?,?,?,?,?,?,?,?,?,?)")
    .run(uploadId, "owner:a", "x", "x", null, null, "x", "purged", 1, null);
  await expect(uploads.call("a", { mode: "finish", uploadId }, "post", finish)).rejects.toThrow();
  expect(await readFile(join(f.directory, "media", "incoming", uploadId))).toEqual(mp4);
  await expect(readFile(join(f.directory, "media", uploadId))).rejects.toThrow();

  await f.store.db.prepare("DELETE FROM social_media_files WHERE id=?").run(uploadId);
  await expect(
    uploads.call("a", { mode: "finish", uploadId }, "post", finish),
  ).resolves.toMatchObject({ managed: { mediaId: uploadId } });
  expect(await stateOf(f, uploadId)).toBe("active");
});
