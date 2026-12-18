import type { ChildProcess, spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FfmpegComposer, MAX_FFMPEG_STDERR_BYTES } from "./ffmpeg-compose";

const tempDirs: string[] = [];

async function makeWorkspace(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "bycoda-ffmpeg-compose-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }).catch(
      () => undefined,
    );
  }
});

type SpawnCall = {
  command: string;
  args: string[];
  options: Record<string, unknown>;
};

function createFakeChild() {
  const emitter = new EventEmitter() as EventEmitter & {
    stdout: PassThrough;
    stderr: PassThrough;
    kill: ReturnType<typeof vi.fn>;
  };
  emitter.stdout = new PassThrough();
  emitter.stderr = new PassThrough();
  emitter.kill = vi.fn(() => true);
  return emitter;
}

function makeMockSpawn(
  handler: (call: SpawnCall, child: ReturnType<typeof createFakeChild>) => void,
) {
  const calls: SpawnCall[] = [];
  const spawnImpl = vi.fn((command: string, args: readonly string[], options?: unknown) => {
    const child = createFakeChild();
    const call: SpawnCall = {
      command,
      args: [...args],
      options: (options ?? {}) as Record<string, unknown>,
    };
    calls.push(call);
    queueMicrotask(() => handler(call, child));
    return child as unknown as ChildProcess;
  }) as unknown as typeof spawn;
  return { spawnImpl, calls };
}

describe("FfmpegComposer", () => {
  it("reports availability for ffmpeg and ffprobe", async () => {
    const available = new FfmpegComposer({
      findFfmpeg: async () => "/usr/bin/ffmpeg",
      findFfprobe: async () => "/usr/bin/ffprobe",
    });
    expect(await available.detectFfmpeg()).toEqual({
      available: true,
      ffmpegPath: "/usr/bin/ffmpeg",
      ffprobePath: "/usr/bin/ffprobe",
    });

    const missing = new FfmpegComposer({
      findFfmpeg: async () => undefined,
      findFfprobe: async () => undefined,
    });
    expect(await missing.detectFfmpeg()).toEqual({
      available: false,
      ffmpegPath: null,
      ffprobePath: null,
    });
  });

  it("parses ffprobe JSON output and enforces shell: false", async () => {
    const root = await makeWorkspace();
    const { spawnImpl, calls } = makeMockSpawn((_call, child) => {
      child.stdout.end(
        JSON.stringify({
          format: {
            duration: "12.5",
            format_name: "mov,mp4,m4a,3gp,3g2,mj2",
            size: "1048576",
          },
          streams: [{ codec_type: "video", width: 1080, height: 1920 }, { codec_type: "audio" }],
        }),
      );
      child.emit("close", 0, null);
    });

    const composer = new FfmpegComposer({
      workspaceRoot: root,
      findFfmpeg: async () => "/bin/ffmpeg",
      findFfprobe: async () => "/bin/ffprobe",
      spawnImpl,
    });

    const probe = await composer.probeMedia("clips/intro.mp4");
    expect(probe).toEqual({
      durationSec: 12.5,
      width: 1080,
      height: 1920,
      hasVideo: true,
      hasAudio: true,
      format: "mov,mp4,m4a,3gp,3g2,mj2",
      sizeBytes: 1_048_576,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].command).toBe("/bin/ffprobe");
    expect(calls[0].options.shell).toBe(false);
    expect(calls[0].args).toContain("-print_format");
    expect(calls[0].args).toContain("json");
    expect(calls[0].args.at(-1)).toBe(join(root, "clips", "intro.mp4"));
  });

  it("builds concatClips argv with per-clip trims and normalization filter_complex", async () => {
    const root = await makeWorkspace();
    const { spawnImpl, calls } = makeMockSpawn((_call, child) => {
      child.emit("close", 0, null);
    });
    const composer = new FfmpegComposer({
      workspaceRoot: root,
      findFfmpeg: async () => "/bin/ffmpeg",
      spawnImpl,
    });

    const result = await composer.concatClips({
      clips: [{ path: "a.mp4", trimStartSec: 1.5, trimEndSec: 5 }, { path: "b.mp4" }],
      outputPath: "out/joined.mp4",
      width: 1080,
      height: 1920,
      fps: 30,
    });

    expect(result.clipCount).toBe(2);
    expect(result.outputPath).toBe(join(root, "out", "joined.mp4"));
    const args = calls[0].args;
    expect(calls[0].options.shell).toBe(false);
    expect(args).toContain("-ss");
    expect(args).toContain("1.5");
    expect(args).toContain("-to");
    expect(args).toContain("5");
    const fcIndex = args.indexOf("-filter_complex");
    expect(fcIndex).toBeGreaterThan(-1);
    const filter = args[fcIndex + 1];
    expect(filter).toContain("scale=1080:1920:force_original_aspect_ratio=decrease");
    expect(filter).toContain("fps=30");
    expect(filter).toContain("concat=n=2:v=1:a=1[outv][outa]");
    expect(args).toContain("-movflags");
    expect(args).toContain("+faststart");
  });

  it("builds mixAudio filter_complex with sidechaincompress ducking when music and voiceover are both provided", async () => {
    const root = await makeWorkspace();
    const { spawnImpl, calls } = makeMockSpawn((_call, child) => {
      child.emit("close", 0, null);
    });
    const composer = new FfmpegComposer({
      workspaceRoot: root,
      findFfmpeg: async () => "/bin/ffmpeg",
      spawnImpl,
    });

    const result = await composer.mixAudio({
      videoPath: "video.mp4",
      musicPath: "bed.wav",
      voiceoverPath: "vo.wav",
      outputPath: "mixed.mp4",
      musicVolume: 0.25,
      duckMusicDb: -16,
      keepOriginalAudio: true,
    });

    expect(result.ducked).toBe(true);
    const args = calls[0].args;
    const filter = args[args.indexOf("-filter_complex") + 1];
    expect(filter).toContain("[2:a]asplit=2[vo_sc][vo_mix]");
    expect(filter).toContain("[1:a]volume=0.25[music_bed]");
    expect(filter).toContain("[music_bed][vo_sc]sidechaincompress=");
    expect(filter).toContain("[0:a][music_ducked][vo_mix]amix=inputs=3:");
    expect(args).toContain("-c:v");
    expect(args).toContain("copy");
    expect(args).toContain("-c:a");
    expect(args).toContain("aac");
  });

  it("builds burnSubtitles, formatSocial (with optional poster), and extractFrame commands", async () => {
    const root = await makeWorkspace();
    const { spawnImpl, calls } = makeMockSpawn((_call, child) => {
      child.emit("close", 0, null);
    });
    const composer = new FfmpegComposer({
      workspaceRoot: root,
      findFfmpeg: async () => "/bin/ffmpeg",
      spawnImpl,
    });

    await composer.burnSubtitles({
      videoPath: "video.mp4",
      subtitlePath: "subs/captions.srt",
      outputPath: "burned.mp4",
    });
    expect(calls[0].args[calls[0].args.indexOf("-vf") + 1]).toMatch(
      /^subtitles='.*captions\.srt'$/,
    );

    const social = await composer.formatSocial({
      inputPath: "burned.mp4",
      outputPath: "deliverables/reel.mp4",
      preset: "reels_9_16",
      posterPath: "deliverables/poster.png",
      posterAtSec: 1.25,
    });
    expect(social.width).toBe(1080);
    expect(social.height).toBe(1920);
    expect(social.posterPath).toBe(join(root, "deliverables", "poster.png"));

    // formatSocial spawns encode then extractFrame for poster
    expect(calls).toHaveLength(3);
    const encodeArgs = calls[1].args;
    expect(encodeArgs[encodeArgs.indexOf("-vf") + 1]).toBe(
      "scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,setsar=1",
    );
    expect(encodeArgs).toContain("yuv420p");
    expect(encodeArgs).toContain("libx264");
    expect(encodeArgs).toContain("aac");
    expect(encodeArgs).toContain("+faststart");

    const posterArgs = calls[2].args;
    expect(posterArgs).toContain("-ss");
    expect(posterArgs).toContain("1.25");
    expect(posterArgs).toContain("-frames:v");
    expect(posterArgs).toContain("1");
  });

  it("refuses path traversal and .git paths before spawning any process", async () => {
    const root = await makeWorkspace();
    const { spawnImpl, calls } = makeMockSpawn((_call, child) => {
      child.emit("close", 0, null);
    });
    const composer = new FfmpegComposer({
      workspaceRoot: root,
      findFfmpeg: async () => "/bin/ffmpeg",
      findFfprobe: async () => "/bin/ffprobe",
      spawnImpl,
    });

    await expect(composer.probeMedia("../outside.mp4")).rejects.toThrow(/outside the workspace/i);
    await expect(
      composer.extractFrame({
        videoPath: "ok.mp4",
        atSec: 1,
        outputPath: ".git/hooks/evil.png",
      }),
    ).rejects.toThrow(/outside the workspace/i);
    await expect(
      composer.formatSocial({
        inputPath: "ok.mp4",
        outputPath: "ok-out.mp4",
        preset: "youtube_16_9",
        posterPath: "../../escape.png",
      }),
    ).rejects.toThrow(/outside the workspace/i);

    expect(calls).toHaveLength(0);
  });

  it("enforces explicit process deadline and kills hung ffmpeg process", async () => {
    const root = await makeWorkspace();
    let capturedChild: ReturnType<typeof createFakeChild> | undefined;
    const { spawnImpl } = makeMockSpawn((_call, child) => {
      capturedChild = child;
      // Intentionally never emits close
    });
    const composer = new FfmpegComposer({
      workspaceRoot: root,
      findFfmpeg: async () => "/bin/ffmpeg",
      spawnImpl,
      timeoutMs: 30,
    });

    await expect(
      composer.extractFrame({
        videoPath: "a.mp4",
        atSec: 0,
        outputPath: "frame.png",
      }),
    ).rejects.toThrow(/timed out/i);
    expect(capturedChild?.kill).toHaveBeenCalled();
  });

  it("decodes invalid UTF-8 stderr lossily per line and bounds stderr memory to 32 KB", async () => {
    const root = await makeWorkspace();
    const { spawnImpl } = makeMockSpawn((_call, child) => {
      // Emit > 64 KB of stderr including invalid UTF-8 bytes
      const noiseLine = Buffer.concat([
        Buffer.from("noise "),
        Buffer.from([0xff, 0xfe, 0x80]),
        Buffer.from("x".repeat(1000) + "\n"),
      ]);
      for (let i = 0; i < Math.ceil((MAX_FFMPEG_STDERR_BYTES * 2) / noiseLine.byteLength); i++) {
        child.stderr.write(noiseLine);
      }
      child.stderr.write(
        Buffer.concat([Buffer.from("final error "), Buffer.from([0xff]), Buffer.from("\n")]),
      );
      child.stderr.end();
      child.emit("close", 1, null);
    });
    const composer = new FfmpegComposer({
      workspaceRoot: root,
      findFfmpeg: async () => "/bin/ffmpeg",
      spawnImpl,
    });

    await expect(
      composer.extractFrame({
        videoPath: "broken.mp4",
        atSec: 0,
        outputPath: "frame.png",
      }),
    ).rejects.toThrow(/ffmpeg exited with code 1: final error/);
  });
});
