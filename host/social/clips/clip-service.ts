import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { mkdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import {
  CLIP_SOURCE_LIMITS,
  type ClipCreateInput,
  type ClipJob,
  type ClipSpeech,
} from "../../../src/features/social/model/publishingKit";
import { parseSocialPolicies } from "../../../src/features/social/model/socialPolicy";
import { elapsedSince, monotonicNow } from "../../../src/shared/lib/time/timestamps";
import { writeFileAtomic } from "../../storage/atomic-write";
import { FfmpegComposer } from "../../studio/compose/ffmpeg-compose";
import { sanitizeSocialError } from "../core/social-helpers";
import type { SocialServiceApi } from "../core/social-service-api";
import { allRecords } from "../publishing/kit-scope";
import { addLibraryItem } from "../publishing/media-library";
import { SOCIAL_BUFFERED_VIDEO_BYTES } from "../social-media";
import type { SocialAudienceStore } from "../store/social-audience-store";
import { readLevels, speechWindows, transcribeWindows } from "./clip-audio";
import { assDocument, clipCaptions } from "./clip-captions";
import {
  assertClipFfmpeg,
  CLIP_FORMATS,
  extractAudioArgs,
  progressSeconds,
  renderClipArgs,
} from "./clip-ffmpeg";
import { ownedVideo, registerOwnedFile } from "./clip-media";
import { runClipCommand } from "./clip-process";
import type { ClipRuntime } from "./clip-runtime";
import {
  assertSegments,
  type ClipSegment,
  parseSegments,
  pickSegments,
  segmentPrompt,
  speechDenseSegments,
  transcriptParts,
  type TranscriptPiece,
} from "./clip-segments";

export const CLIP_INTERRUPTED =
  "bycoda Host stopped while this job was running. Create the clips again to retry.";
/** Temporary files of all jobs. Nothing in it outlives its job. */
const WORK_FOLDER = "clip-work";
const MAX_WAITING = 10;
/** Finished jobs kept as history, without their source video. */
const KEPT_JOBS = 50;
const MODEL_DEADLINE_MS = 120_000;
/** Progress is durable and wakes every open Social screen, so it is written at this pace. */
const PROGRESS_INTERVAL_MS = 2_000;

type Active = { id: string; controller: AbortController; done: Promise<void> };
type Request = { actorId: string; speech: ClipSpeech };

export const clipJobEnded = (job: ClipJob) =>
  job.status === "done" || job.status === "failed" || job.status === "cancelled";

/** Durable clip jobs, one at a time. */
export class ClipService {
  readonly ready: Promise<void>;
  private readonly waiting: string[] = [];
  /** Who asked and with which engine settings. Not stored: a restart ends the job anyway. */
  private readonly requests = new Map<string, Request>();
  private active?: Active;
  private closing = false;
  /** Runs jobs in the Host's own context: a job outlives the request that created it. */
  private readonly detached: <T>(work: () => T) => T;

  constructor(
    private readonly runtime: ClipRuntime,
    private readonly service: SocialServiceApi,
    private readonly audience: SocialAudienceStore,
    private readonly now: () => number = Date.now,
  ) {
    this.detached = runtime.store.db.outsideScope(() => AsyncLocalStorage.snapshot());
    this.ready = this.detached(() => this.recover());
    this.ready.catch((error) =>
      console.error("Clip jobs could not be recovered:", sanitizeSocialError(error)),
    );
  }

  private get workFolder() {
    return join(this.runtime.directory, WORK_FOLDER);
  }

  private async recover(): Promise<void> {
    await rm(this.workFolder, { recursive: true, force: true, maxRetries: 3 });
    for (const job of await this.jobs())
      if (!clipJobEnded(job)) await this.put({ ...job, status: "failed", error: CLIP_INTERRUPTED });
  }

  private put(job: ClipJob): Promise<ClipJob> {
    return this.audience.putRecord("clip-job", job.id, {
      ...job,
      // The upload ID keeps the file, up to 4 GiB; an ended job hands it to media retention.
      ...(clipJobEnded(job) ? { source: { kind: "video" as const } } : {}),
      updatedAt: this.now(),
    });
  }

  /** Newest first. */
  async jobs(): Promise<ClipJob[]> {
    return (await allRecords(this.audience, "clip-job", 1_000)).sort(
      (a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : -1),
    );
  }

  async get(id: string): Promise<ClipJob> {
    const job = await this.audience.getRecord("clip-job", id);
    if (!job) throw new Error("Clip job not found.");
    return job;
  }

  async create(actorId: string, input: ClipCreateInput): Promise<ClipJob> {
    await this.ready;
    if (this.closing) throw new Error("bycoda Host is stopping.");
    if (this.waiting.length >= MAX_WAITING)
      throw new Error("Too many clip jobs are waiting. Let one finish or cancel it first.");
    const { bytes } = await ownedVideo(this.runtime, input.source);
    if (bytes > CLIP_SOURCE_LIMITS.bytes)
      throw new Error("Clips can be cut from a video of at most 4 GiB.");
    const speech = input.speech ?? { engine: "local" };
    const at = this.now();
    const job = await this.put({
      id: randomUUID(),
      ...(input.projectId ? { projectId: input.projectId } : {}),
      name: input.name,
      source: input.source,
      options: input.options,
      status: "queued",
      progress: 0,
      clips: [],
      engine: speech.engine,
      createdAt: at,
      updatedAt: at,
    });
    for (const old of (await this.jobs()).filter(clipJobEnded).slice(KEPT_JOBS))
      await this.audience.deleteRecord("clip-job", old.id);
    this.requests.set(job.id, { actorId, speech });
    this.waiting.push(job.id);
    this.detached(() => this.next());
    return job;
  }

  async cancel(id: string): Promise<ClipJob> {
    await this.ready;
    const job = await this.audience.transaction(async () => {
      const current = await this.get(id);
      return clipJobEnded(current) ? current : await this.put({ ...current, status: "cancelled" });
    });
    const index = this.waiting.indexOf(id);
    if (index >= 0) {
      this.waiting.splice(index, 1);
      this.requests.delete(id);
    }
    if (this.active?.id === id) this.active.controller.abort();
    return job;
  }

  /** Stops the running job without a final state; the next start marks it as interrupted. */
  async close(): Promise<void> {
    this.closing = true;
    this.waiting.length = 0;
    this.active?.controller.abort();
    await this.active?.done;
  }

  /** Resolves when no job runs or waits. */
  async idle(): Promise<void> {
    while (this.active) await this.active.done;
  }

  private next(): void {
    if (this.active || this.closing) return;
    const id = this.waiting.shift();
    if (!id) return;
    const controller = new AbortController();
    const done = this.run(id, controller.signal)
      .catch((error) => console.error("A clip job ended badly:", sanitizeSocialError(error)))
      .then(() => {
        this.requests.delete(id);
        this.active = undefined;
        this.next();
      });
    this.active = { id, controller, done };
  }

  /** Changes a running job. A job that was cancelled meanwhile keeps that state. */
  private async patch(
    id: string,
    signal: AbortSignal,
    change: Partial<ClipJob> | ((job: ClipJob) => Promise<Partial<ClipJob>>),
  ): Promise<ClipJob> {
    return await this.audience.transaction(async () => {
      signal.throwIfAborted();
      const job = await this.get(id);
      if (clipJobEnded(job)) throw new Error("The clip job already ended.");
      return await this.put({
        ...job,
        ...(typeof change === "function" ? await change(job) : change),
      });
    });
  }

  private async run(id: string, signal: AbortSignal): Promise<void> {
    const folder = join(this.workFolder, id);
    try {
      const request = this.requests.get(id);
      if (!request) throw new Error(CLIP_INTERRUPTED);
      await mkdir(folder, { recursive: true, mode: 0o700 });
      await this.produce(await this.get(id), request, folder, signal);
    } catch (error) {
      // Cancelled jobs already have their state, and a stopping Host leaves it to the next start.
      if (!signal.aborted)
        await this.patch(id, signal, { status: "failed", error: sanitizeSocialError(error) });
    } finally {
      await rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  }

  /** Reports a step's share of the whole job, at most every two seconds. */
  private progress(id: string, signal: AbortSignal, from: number, to: number) {
    let last = monotonicNow();
    let pending: Promise<unknown> = Promise.resolve();
    return {
      report: (share: number) => {
        if (signal.aborted || elapsedSince(last) < PROGRESS_INTERVAL_MS) return;
        last = monotonicNow();
        const progress = Math.round(from + (to - from) * Math.min(1, Math.max(0, share)));
        // A lost progress write is repaired by the next one; the job's own steps report failures.
        pending = pending.then(() => this.patch(id, signal, { progress })).catch(() => undefined);
      },
      settled: () => pending,
    };
  }

  private async produce(
    job: ClipJob,
    request: Request,
    folder: string,
    signal: AbortSignal,
  ): Promise<void> {
    const { runtime } = this;
    const { options } = job;
    const run = runtime.run ?? runClipCommand;
    const ffmpeg = await runtime.findFfmpeg();
    if (!ffmpeg)
      throw new Error(
        "Clips need FFmpeg on this computer. Install FFmpeg, add it to PATH, then try again.",
      );
    await this.patch(job.id, signal, { status: "transcribing", progress: 1 });
    await assertClipFfmpeg(ffmpeg, run, { captions: options.captions, cwd: folder, signal });
    const source = await ownedVideo(runtime, job.source);
    const probe = await new FfmpegComposer({
      workspaceRoot: join(runtime.directory, "media"),
      findFfmpeg: async () => ffmpeg,
      findFfprobe: () => runtime.findFfprobe(ffmpeg),
    }).probeMedia(source.path, undefined, { signal });
    const duration = probe.durationSec;
    if (!probe.hasVideo) throw new Error("This file has no video picture.");
    if (!probe.hasAudio)
      throw new Error("This video has no sound. Clips are chosen from what is said in it.");
    if (duration < CLIP_SOURCE_LIMITS.minSeconds)
      throw new Error("The video is shorter than 10 seconds.");
    if (duration > CLIP_SOURCE_LIMITS.maxSeconds)
      throw new Error("Clips can be cut from a video of at most 2 hours.");

    const pieces = await this.transcribe(job, request, folder, signal, {
      ffmpeg,
      source: source.path,
      duration,
    });
    if (!pieces.length) throw new Error("No speech was found in this video.");

    await this.patch(job.id, signal, { status: "selecting", progress: 55 });
    const choice = await this.select(job, pieces, duration, signal);
    if (!choice.segments.length)
      throw new Error("No part of this video has enough speech for a clip.");
    await this.patch(job.id, signal, {
      status: "rendering",
      progress: 60,
      selection: choice.selection,
      ...(choice.reason ? { selectionReason: choice.reason } : {}),
    });

    for (const [index, segment] of choice.segments.entries()) {
      const from = 60 + (40 * index) / choice.segments.length;
      const to = 60 + (40 * (index + 1)) / choice.segments.length;
      const output = join(folder, `clip-${index}.mp4`);
      const captions = options.captions ? clipCaptions(pieces, segment, options.aspectRatio) : [];
      const captionFile = `captions-${index}.ass`;
      if (captions.length)
        await writeFileAtomic(
          join(folder, captionFile),
          assDocument(captions, options.aspectRatio),
        );
      const seconds = segment.end - segment.start;
      const progress = this.progress(job.id, signal, from, to);
      await run({
        file: ffmpeg,
        args: renderClipArgs({
          source: source.path,
          output,
          start: segment.start,
          end: segment.end,
          aspectRatio: options.aspectRatio,
          ...(captions.length ? { captions: captionFile } : {}),
        }),
        label: "Rendering a clip",
        cwd: folder,
        timeoutMs: Math.min(30 * 60_000, 120_000 + seconds * 15_000),
        signal,
        onLine: (line) => {
          const written = progressSeconds(line);
          if (written !== undefined) progress.report(written / seconds);
        },
      });
      await progress.settled();
      if ((await stat(output)).size > SOCIAL_BUFFERED_VIDEO_BYTES)
        throw new Error("A clip is larger than 64 MiB. Choose a shorter longest length.");
      await this.store(job, request, segment, output, Math.round(to), signal);
    }
    await this.patch(job.id, signal, { status: "done", progress: 100 });
  }

  private async transcribe(
    job: ClipJob,
    request: Request,
    folder: string,
    signal: AbortSignal,
    media: { ffmpeg: string; source: string; duration: number },
  ): Promise<TranscriptPiece[]> {
    const audio = join(folder, "audio.pcm");
    const extraction = this.progress(job.id, signal, 1, 8);
    await (this.runtime.run ?? runClipCommand)({
      file: media.ffmpeg,
      args: extractAudioArgs(media.source, audio),
      label: "Reading the sound",
      cwd: folder,
      timeoutMs: 120_000 + media.duration * 500,
      signal,
      onLine: (line) => {
        const written = progressSeconds(line);
        if (written !== undefined) extraction.report(written / media.duration);
      },
    });
    await extraction.settled();
    const windows = speechWindows(await readLevels(audio, signal));
    if (!windows.length) return [];
    const recognition = this.progress(job.id, signal, 8, 55);
    const transcriber = this.runtime.openSpeech(request.speech, job.options.language);
    try {
      return await transcribeWindows({
        audio,
        windows,
        transcriber,
        signal,
        onProgress: recognition.report,
      });
    } finally {
      transcriber.close();
      await recognition.settled();
    }
  }

  /** Asks the owner's text model; without a usable answer the parts with the most speech are used. */
  private async select(
    job: ClipJob,
    pieces: TranscriptPiece[],
    duration: number,
    signal: AbortSignal,
  ): Promise<{
    segments: ClipSegment[];
    selection: NonNullable<ClipJob["selection"]>;
    reason?: ClipJob["selectionReason"];
  }> {
    const { options } = job;
    const bySpeech = (reason: ClipJob["selectionReason"]) => ({
      segments: assertSegments(speechDenseSegments(pieces, options, duration), options, duration),
      selection: "speech" as const,
      reason,
    });
    if ((await this.service.setting("ai.stopped")) === "true") return bySpeech("ai_stopped");
    const saved = await this.service.setting("policies");
    const policies = saved ? parseSocialPolicies(JSON.parse(saved)) : undefined;
    const agent =
      policies?.global.agent ??
      Object.values(policies?.platforms ?? {}).find((policy) => policy?.agent)?.agent;
    const generate = this.service.generateText;
    if (!agent || !generate) return bySpeech("no_model");
    try {
      const candidates = [];
      for (const part of transcriptParts(pieces)) {
        const answer = await generate(
          agent,
          segmentPrompt(part, options),
          AbortSignal.any([signal, AbortSignal.timeout(MODEL_DEADLINE_MS)]),
          { operationId: `clips:${job.id}:${part.offset}`, actorScope: "clips" },
        );
        candidates.push(...parseSegments(answer, pieces, options));
      }
      const segments = pickSegments(candidates, options.count);
      if (!segments.length) return bySpeech("model_failed");
      return { segments: assertSegments(segments, options, duration), selection: "ai" };
    } catch {
      // Provider errors can hold credentials, so only the reason code is kept.
      signal.throwIfAborted();
      return bySpeech("model_failed");
    }
  }

  /** The library item and the job's result are one write, so a clip is never in only one of them. */
  private async store(
    job: ClipJob,
    { actorId }: Request,
    segment: ClipSegment,
    file: string,
    progress: number,
    signal: AbortSignal,
  ): Promise<void> {
    signal.throwIfAborted();
    const uploadId = await registerOwnedFile(this.runtime, actorId, file);
    const { width, height } = CLIP_FORMATS[job.options.aspectRatio];
    await this.patch(job.id, signal, async (current) => {
      const item = await addLibraryItem(this.audience, this.now(), {
        name: segment.title,
        ...(job.projectId ? { projectId: job.projectId } : {}),
        media: { kind: "video", uploadId },
        source: "clip",
        width,
        height,
        durationSeconds: Number((segment.end - segment.start).toFixed(2)),
      });
      return {
        progress,
        clips: [
          ...current.clips,
          {
            libraryItemId: item.id,
            title: segment.title,
            startSeconds: Number(segment.start.toFixed(2)),
            endSeconds: Number(segment.end.toFixed(2)),
          },
        ],
      };
    });
  }
}
