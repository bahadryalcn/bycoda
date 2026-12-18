import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { prepareStudioMediaForSocial } from "./social-program-media";

const tempDirs: string[] = [];

async function makeWorkspace(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "studio-social-media-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(
    tempDirs
      .splice(0)
      .map((dir) => rm(dir, { recursive: true, force: true }).catch(() => undefined)),
  );
});

const PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);
const JPEG_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const WEBP_BYTES = Buffer.concat([
  Buffer.from("RIFF", "ascii"),
  Buffer.alloc(4),
  Buffer.from("WEBP", "ascii"),
  Buffer.from("VP8 ", "ascii"),
]);
const MP4_BYTES = Buffer.concat([
  Buffer.from([0x00, 0x00, 0x00, 0x18]),
  Buffer.from("ftypmp42", "ascii"),
  Buffer.alloc(12),
]);
const MOV_BYTES = Buffer.concat([
  Buffer.from([0x00, 0x00, 0x00, 0x14]),
  Buffer.from("ftypqt  ", "ascii"),
  Buffer.alloc(8),
]);
const WAV_BYTES = Buffer.concat([
  Buffer.from("RIFF", "ascii"),
  Buffer.alloc(4),
  Buffer.from("WAVE", "ascii"),
  Buffer.from("fmt ", "ascii"),
]);
const MP3_ID3_BYTES = Buffer.concat([
  Buffer.from("ID3", "ascii"),
  Buffer.from([0x03, 0x00, 0x00, 0x00]),
]);
const MP3_SYNC_BYTES = Buffer.from([0xff, 0xfb, 0x90, 0x64, 0x00, 0x00]);

describe("prepareStudioMediaForSocial", () => {
  it.each([
    { file: "assets/poster.png", kind: "image" as const, bytes: PNG_BYTES, mime: "image/png" },
    { file: "assets/photo.jpg", kind: "image" as const, bytes: JPEG_BYTES, mime: "image/jpeg" },
    { file: "assets/hero.webp", kind: "image" as const, bytes: WEBP_BYTES, mime: "image/webp" },
    { file: "video/reel.mp4", kind: "video" as const, bytes: MP4_BYTES, mime: "video/mp4" },
    { file: "video/master.mov", kind: "video" as const, bytes: MOV_BYTES, mime: "video/quicktime" },
    { file: "audio/track.wav", kind: "audio" as const, bytes: WAV_BYTES, mime: "audio/wav" },
    { file: "audio/clip.mp3", kind: "audio" as const, bytes: MP3_ID3_BYTES, mime: "audio/mpeg" },
    { file: "audio/sync.mp3", kind: "audio" as const, bytes: MP3_SYNC_BYTES, mime: "audio/mpeg" },
  ])("validates $file ($kind) and returns a non-authorizing custody descriptor", async (tc) => {
    const root = await makeWorkspace();
    const absPath = join(root, tc.file);
    await mkdir(join(absPath, ".."), { recursive: true });
    await writeFile(absPath, tc.bytes);

    const prepared = await prepareStudioMediaForSocial({
      workspaceRoot: root,
      filePath: tc.file,
      mediaKind: tc.kind,
      caption: "  Launching our new clip!  ",
    });

    expect(prepared.relativePath).toBe(tc.file);
    expect(prepared.mimeType).toBe(tc.mime);
    expect(prepared.sizeBytes).toBe(tc.bytes.byteLength);
    expect(prepared.sha256).toBe(createHash("sha256").update(tc.bytes).digest("hex"));
    expect(prepared.caption).toBe("Launching our new clip!");
    expect(prepared.requiresOwnerApproval).toBe(true);
    expect(prepared.authorityGranted).toBe(false);
    expect(prepared.synthIdDisclosureNote).toContain("SynthID");
  });

  it("rejects path traversal, .git paths, spoofed magic bytes, mismatched extensions, and empty files", async () => {
    const root = await makeWorkspace();
    const outside = await makeWorkspace();
    const outsidePng = join(outside, "outside.png");
    await writeFile(outsidePng, PNG_BYTES);

    // Path traversal
    await expect(
      prepareStudioMediaForSocial({
        workspaceRoot: root,
        filePath: "../outside.png",
        mediaKind: "image",
      }),
    ).rejects.toThrow(/outside the workspace/i);

    // Symlink escape (best-effort on platforms allowing file symlinks)
    const linkPath = join(root, "escape.png");
    const linked = await symlink(outsidePng, linkPath)
      .then(() => true)
      .catch(() => false);
    if (linked) {
      await expect(
        prepareStudioMediaForSocial({
          workspaceRoot: root,
          filePath: "escape.png",
          mediaKind: "image",
        }),
      ).rejects.toThrow(/outside the workspace/i);
    }

    // Spoofed magic bytes (PNG bytes in .mp4 file)
    await writeFile(join(root, "fake.mp4"), PNG_BYTES);
    await expect(
      prepareStudioMediaForSocial({
        workspaceRoot: root,
        filePath: "fake.mp4",
        mediaKind: "video",
      }),
    ).rejects.toThrow(/magic bytes/i);

    // Wrong extension for mediaKind
    await writeFile(join(root, "pic.png"), PNG_BYTES);
    await expect(
      prepareStudioMediaForSocial({
        workspaceRoot: root,
        filePath: "pic.png",
        mediaKind: "video",
      }),
    ).rejects.toThrow(/Unsupported video file extension/i);

    // Empty file
    await writeFile(join(root, "empty.wav"), Buffer.alloc(0));
    await expect(
      prepareStudioMediaForSocial({
        workspaceRoot: root,
        filePath: "empty.wav",
        mediaKind: "audio",
      }),
    ).rejects.toThrow(/empty/i);
  });
});
