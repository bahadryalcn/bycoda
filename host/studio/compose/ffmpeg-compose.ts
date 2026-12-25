import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { access, lstat, mkdir, realpath, stat } from "node:fs/promises";
import { delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { truncateGraphemes } from "../../../src/shared/lib/text/truncate";
import { elapsedSince, monotonicNow } from "../../../src/shared/lib/time/timestamps";
import { findFfmpegOnPath } from "../../browser/browser-recording-encode";
import { workspacePath } from "../../workspaces/workspace";

export const DEFAULT_FFMPEG_TIMEOUT_MS = 180_000;
export const MAX_FFMPEG_STDERR_BYTES = 32 * 1024;
const MAX_FFPROBE_STDOUT_BYTES = 1024 * 1024;
const MAX_ERROR_SUMMARY_CHARS = 500;

export const SOCIAL_FORMAT_PRESETS = {
  reels_9_16: { width: 1080, height: 1920, fps: 30, aspectRatio: "9:16" },
  shorts_9_16: { width: 1080, height: 1920, fps: 30, aspectRatio: "9:16" },
  tiktok_9_16: { width: 1080, height: 1920, fps: 30, aspectRatio: "9:16" },
  youtube_16_9: { width: 1920, height: 1080, fps: 30, aspectRatio: "16:9" },
  square_1_1: { width: 1080, height: 1080, fps: 30, aspectRatio: "1:1" },
  feed_4_5: { width: 1080, height: 1350, fps: 30, aspectRatio: "4:5" },
} as const;

export type SocialFormatPreset = keyof typeof SOCIAL_FORMAT_PRESETS;

export type FfmpegComposeDeps = {
  workspaceRoot?: string;
  findFfmpeg?: () => Promise<string | undefined>;
  findFfprobe?: () => Promise<string | undefined>;
  spawnImpl?: typeof spawn;
  timeoutMs?: number;
};

export type FfmpegDetectionResult = {
  available: boolean;
  ffmpegPath: string | null;
  ffprobePath: string | null;
};

export type MediaProbeResult = {
  durationSec: number;
  width?: number;
  height?: number;
  hasVideo: boolean;
  hasAudio: boolean;
  format?: string;
  sizeBytes: number;
};

export type ConcatClipSpec = {
  path: string;
  trimStartSec?: number;
  trimEndSec?: number;
};

export type ConcatClipsInput = {
  clips: ConcatClipSpec[];
  outputPath: string;
  width?: number;
  height?: number;
  fps?: number;
  includeAudio?: boolean;
  workspaceRoot?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
};

export type ConcatClipsResult = {
  outputPath: string;
  clipCount: number;
  elapsedMs: number;
};

export type MixAudioInput = {
  videoPath: string;
  musicPath?: string;
  voiceoverPath?: string;
  outputPath: string;
  musicVolume?: number;
  duckMusicDb?: number;
  keepOriginalAudio?: boolean;
  workspaceRoot?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
};

export type MixAudioResult = {
  outputPath: string;
  ducked: boolean;
  elapsedMs: number;
};

export type BurnSubtitlesInput = {
  videoPath: string;
  subtitlePath: string;
  outputPath: string;
  workspaceRoot?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
};

export type BurnSubtitlesResult = {
  outputPath: string;
  elapsedMs: number;
};

export type FormatSocialInput = {
  inputPath: string;
  outputPath: string;
  preset: SocialFormatPreset;
  posterPath?: string;
  posterAtSec?: number;
  workspaceRoot?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
};

export type FormatSocialResult = {
  outputPath: string;
  preset: SocialFormatPreset;
  width: number;
  height: number;
  posterPath: string | null;
  elapsedMs: number;
};

export type ExtractFrameInput = {
  videoPath: string;
  atSec: number;
  outputPath: string;
  workspaceRoot?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
};

export type ExtractFrameResult = {
  outputPath: string;
  atSec: number;
  elapsedMs: number;
};

async function isRunnableFile(candidate: string, platform: NodeJS.Platform): Promise<boolean> {
  const runnable = platform === "win32" ? constants.F_OK : constants.X_OK;
  return stat(candidate)
    .then(
      async (info) =>
        info.isFile() &&
        (await access(candidate, runnable).then(
          () => true,
          () => false,
        )),
    )
    .catch(() => false);
}

/** Searches sibling of ffmpeg (if provided) and PATH for ffprobe. */
export async function findFfprobeOnPath(
  ffmpegPath?: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): Promise<string | undefined> {
  const names = platform === "win32" ? ["ffprobe.exe"] : ["ffprobe"];
  if (ffmpegPath) {
    const siblingDir = dirname(ffmpegPath);
    for (const name of names) {
      const candidate = join(siblingDir, name);
      if (await isRunnableFile(candidate, platform)) return candidate;
    }
  }
  const directories = (env.PATH ?? env.Path ?? "")
    .split(delimiter)
    .map((entry) => entry.trim().replace(/^"(.*)"$/, "$1"))
    .filter(Boolean);
  for (const directory of directories) {
    for (const name of names) {
      const candidate = join(directory, name);
      if (await isRunnableFile(candidate, platform)) return candidate;
    }
  }
  return undefined;
}

function ensureEvenDimension(value: number): number {
  const rounded = Math.max(2, Math.round(value));
  return rounded - (rounded % 2);
}

/** Escapes a path for FFmpeg's libass `subtitles` filter argument. */
export function escapeSubtitlesFilterPath(absPath: string): string {
  return absPath
    .replace(/\\/g, "/")
    .replace(/:/g, "\\:")
    .replace(/'/g, "\\'")
    .replace(/\[/g, "\\[")
    .replace(/\]/g, "\\]")
    .replace(/,/g, "\\,")
    .replace(/;/g, "\\;");
}

async function assertNoSymlinkEscape(root: string, candidate: string): Promise<void> {
  const canonicalRoot = await realpath(root).catch(() => undefined);
  if (!canonicalRoot) return;
  let ancestor = candidate;
  for (;;) {
    try {
      await lstat(ancestor);
      const actual = await realpath(ancestor);
      const rel = relative(canonicalRoot, actual);
      if (
        rel === ".." ||
        rel.startsWith(`..${sep}`) ||
        isAbsolute(rel) ||
        rel.split(sep).some((part) => part.toLowerCase() === ".git")
      ) {
        throw new Error("Path is outside the workspace");
      }
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      const parent = resolve(ancestor, "..");
      if (parent === ancestor) return;
      ancestor = parent;
    }
  }
}

export async function resolveSafeWorkspacePath(
  root: string | undefined,
  inputPath: string,
): Promise<string> {
  if (!root || !root.trim()) {
    throw new Error("Workspace root is required for FFmpeg operations.");
  }
  const resolved = workspacePath(root, inputPath);
  await assertNoSymlinkEscape(root, resolved);
  return resolved;
}

/**
 * Local FFmpeg/FFprobe composition engine for Bycoda Studio.
 * Enforces workspace-root containment on every path, never invokes a shell,
 * bounds stderr to 32 KB decoded lossily per line, and enforces explicit deadlines.
 */
export class FfmpegComposer {
  private readonly workspaceRoot?: string;
  private readonly findFfmpegFn: () => Promise<string | undefined>;
  private readonly findFfprobeFn?: () => Promise<string | undefined>;
  private readonly spawnImpl: typeof spawn;
  private readonly defaultTimeoutMs: number;

  constructor(deps: FfmpegComposeDeps = {}) {
    this.workspaceRoot = deps.workspaceRoot;
    this.findFfmpegFn = deps.findFfmpeg ?? (() => findFfmpegOnPath());
    this.findFfprobeFn = deps.findFfprobe;
    this.spawnImpl = deps.spawnImpl ?? spawn;
    this.defaultTimeoutMs = deps.timeoutMs ?? DEFAULT_FFMPEG_TIMEOUT_MS;
  }

  /** Returns a lightweight view bound to a specific workspace root. */
  forWorkspace(workspaceRoot: string): FfmpegComposer {
    return new FfmpegComposer({
      workspaceRoot,
      findFfmpeg: this.findFfmpegFn,
      findFfprobe: this.findFfprobeFn,
      spawnImpl: this.spawnImpl,
      timeoutMs: this.defaultTimeoutMs,
    });
  }

  private resolveRoot(override?: string): string {
    const root = override ?? this.workspaceRoot;
    if (!root || !root.trim()) {
      throw new Error("Workspace root is required for FFmpeg operations.");
    }
    return root;
  }

  async detectFfmpeg(): Promise<FfmpegDetectionResult> {
    const ffmpegPath = (await this.findFfmpegFn().catch(() => undefined)) ?? null;
    const ffprobePath =
      (await (
        this.findFfprobeFn ? this.findFfprobeFn() : findFfprobeOnPath(ffmpegPath ?? undefined)
      ).catch(() => undefined)) ?? null;
    return {
      available: Boolean(ffmpegPath),
      ffmpegPath,
      ffprobePath,
    };
  }

  private async requireFfmpeg(): Promise<string> {
    const path = await this.findFfmpegFn().catch(() => undefined);
    if (!path) {
      throw new Error("FFmpeg is not available on this host. Install ffmpeg or add it to PATH.");
    }
    return path;
  }

  private async requireFfprobe(): Promise<string> {
    const ffmpegPath = await this.findFfmpegFn().catch(() => undefined);
    const probePath = await (
      this.findFfprobeFn ? this.findFfprobeFn() : findFfprobeOnPath(ffmpegPath)
    ).catch(() => undefined);
    if (!probePath) {
      throw new Error("FFprobe is not available on this host. Install ffprobe or add it to PATH.");
    }
    return probePath;
  }

  private async runProcess(
    binaryPath: string,
    binaryLabel: string,
    args: string[],
    options: { timeoutMs?: number; signal?: AbortSignal; captureStdout?: boolean } = {},
  ): Promise<{ stdout: string; stderr: string; elapsedMs: number }> {
    const timeoutMs = Math.max(1, Math.round(options.timeoutMs ?? this.defaultTimeoutMs));
    options.signal?.throwIfAborted();
    const startedAt = monotonicNow();

    const child = this.spawnImpl(binaryPath, args, {
      shell: false,
      windowsHide: true,
      stdio: ["ignore", options.captureStdout ? "pipe" : "ignore", "pipe"],
    });

    const stderrDecoder = new TextDecoder("utf-8", { fatal: false });
    const stderrLines: string[] = [];
    let stderrBytes = 0;
    let stderrPending = Buffer.alloc(0);

    const pushStderrLine = (rawLine: Uint8Array) => {
      const decoded = stderrDecoder.decode(rawLine).replace(/\r$/, "");
      const lineBytes = Buffer.byteLength(decoded, "utf8") + 1;
      stderrLines.push(decoded);
      stderrBytes += lineBytes;
      while (stderrBytes > MAX_FFMPEG_STDERR_BYTES && stderrLines.length > 1) {
        const removed = stderrLines.shift()!;
        stderrBytes -= Buffer.byteLength(removed, "utf8") + 1;
      }
      if (stderrBytes > MAX_FFMPEG_STDERR_BYTES && stderrLines.length === 1) {
        stderrLines[0] = truncateGraphemes(stderrLines[0], MAX_ERROR_SUMMARY_CHARS);
        stderrBytes = Buffer.byteLength(stderrLines[0], "utf8");
      }
    };

    child.stderr?.on("data", (chunk: Buffer | Uint8Array) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      stderrPending = Buffer.concat([stderrPending, buf]);
      let newline = stderrPending.indexOf(0x0a);
      while (newline >= 0) {
        pushStderrLine(stderrPending.subarray(0, newline));
        stderrPending = stderrPending.subarray(newline + 1);
        newline = stderrPending.indexOf(0x0a);
      }
      if (stderrPending.byteLength > MAX_FFMPEG_STDERR_BYTES) {
        stderrPending = stderrPending.subarray(stderrPending.byteLength - MAX_FFMPEG_STDERR_BYTES);
      }
    });

    const stdoutChunks: Buffer[] = [];
    let stdoutBytes = 0;
    if (options.captureStdout) {
      child.stdout?.on("data", (chunk: Buffer | Uint8Array) => {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        if (stdoutBytes >= MAX_FFPROBE_STDOUT_BYTES) return;
        const allowed = Math.min(buf.byteLength, MAX_FFPROBE_STDOUT_BYTES - stdoutBytes);
        stdoutChunks.push(buf.subarray(0, allowed));
        stdoutBytes += allowed;
      });
    }

    return new Promise((resolvePromise, rejectPromise) => {
      let settled = false;
      const cleanup = () => {
        clearTimeout(timer);
        options.signal?.removeEventListener("abort", onAbort);
      };
      const killChild = () => {
        try {
          child.kill("SIGKILL");
        } catch {
          try {
            child.kill();
          } catch {
            /* process already exited */
          }
        }
      };
      const fail = (error: Error) => {
        if (settled) return;
        settled = true;
        cleanup();
        rejectPromise(error);
      };
      const onAbort = () => {
        killChild();
        fail(new Error(`${binaryLabel} aborted.`));
      };
      const timer = setTimeout(() => {
        killChild();
        fail(new Error(`${binaryLabel} timed out after ${timeoutMs}ms.`));
      }, timeoutMs);

      options.signal?.addEventListener("abort", onAbort, { once: true });

      child.once("error", (error: Error) => {
        fail(new Error(`${binaryLabel} failed to start: ${error.message}`, { cause: error }));
      });

      child.once("close", (code, sig) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (stderrPending.byteLength > 0) {
          pushStderrLine(stderrPending);
          stderrPending = Buffer.alloc(0);
        }
        const stderrText = stderrLines.join("\n").trim();
        if (code === 0) {
          const stdoutText = options.captureStdout
            ? new TextDecoder("utf-8", { fatal: false }).decode(Buffer.concat(stdoutChunks))
            : "";
          resolvePromise({
            stdout: stdoutText,
            stderr: stderrText,
            elapsedMs: elapsedSince(startedAt),
          });
          return;
        }
        const tail =
          stderrLines.filter((line) => line.trim().length > 0).at(-1) ?? "no stderr output";
        const detail = truncateGraphemes(tail, MAX_ERROR_SUMMARY_CHARS);
        rejectPromise(
          new Error(`${binaryLabel} exited with code ${code ?? sig ?? "unknown"}: ${detail}`),
        );
      });
    });
  }

  async probeMedia(
    filePath: string,
    workspaceRoot?: string,
    options?: { timeoutMs?: number; signal?: AbortSignal },
  ): Promise<MediaProbeResult> {
    const root = this.resolveRoot(workspaceRoot);
    const absPath = await resolveSafeWorkspacePath(root, filePath);
    const ffprobe = await this.requireFfprobe();
    const { stdout } = await this.runProcess(
      ffprobe,
      "ffprobe",
      ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", absPath],
      {
        timeoutMs: options?.timeoutMs ?? Math.min(30_000, this.defaultTimeoutMs),
        signal: options?.signal,
        captureStdout: true,
      },
    );

    let parsed: {
      format?: { duration?: unknown; format_name?: unknown; size?: unknown };
      streams?: Array<{
        codec_type?: unknown;
        width?: unknown;
        height?: unknown;
        duration?: unknown;
      }>;
    };
    try {
      parsed = JSON.parse(stdout) as typeof parsed;
    } catch (error) {
      throw new Error("ffprobe returned invalid JSON output.", { cause: error });
    }

    const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
    const videoStream = streams.find((stream) => stream.codec_type === "video");
    const audioStream = streams.find((stream) => stream.codec_type === "audio");

    const rawDuration = Number(
      parsed.format?.duration ?? videoStream?.duration ?? audioStream?.duration ?? 0,
    );
    const durationSec = Number.isFinite(rawDuration) && rawDuration >= 0 ? rawDuration : 0;

    const rawSize = Number(parsed.format?.size);
    const sizeBytes =
      Number.isFinite(rawSize) && rawSize >= 0
        ? Math.round(rawSize)
        : ((await stat(absPath).catch(() => undefined))?.size ?? 0);

    const width =
      typeof videoStream?.width === "number" && videoStream.width > 0
        ? videoStream.width
        : undefined;
    const height =
      typeof videoStream?.height === "number" && videoStream.height > 0
        ? videoStream.height
        : undefined;
    const format =
      typeof parsed.format?.format_name === "string" && parsed.format.format_name.trim()
        ? parsed.format.format_name.trim()
        : undefined;

    return {
      durationSec,
      ...(width !== undefined ? { width } : {}),
      ...(height !== undefined ? { height } : {}),
      hasVideo: Boolean(videoStream),
      hasAudio: Boolean(audioStream),
      ...(format !== undefined ? { format } : {}),
      sizeBytes,
    };
  }

  async concatClips(input: ConcatClipsInput): Promise<ConcatClipsResult> {
    if (!input.clips.length) {
      throw new Error("concatClips requires at least one clip.");
    }
    const root = this.resolveRoot(input.workspaceRoot);
    const resolvedClips = await Promise.all(
      input.clips.map(async (clip) => {
        if (
          clip.trimStartSec !== undefined &&
          (!Number.isFinite(clip.trimStartSec) || clip.trimStartSec < 0)
        ) {
          throw new Error("trimStartSec must be a non-negative number.");
        }
        if (
          clip.trimEndSec !== undefined &&
          (!Number.isFinite(clip.trimEndSec) || clip.trimEndSec <= (clip.trimStartSec ?? 0))
        ) {
          throw new Error("trimEndSec must be greater than trimStartSec.");
        }
        return {
          ...clip,
          absPath: await resolveSafeWorkspacePath(root, clip.path),
        };
      }),
    );
    const absOutput = await resolveSafeWorkspacePath(root, input.outputPath);
    await mkdir(dirname(absOutput), { recursive: true });

    const ffmpeg = await this.requireFfmpeg();
    const args: string[] = ["-hide_banner", "-loglevel", "error", "-y"];
    for (const clip of resolvedClips) {
      if (clip.trimStartSec !== undefined && clip.trimStartSec > 0) {
        args.push("-ss", String(clip.trimStartSec));
      }
      if (clip.trimEndSec !== undefined) {
        args.push("-to", String(clip.trimEndSec));
      }
      args.push("-i", clip.absPath);
    }

    const includeAudio = input.includeAudio !== false;
    const targetW = input.width ? ensureEvenDimension(input.width) : undefined;
    const targetH = input.height ? ensureEvenDimension(input.height) : undefined;
    const targetFps =
      input.fps !== undefined && Number.isFinite(input.fps) && input.fps > 0
        ? Math.round(input.fps)
        : undefined;

    const filterParts: string[] = [];
    const concatInputs: string[] = [];
    for (let i = 0; i < resolvedClips.length; i++) {
      const videoChain: string[] = [];
      if (targetW && targetH) {
        videoChain.push(
          `scale=${targetW}:${targetH}:force_original_aspect_ratio=decrease`,
          `pad=${targetW}:${targetH}:(ow-iw)/2:(oh-ih)/2:black`,
          "setsar=1",
        );
      }
      if (targetFps) {
        videoChain.push(`fps=${targetFps}`);
      }
      videoChain.push("setpts=PTS-STARTPTS");
      filterParts.push(`[${i}:v]${videoChain.join(",")}[v${i}]`);
      if (includeAudio) {
        filterParts.push(`[${i}:a]asetpts=PTS-STARTPTS[a${i}]`);
        concatInputs.push(`[v${i}][a${i}]`);
      } else {
        concatInputs.push(`[v${i}]`);
      }
    }

    if (includeAudio) {
      filterParts.push(
        `${concatInputs.join("")}concat=n=${resolvedClips.length}:v=1:a=1[outv][outa]`,
      );
    } else {
      filterParts.push(`${concatInputs.join("")}concat=n=${resolvedClips.length}:v=1:a=0[outv]`);
    }

    args.push("-filter_complex", filterParts.join(";"));
    args.push("-map", "[outv]");
    if (includeAudio) {
      args.push("-map", "[outa]");
    }
    args.push("-c:v", "libx264", "-pix_fmt", "yuv420p");
    if (includeAudio) {
      args.push("-c:a", "aac", "-b:a", "192k");
    } else {
      args.push("-an");
    }
    args.push("-movflags", "+faststart", absOutput);

    const { elapsedMs } = await this.runProcess(ffmpeg, "ffmpeg", args, {
      timeoutMs: input.timeoutMs,
      signal: input.signal,
    });
    return {
      outputPath: absOutput,
      clipCount: resolvedClips.length,
      elapsedMs,
    };
  }

  async mixAudio(input: MixAudioInput): Promise<MixAudioResult> {
    if (!input.musicPath && !input.voiceoverPath) {
      throw new Error("mixAudio requires at least musicPath or voiceoverPath.");
    }
    const root = this.resolveRoot(input.workspaceRoot);
    const absVideo = await resolveSafeWorkspacePath(root, input.videoPath);
    const absMusic = input.musicPath
      ? await resolveSafeWorkspacePath(root, input.musicPath)
      : undefined;
    const absVoiceover = input.voiceoverPath
      ? await resolveSafeWorkspacePath(root, input.voiceoverPath)
      : undefined;
    const absOutput = await resolveSafeWorkspacePath(root, input.outputPath);
    await mkdir(dirname(absOutput), { recursive: true });

    const ffmpeg = await this.requireFfmpeg();
    const args: string[] = ["-hide_banner", "-loglevel", "error", "-y", "-i", absVideo];
    let nextInputIndex = 1;
    let musicIndex = -1;
    let voiceIndex = -1;

    if (absMusic) {
      args.push("-i", absMusic);
      musicIndex = nextInputIndex++;
    }
    if (absVoiceover) {
      args.push("-i", absVoiceover);
      voiceIndex = nextInputIndex++;
    }

    const rawMusicVol = input.musicVolume ?? 0.35;
    const musicVolume = Number.isFinite(rawMusicVol) ? Math.max(0, Math.min(2, rawMusicVol)) : 0.35;
    const rawDuckDb = input.duckMusicDb ?? -14;
    const duckMagnitudeDb = Number.isFinite(rawDuckDb)
      ? Math.max(1, Math.min(36, Math.abs(rawDuckDb)))
      : 14;
    const ratio = Math.max(2, Math.min(20, Math.round(duckMagnitudeDb / 1.5)));
    const keepOriginal = input.keepOriginalAudio === true;

    let filterComplex: string;
    let ducked = false;

    if (musicIndex >= 0 && voiceIndex >= 0) {
      ducked = true;
      const parts = [
        `[${voiceIndex}:a]asplit=2[vo_sc][vo_mix]`,
        `[${musicIndex}:a]volume=${musicVolume}[music_bed]`,
        `[music_bed][vo_sc]sidechaincompress=threshold=0.02:ratio=${ratio}:attack=20:release=250:level_sc=1[music_ducked]`,
      ];
      if (keepOriginal) {
        parts.push(
          `[0:a][music_ducked][vo_mix]amix=inputs=3:duration=first:dropout_transition=2:normalize=0[aout]`,
        );
      } else {
        parts.push(
          `[music_ducked][vo_mix]amix=inputs=2:duration=first:dropout_transition=2:normalize=0[aout]`,
        );
      }
      filterComplex = parts.join(";");
    } else if (musicIndex >= 0) {
      if (keepOriginal) {
        filterComplex = `[${musicIndex}:a]volume=${musicVolume}[music_bed];[0:a][music_bed]amix=inputs=2:duration=first:dropout_transition=2:normalize=0[aout]`;
      } else {
        filterComplex = `[${musicIndex}:a]volume=${musicVolume}[aout]`;
      }
    } else {
      if (keepOriginal) {
        filterComplex = `[0:a][${voiceIndex}:a]amix=inputs=2:duration=first:dropout_transition=2:normalize=0[aout]`;
      } else {
        filterComplex = `[${voiceIndex}:a]anull[aout]`;
      }
    }

    args.push(
      "-filter_complex",
      filterComplex,
      "-map",
      "0:v:0",
      "-map",
      "[aout]",
      "-c:v",
      "copy",
      "-c:a",
      "aac",
      "-b:a",
      "192k",
      "-shortest",
      "-movflags",
      "+faststart",
      absOutput,
    );

    const { elapsedMs } = await this.runProcess(ffmpeg, "ffmpeg", args, {
      timeoutMs: input.timeoutMs,
      signal: input.signal,
    });
    return { outputPath: absOutput, ducked, elapsedMs };
  }

  async burnSubtitles(input: BurnSubtitlesInput): Promise<BurnSubtitlesResult> {
    const root = this.resolveRoot(input.workspaceRoot);
    const absVideo = await resolveSafeWorkspacePath(root, input.videoPath);
    const absSubtitles = await resolveSafeWorkspacePath(root, input.subtitlePath);
    const absOutput = await resolveSafeWorkspacePath(root, input.outputPath);
    await mkdir(dirname(absOutput), { recursive: true });

    const ffmpeg = await this.requireFfmpeg();
    const escapedSubPath = escapeSubtitlesFilterPath(absSubtitles);
    const args = [
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      "-i",
      absVideo,
      "-vf",
      `subtitles='${escapedSubPath}'`,
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "copy",
      "-movflags",
      "+faststart",
      absOutput,
    ];

    const { elapsedMs } = await this.runProcess(ffmpeg, "ffmpeg", args, {
      timeoutMs: input.timeoutMs,
      signal: input.signal,
    });
    return { outputPath: absOutput, elapsedMs };
  }

  async formatSocial(input: FormatSocialInput): Promise<FormatSocialResult> {
    const spec = SOCIAL_FORMAT_PRESETS[input.preset];
    if (!spec) {
      throw new Error(`Unsupported social format preset: ${String(input.preset)}`);
    }
    const root = this.resolveRoot(input.workspaceRoot);
    const absInput = await resolveSafeWorkspacePath(root, input.inputPath);
    const absOutput = await resolveSafeWorkspacePath(root, input.outputPath);
    const absPoster = input.posterPath
      ? await resolveSafeWorkspacePath(root, input.posterPath)
      : undefined;
    await mkdir(dirname(absOutput), { recursive: true });

    const ffmpeg = await this.requireFfmpeg();
    const filter = [
      `scale=${spec.width}:${spec.height}:force_original_aspect_ratio=increase`,
      `crop=${spec.width}:${spec.height}`,
      "setsar=1",
    ].join(",");

    const args = [
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      "-i",
      absInput,
      "-vf",
      filter,
      "-r",
      String(spec.fps),
      "-c:v",
      "libx264",
      "-preset",
      "medium",
      "-crf",
      "20",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-b:a",
      "192k",
      "-ar",
      "48000",
      "-movflags",
      "+faststart",
      absOutput,
    ];

    const startedAt = monotonicNow();
    await this.runProcess(ffmpeg, "ffmpeg", args, {
      timeoutMs: input.timeoutMs,
      signal: input.signal,
    });

    if (absPoster && input.posterPath) {
      await this.extractFrame({
        videoPath: input.outputPath,
        atSec: input.posterAtSec ?? 0.5,
        outputPath: input.posterPath,
        workspaceRoot: root,
        timeoutMs: input.timeoutMs,
        signal: input.signal,
      });
    }

    return {
      outputPath: absOutput,
      preset: input.preset,
      width: spec.width,
      height: spec.height,
      posterPath: absPoster ?? null,
      elapsedMs: elapsedSince(startedAt),
    };
  }

  async extractFrame(input: ExtractFrameInput): Promise<ExtractFrameResult> {
    if (!Number.isFinite(input.atSec) || input.atSec < 0) {
      throw new Error("extractFrame atSec must be a non-negative number.");
    }
    const root = this.resolveRoot(input.workspaceRoot);
    const absVideo = await resolveSafeWorkspacePath(root, input.videoPath);
    const absOutput = await resolveSafeWorkspacePath(root, input.outputPath);
    await mkdir(dirname(absOutput), { recursive: true });

    const ffmpeg = await this.requireFfmpeg();
    const args = [
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      "-ss",
      String(input.atSec),
      "-i",
      absVideo,
      "-frames:v",
      "1",
      absOutput,
    ];

    const { elapsedMs } = await this.runProcess(ffmpeg, "ffmpeg", args, {
      timeoutMs: input.timeoutMs,
      signal: input.signal,
    });
    return {
      outputPath: absOutput,
      atSec: input.atSec,
      elapsedMs,
    };
  }
}
