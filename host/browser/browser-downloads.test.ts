import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { expect, it, vi } from "vitest";
import {
  BrowserDownloads,
  DEFAULT_MAX_DOWNLOAD_BYTES,
  isBlockedDownloadExtension,
  sanitizeDownloadFilename,
  type PlaywrightDownload,
} from "./browser-downloads";

it("exports a 512 MiB default download cap", () => {
  expect(DEFAULT_MAX_DOWNLOAD_BYTES).toBe(512 * 1024 * 1024);
});

it("sanitizes filenames against traversal, separators, control chars, reserved names, and length", () => {
  expect(sanitizeDownloadFilename("../../etc/passwd")).toBe("passwd");
  expect(sanitizeDownloadFilename("C:\\Users\\owner\\Downloads\\clip.mp4")).toBe("clip.mp4");
  expect(sanitizeDownloadFilename("my\u0000bad\nname<>:?.wav")).toBe("mybadname____.wav");
  expect(sanitizeDownloadFilename("..")).toBe("download.bin");
  expect(sanitizeDownloadFilename("   /\\..  ")).toBe("download.bin");
  expect(sanitizeDownloadFilename("a..b..c.png")).toBe("a.b.c.png");
  expect(sanitizeDownloadFilename("CON.txt")).toBe("_CON.txt");
  expect(sanitizeDownloadFilename("nul")).toBe("_nul");

  const longName = `${"a".repeat(160)}.mp4`;
  const sanitized = sanitizeDownloadFilename(longName);
  expect(sanitized.length).toBeLessThanOrEqual(120);
  expect(sanitized.endsWith(".mp4")).toBe(true);
});

it("blocks dangerous executable extensions and allows media and document formats", () => {
  for (const blocked of [
    "setup.exe",
    "INSTALLER.MSI",
    "script.bat",
    "run.cmd",
    "deploy.ps1",
    "screen.scr",
    "macro.vbs",
    "old.com",
    "lib.dll",
    "link.pif",
    "app.hta",
    "tool.jar",
    "init.sh",
    "tricky.exe...",
  ]) {
    expect(isBlockedDownloadExtension(blocked), blocked).toBe(true);
  }

  for (const allowed of [
    "render.mp4",
    "clip.mov",
    "stream.webm",
    "master.wav",
    "track.mp3",
    "voice.m4a",
    "frame.png",
    "photo.jpg",
    "photo.jpeg",
    "thumb.webp",
    "loop.gif",
    "icon.svg",
    "brief.pdf",
    "notes.txt",
    "readme.md",
    "data.json",
    "subs.srt",
    "captions.vtt",
    "bundle.zip",
  ]) {
    expect(isBlockedDownloadExtension(allowed), allowed).toBe(false);
  }
});

it("captures downloads via saveAs with atomic unique filenames and ring-buffer history", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bycoda-browser-downloads-"));
  const manager = new BrowserDownloads(() => Date.parse("2026-12-18T12:00:00.000Z"));
  try {
    const makeDownload = (suggested: string, content: string): PlaywrightDownload => ({
      suggestedFilename: () => suggested,
      url: () => `https://flow.google.com/assets/${encodeURIComponent(suggested)}`,
      saveAs: vi.fn(async (targetPath: string) => {
        await writeFile(targetPath, content, "utf8");
      }),
      cancel: vi.fn(async () => {}),
    });

    const first = await manager.capturePlaywrightDownload(
      makeDownload("scene.mp4", "video-1"),
      dir,
    );
    const second = await manager.capturePlaywrightDownload(
      makeDownload("scene.mp4", "video-22"),
      dir,
    );

    expect(first).toMatchObject({
      filename: "scene.mp4",
      path: join(dir, "scene.mp4"),
      sizeBytes: 7,
      status: "completed",
      completedAt: "2026-12-18T12:00:00.000Z",
    });
    expect(second).toMatchObject({
      filename: "scene-2.mp4",
      path: join(dir, "scene-2.mp4"),
      sizeBytes: 8,
      status: "completed",
    });
    expect(await readFile(first.path, "utf8")).toBe("video-1");
    expect(await readFile(second.path, "utf8")).toBe("video-22");
    expect(manager.recent(1)).toEqual([second]);
    expect(manager.recent()).toEqual([second, first]);
    expect((await readdir(dir)).sort()).toEqual(["scene-2.mp4", "scene.mp4"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it("blocks dangerous and disallowed extensions before touching disk", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bycoda-browser-downloads-block-"));
  const manager = new BrowserDownloads();
  try {
    const exeDownload: PlaywrightDownload = {
      suggestedFilename: () => "../../payload.EXE",
      url: () => "https://example.com/payload.exe",
      saveAs: vi.fn(async () => {
        throw new Error("saveAs must not be called for blocked extensions");
      }),
      cancel: vi.fn(async () => {}),
    };
    const blockedExe = await manager.capturePlaywrightDownload(exeDownload, dir);
    expect(blockedExe.status).toBe("blocked");
    expect(blockedExe.filename).toBe("payload.EXE");
    expect(blockedExe.path).toBe("");
    expect(blockedExe.error).toContain(".exe");
    expect(exeDownload.cancel).toHaveBeenCalledOnce();
    expect(exeDownload.saveAs).not.toHaveBeenCalled();

    const pdfDownload: PlaywrightDownload = {
      suggestedFilename: () => "report.pdf",
      url: () => "https://example.com/report.pdf",
      saveAs: vi.fn(async () => {}),
      cancel: vi.fn(async () => {}),
    };
    const disallowed = await manager.capturePlaywrightDownload(pdfDownload, dir, {
      allowedExtensions: [".mp4", "wav"],
    });
    expect(disallowed.status).toBe("blocked");
    expect(disallowed.error).toContain("not allowed");
    expect(pdfDownload.cancel).toHaveBeenCalledOnce();
    expect(pdfDownload.saveAs).not.toHaveBeenCalled();
    expect(await readdir(dir)).toEqual([]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it("enforces maxBytes for both streamed and saveAs downloads without leaving temp files", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bycoda-browser-downloads-limit-"));
  const manager = new BrowserDownloads();
  try {
    const streamedOk: PlaywrightDownload = {
      suggestedFilename: () => "audio.wav",
      url: () => "https://example.com/audio.wav",
      saveAs: vi.fn(async () => {
        throw new Error("should use createReadStream when available");
      }),
      createReadStream: vi.fn(async () =>
        Readable.from([Buffer.from("RIFF"), Buffer.from("1234")]),
      ),
      cancel: vi.fn(async () => {}),
    };
    const ok = await manager.capturePlaywrightDownload(streamedOk, dir, { maxBytes: 16 });
    expect(ok.status).toBe("completed");
    expect(ok.sizeBytes).toBe(8);
    expect(await readFile(ok.path, "utf8")).toBe("RIFF1234");

    const streamedTooBig: PlaywrightDownload = {
      suggestedFilename: () => "huge.mp4",
      url: () => "https://example.com/huge.mp4",
      saveAs: vi.fn(async () => {}),
      createReadStream: vi.fn(async () =>
        Readable.from([Buffer.alloc(10, 1), Buffer.alloc(10, 2)]),
      ),
      cancel: vi.fn(async () => {}),
    };
    const failedStream = await manager.capturePlaywrightDownload(streamedTooBig, dir, {
      maxBytes: 12,
    });
    expect(failedStream.status).toBe("failed");
    expect(failedStream.error).toContain("maximum size");
    expect(streamedTooBig.cancel).toHaveBeenCalledOnce();

    const saveAsTooBig: PlaywrightDownload = {
      suggestedFilename: () => "big-saveas.mp4",
      url: () => "https://example.com/big-saveas.mp4",
      saveAs: vi.fn(async (targetPath: string) => {
        await writeFile(targetPath, Buffer.alloc(24, 7));
      }),
      cancel: vi.fn(async () => {}),
    };
    const failedSaveAs = await manager.capturePlaywrightDownload(saveAsTooBig, dir, {
      maxBytes: 12,
    });
    expect(failedSaveAs.status).toBe("failed");
    expect(failedSaveAs.error).toContain("maximum size");
    // Only the completed audio.wav remains; all .part temp files were cleaned up.
    expect(await readdir(dir)).toEqual(["audio.wav"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it("keeps only the 50 most recent downloads in its ring buffer", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bycoda-browser-downloads-ring-"));
  const manager = new BrowserDownloads();
  try {
    for (let i = 1; i <= 55; i++) {
      manager.recordBlocked({
        filename: `item-${i}.exe`,
        url: `https://example.com/${i}`,
        error: "blocked",
      });
    }
    const recent = manager.recent();
    expect(recent).toHaveLength(50);
    expect(recent[0]!.filename).toBe("item-55.exe");
    expect(recent.at(-1)!.filename).toBe("item-6.exe");
    expect(manager.recent(3).map((item) => item.filename)).toEqual([
      "item-55.exe",
      "item-54.exe",
      "item-53.exe",
    ]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
