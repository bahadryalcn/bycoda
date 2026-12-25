import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, open, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertPublishableVideos, SocialVideoUploads } from "./social-media";
const disk = vi.hoisted(() => ({ free: undefined as number | undefined }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...fs,
    statfs: async (path: string) =>
      disk.free === undefined ? fs.statfs(path) : { bavail: disk.free, bsize: 1 },
  };
});
const directories: string[] = [];
afterEach(async () => {
  disk.free = undefined;
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});
async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), "social-video-"));
  directories.push(directory);
  return { directory, uploads: new SocialVideoUploads(directory) };
}
const bytes = Buffer.from([0, 0, 0, 20, 102, 116, 121, 112, 105, 115, 111, 109, 0, 0, 0, 0]);
describe("Owner-only host video ingestion", () => {
  it("rechecks authority after chunk preparation and retains a retryable upload", async () => {
    const { directory } = await fixture();
    let revokeDuringWrite = false;
    let checks = 0;
    const uploads = new SocialVideoUploads(directory, Date.now, async () => {
      if (revokeDuringWrite && ++checks === 2)
        throw new Error("Request authorization was revoked.");
    });
    const { uploadId } = await uploads.call("owner", { mode: "begin", size: bytes.length });
    revokeDuringWrite = true;
    await expect(
      uploads.call("owner", {
        mode: "chunk",
        uploadId,
        offset: 0,
        base64: bytes.toString("base64"),
      }),
    ).rejects.toThrow("authorization was revoked");
    expect((await readFile(join(directory, "media", "incoming", uploadId))).length).toBe(0);
    revokeDuringWrite = false;
    await uploads.call("owner", {
      mode: "chunk",
      uploadId,
      offset: 0,
      base64: bytes.toString("base64"),
    });
    await uploads.call("owner", { mode: "finish", uploadId });
    expect(await readFile(join(directory, "media", uploadId))).toEqual(bytes);
  });
  it("stages a clip source of up to 4 GiB, and only for that purpose", async () => {
    const s = await fixture();
    const size = 200 * 1024 ** 2;
    await expect(s.uploads.call("owner", { mode: "begin", size })).rejects.toThrow("64 MiB");
    await expect(
      s.uploads.call("owner", { mode: "begin", size: 4 * 1024 ** 3 + 1 }, "clip-source"),
    ).rejects.toThrow("4 GiB");
    const { uploadId } = await s.uploads.call("owner", { mode: "begin", size }, "clip-source");
    await s.uploads.call("owner", { mode: "cancel", uploadId });
    expect(await readdir(join(s.directory, "media", "incoming"))).toEqual([]);
  });
  it("refuses an upload the disk cannot hold, and removes the part already sent when it fills up", async () => {
    const s = await fixture();
    const staging = join(s.directory, "media", "incoming");
    disk.free = 600 * 1024 ** 2;
    await expect(
      s.uploads.call("owner", { mode: "begin", size: 100 * 1024 ** 2 }, "clip-source"),
    ).rejects.toThrow("free disk space");
    const { uploadId } = await s.uploads.call("owner", { mode: "begin", size: bytes.length });
    const half = (offset: number) =>
      s.uploads.call("owner", {
        mode: "chunk",
        uploadId,
        offset,
        base64: bytes.subarray(offset, offset + 8).toString("base64"),
      });
    await half(0);
    const probe = await open(join(s.directory, "probe"), "w");
    const write = vi
      .spyOn(Object.getPrototypeOf(probe) as typeof probe, "write")
      .mockRejectedValueOnce(Object.assign(new Error("ENOSPC: no space left"), { code: "ENOSPC" }));
    await probe.close();
    await expect(half(8)).rejects.toThrow("free disk space");
    write.mockRestore();
    expect(await readdir(staging)).toEqual([]);
    await expect(half(8)).rejects.toThrow("invalid");
  });
  it("lets only the YouTube API publish a video that other platforms would read into memory", async () => {
    const { directory } = await fixture();
    const uploadId = "0e5b5a11-c757-4e87-88a7-a2805102a256";
    await mkdir(join(directory, "media"));
    const file = await open(join(directory, "media", uploadId), "w");
    await file.truncate(64 * 1024 ** 2 + 1);
    await file.close();
    const check = (platform: "x" | "youtube", connection: "oauth" | "browser") =>
      assertPublishableVideos(directory, { platform, connection }, [{ kind: "video", uploadId }]);
    await expect(check("x", "oauth")).rejects.toThrow("over 64 MiB");
    await expect(check("youtube", "browser")).rejects.toThrow("over 64 MiB");
    await expect(check("youtube", "oauth")).resolves.toBeUndefined();
  });
  it("keeps sequential chunks intact and completed media survives a new uploader", async () => {
    const s = await fixture();
    const { uploadId } = await s.uploads.call("owner", {
      mode: "begin",
      size: bytes.length,
    });
    await s.uploads.call("owner", {
      mode: "chunk",
      uploadId,
      offset: 0,
      base64: bytes.subarray(0, 8).toString("base64"),
    });
    await expect(s.uploads.call("owner", { mode: "finish", uploadId })).rejects.toThrow(
      "incomplete",
    );
    await s.uploads.call("owner", {
      mode: "chunk",
      uploadId,
      offset: 8,
      base64: bytes.subarray(8).toString("base64"),
    });
    await s.uploads.call("owner", { mode: "finish", uploadId });
    expect(await readFile(join(s.directory, "media", uploadId))).toEqual(bytes);
    await expect(
      new SocialVideoUploads(s.directory).call("owner", {
        mode: "chunk",
        uploadId,
        offset: 0,
        base64: bytes.toString("base64"),
      }),
    ).rejects.toThrow("invalid");
    expect(await readFile(join(s.directory, "media", uploadId))).toEqual(bytes);
  });
  it("rejects cross-owner writes, duplicate offsets, oversize files and path claims", async () => {
    const s = await fixture();
    await expect(
      s.uploads.call("owner", { mode: "begin", size: 64 * 1024 * 1024 + 1 }),
    ).rejects.toThrow("64 MiB");
    const { uploadId } = await s.uploads.call("owner", {
      mode: "begin",
      size: bytes.length,
    });
    await expect(
      s.uploads.call("other", {
        mode: "chunk",
        uploadId,
        offset: 0,
        base64: bytes.toString("base64"),
      }),
    ).rejects.toThrow("invalid");
    await expect(
      s.uploads.call("owner", { mode: "cancel", uploadId: "../../secret" }),
    ).rejects.toThrow("invalid");
    await s.uploads.call("owner", {
      mode: "chunk",
      uploadId,
      offset: 0,
      base64: bytes.toString("base64"),
    });
    await expect(
      s.uploads.call("owner", {
        mode: "chunk",
        uploadId,
        offset: 0,
        base64: bytes.toString("base64"),
      }),
    ).rejects.toThrow("sequential");
    await s.uploads.call("owner", { mode: "cancel", uploadId });
    await expect(readFile(join(s.directory, "media", uploadId))).rejects.toThrow();
  });
  it("checks file signatures and bounds concurrent allocations", async () => {
    const s = await fixture();
    const { uploadId } = await s.uploads.call("owner", {
      mode: "begin",
      size: 16,
    });
    await s.uploads.call("owner", {
      mode: "chunk",
      uploadId,
      offset: 0,
      base64: Buffer.alloc(16).toString("base64"),
    });
    await expect(s.uploads.call("owner", { mode: "finish", uploadId })).rejects.toThrow(
      "extension",
    );
    const results = await Promise.allSettled(
      Array.from({ length: 4 }, () => s.uploads.call("owner", { mode: "begin", size: 16 })),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(3);
  });
  it("reports the committed offset to the owner only, without changing it", async () => {
    const s = await fixture();
    const { uploadId } = await s.uploads.call("owner", { mode: "begin", size: bytes.length });
    await s.uploads.call("owner", {
      mode: "chunk",
      uploadId,
      offset: 0,
      base64: bytes.subarray(0, 8).toString("base64"),
    });
    await expect(s.uploads.call("owner", { mode: "status", uploadId })).resolves.toEqual({
      uploadId,
      offset: 8,
    });
    await expect(s.uploads.call("other", { mode: "status", uploadId })).rejects.toThrow("invalid");
    await expect(s.uploads.call("owner", { mode: "status", uploadId })).resolves.toMatchObject({
      offset: 8,
    });
  });
  it("extends the idle expiry per accepted chunk but never past the absolute bound", async () => {
    const { directory } = await fixture();
    const minute = 60_000;
    let clock = 1_000_000;
    const uploads = new SocialVideoUploads(directory, () => clock);
    const big = Buffer.alloc(3, 1);
    const { uploadId } = await uploads.call("owner", { mode: "begin", size: 12 });
    const chunk = (offset: number) =>
      uploads.call("owner", { mode: "chunk", uploadId, offset, base64: big.toString("base64") });
    // Each chunk lands 20 minutes after the last, so the first 30-minute window alone would lapse.
    clock += 20 * minute;
    await chunk(0);
    clock += 20 * minute;
    await chunk(3);
    clock += 20 * minute;
    await expect(uploads.call("owner", { mode: "status", uploadId })).resolves.toMatchObject({
      offset: 6,
    });
    // Idle past the refreshed window: gone.
    clock += 31 * minute;
    await expect(uploads.call("owner", { mode: "status", uploadId })).rejects.toThrow("expired");
    await expect(readFile(join(directory, "media", "incoming", uploadId))).rejects.toThrow();
  });
  it("expires an upload that keeps progressing once its absolute lifetime passes", async () => {
    const { directory } = await fixture();
    const minute = 60_000;
    let clock = 1_000_000;
    const uploads = new SocialVideoUploads(directory, () => clock);
    const piece = Buffer.alloc(1, 1).toString("base64");
    const { uploadId } = await uploads.call("owner", { mode: "begin", size: 12 });
    for (let offset = 0; offset < 8; offset++) {
      clock += 29 * minute;
      await uploads.call("owner", { mode: "chunk", uploadId, offset, base64: piece });
    }
    // 8 x 29 minutes is 232 minutes: inside the 4 hour bound, and still live.
    await expect(uploads.call("owner", { mode: "status", uploadId })).resolves.toMatchObject({
      offset: 8,
    });
    // The last chunk would have kept it 30 minutes, but the 240 minute bound clamps that.
    clock += 9 * minute;
    await expect(uploads.call("owner", { mode: "status", uploadId })).rejects.toThrow("expired");
  });
  // #1860: pipelined chunks arrive out of order and still commit in offset order.
  it("commits chunks that arrive ahead of the committed offset in order", async () => {
    const s = await fixture();
    const { uploadId } = await s.uploads.call("owner", { mode: "begin", size: bytes.length });
    const send = (from: number, to: number) =>
      s.uploads.call("owner", {
        mode: "chunk",
        uploadId,
        offset: from,
        base64: bytes.subarray(from, to).toString("base64"),
      });
    const last = send(12, 16);
    const middle = send(4, 12);
    await expect(s.uploads.call("owner", { mode: "status", uploadId })).resolves.toMatchObject({
      offset: 0,
    });
    await send(0, 4);
    await expect(Promise.all([middle, last])).resolves.toHaveLength(2);
    await s.uploads.call("owner", { mode: "finish", uploadId });
    expect(await readFile(join(s.directory, "media", uploadId))).toEqual(bytes);
  });
  it("refuses cancel while chunks are in flight and rejects chunks too far ahead", async () => {
    const s = await fixture();
    const size = 10 * 1024 * 1024;
    const { uploadId } = await s.uploads.call("owner", { mode: "begin", size }, "youtube");
    const piece = Buffer.alloc(1, 1).toString("base64");
    const parked = s.uploads.call("owner", { mode: "chunk", uploadId, offset: 1, base64: piece });
    await expect(s.uploads.call("owner", { mode: "cancel", uploadId })).rejects.toThrow("busy");
    await expect(
      s.uploads.call("owner", { mode: "chunk", uploadId, offset: 9 * 1024 * 1024, base64: piece }),
    ).rejects.toThrow("sequential");
    await s.uploads.call("owner", { mode: "chunk", uploadId, offset: 0, base64: piece });
    await parked;
    await s.uploads.call("owner", { mode: "cancel", uploadId });
  });
  // #1860: a 60 GiB YouTube upload was expired at 4 hours although `begin` accepted it.
  it("gives a large upload a lifetime that scales with its declared size", async () => {
    const { directory } = await fixture();
    const minute = 60_000;
    let clock = 1_000_000;
    const uploads = new SocialVideoUploads(directory, () => clock);
    const piece = Buffer.alloc(1, 1).toString("base64");
    disk.free = 100 * 1024 ** 3;
    const { uploadId } = await uploads.call(
      "owner",
      { mode: "begin", size: 60 * 1024 ** 3 },
      "youtube",
    );
    for (let offset = 0; offset < 12; offset++) {
      clock += 29 * minute;
      await uploads.call("owner", { mode: "chunk", uploadId, offset, base64: piece });
    }
    // 348 minutes: past the small-file bound, inside the ~17 hours 60 GiB gets at 1 MiB/s.
    await expect(uploads.call("owner", { mode: "status", uploadId })).resolves.toMatchObject({
      offset: 12,
    });
  });
});
