import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type {
  ClipJob,
  LibraryItem,
  LibraryListResult,
} from "../../../src/features/social/model/publishingKit";
import type { StudioJob } from "../../../src/shared/model/host-contracts/studio";
import { findFfmpegOnPath } from "../../browser/browser-recording-encode";
import { closeSpawnWorker } from "../../execution/spawn-worker";
import { FfmpegComposer, findFfprobeOnPath } from "../../studio/compose/ffmpeg-compose";
import type { SocialTextGenerator } from "../social-generation";
import { cleanups, fixture, runCleanups } from "../social-test-support";
import type { ClipTranscriber } from "./clip-audio";
import { registerOwnedFile } from "./clip-media";
import { runClipCommand, type ClipCommand } from "./clip-process";
import { attachClips, closeClips, clipHost, type ClipRuntime } from "./clip-runtime";
import { CLIP_INTERRUPTED } from "./clip-service";

const ffmpeg = await findFfmpegOnPath();
const ffprobe = ffmpeg && (await findFfprobeOnPath(ffmpeg));
const available = Boolean(ffmpeg && ffprobe);

let media: string;
beforeAll(async () => {
  media = await mkdtemp(join(tmpdir(), "bycoda-clip-media-"));
  if (!ffmpeg) return;
  // 40 s: a moving picture and a tone that pauses for one second in every five.
  await promisify(execFile)(ffmpeg, [
    "-hide_banner",
    "-loglevel",
    "error",
    "-y",
    "-f",
    "lavfi",
    "-i",
    "testsrc=size=320x180:rate=10:duration=40",
    "-f",
    "lavfi",
    "-i",
    "aevalsrc='if(lt(mod(t,5),4),0.4*sin(880*t),0)':d=40:s=16000",
    "-c:v",
    "libx264",
    "-preset",
    "ultrafast",
    "-c:a",
    "aac",
    "-shortest",
    join(media, "source.mp4"),
  ]);
  await promisify(execFile)(ffmpeg, [
    "-hide_banner",
    "-loglevel",
    "error",
    "-y",
    "-f",
    "lavfi",
    "-i",
    "testsrc=size=64x48",
    "-frames:v",
    "1",
    join(media, "image.png"),
  ]);
}, 60_000);
afterEach(runCleanups);
afterAll(async () => {
  await closeSpawnWorker();
  await rm(media, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const options = { count: 2, maxSeconds: 10, aspectRatio: "9:16", captions: true } as const;

async function setup(
  overrides: Partial<ClipRuntime> = {},
  generate?: SocialTextGenerator,
  transcribe: ClipTranscriber["transcribe"] = async () => "Words that {were} said",
) {
  const social = await fixture(generate);
  const close = vi.fn();
  const openSpeech = vi.fn<ClipRuntime["openSpeech"]>(() => ({ parallel: 1, transcribe, close }));
  const runtime = (): ClipRuntime => ({
    store: social.store,
    directory: social.directory,
    findFfmpeg: async () => ffmpeg ?? "ffmpeg",
    findFfprobe: async () => ffprobe || "ffprobe",
    openSpeech,
    ...overrides,
  });
  await social.social.ready;
  attachClips(social.social, runtime());
  // Before the fixture closes the database.
  cleanups.push(() => closeClips(social.social));
  const upload = async (file = "source.mp4") => {
    const staged = join(social.directory, "staged");
    await copyFile(join(media, file), staged);
    return await registerOwnedFile(runtime(), "owner-device", staged);
  };
  const create = async (extra: Record<string, unknown> = {}) =>
    await social.call<ClipJob>("clips.create", {
      name: "Talk",
      source: { kind: "video", uploadId: await upload() },
      options,
      ...extra,
    });
  const work = () => readdir(join(social.directory, "clip-work")).catch(() => []);
  return { social, runtime, upload, create, work, openSpeech, close };
}

const uploads = async (directory: string) => (await readdir(join(directory, "media"))).length;

describe.skipIf(!available)("clips from a video", () => {
  it("renders the model's choice as captioned library items and removes its work files", async () => {
    const generate = vi.fn<SocialTextGenerator>(async () =>
      JSON.stringify({
        clips: [
          { from: 0, to: 1, title: "First", score: 10 },
          { from: 4, to: 5, title: "Second", score: 90 },
        ],
      }),
    );
    const rendered: string[] = [];
    const s = await setup(
      {
        run: async (command: ClipCommand) => {
          const captions = command.args.find((arg) => arg.includes(",ass="));
          if (captions)
            rendered.push(await readFile(join(command.cwd, captions.split(",ass=")[1]), "utf8"));
          await runClipCommand(command);
        },
      },
      generate,
    );
    await s.social.call("policy.save", {
      policies: { global: { agent: { provider: "codex", model: "test" } }, platforms: {} },
    });
    const created = await s.create({ projectId: s.social.a.id });
    expect(created).toMatchObject({ status: "queued", engine: "local", clips: [] });
    await clipHost(s.social.social).clips.idle();
    const job = await s.social.call<ClipJob>("clips.get", { id: created.id });
    expect(job.error).toBeUndefined();
    expect(job).toMatchObject({ status: "done", progress: 100, selection: "ai" });
    expect(job.clips.map(({ title }) => title)).toEqual(["First", "Second"]);
    expect(generate).toHaveBeenCalledTimes(1);
    expect(rendered).toHaveLength(2);
    expect(rendered[0]).toContain("Words that (were) said");

    const { items } = await s.social.call<LibraryListResult>("library.list");
    expect(items.map(({ source, projectId }) => [source, projectId])).toEqual([
      ["clip", s.social.a.id],
      ["clip", s.social.a.id],
    ]);
    const first = items.find(({ id }) => id === job.clips[0].libraryItemId)!;
    const probe = await new FfmpegComposer({
      workspaceRoot: join(s.social.directory, "media"),
      findFfmpeg: async () => ffmpeg,
      findFfprobe: async () => ffprobe || undefined,
    }).probeMedia(first.media.uploadId!);
    expect(probe).toMatchObject({ width: 1080, height: 1920, hasAudio: true });
    expect(probe.durationSec).toBeCloseTo(first.durationSeconds!, 0);
    expect(await s.work()).toEqual([]);
    expect(s.close).toHaveBeenCalledOnce();
  }, 120_000);

  it("labels the choice made without a model", async () => {
    const s = await setup({
      // The first test covers the real size; a tenth of it encodes in a moment.
      run: (command) =>
        runClipCommand({
          ...command,
          args: command.args.map((arg) => arg.replaceAll("1080:1920", "108:192")),
        }),
    });
    const { id } = await s.create({ options: { ...options, count: 1, captions: false } });
    await clipHost(s.social.social).clips.idle();
    expect(await s.social.call("clips.get", { id })).toMatchObject({
      status: "done",
      selection: "speech",
      selectionReason: "no_model",
      clips: [expect.anything()],
    });
  }, 120_000);

  it("cancels a running job, ends its process and leaves nothing behind", async () => {
    let started!: () => void;
    const rendering = new Promise<void>((resolve) => (started = resolve));
    let ended = false;
    const s = await setup({
      run: async (command) => {
        if (!command.args.includes("libx264")) return await runClipCommand(command);
        // Slowed to real time, so the process is certainly alive when the cancel arrives.
        const args = command.args.flatMap((arg) => (arg === "-ss" ? ["-re", arg] : [arg]));
        const pending = runClipCommand({ ...command, args });
        started();
        try {
          await pending;
        } finally {
          ended = true;
        }
      },
    });
    const running = await s.create();
    const waiting = await s.create();
    await rendering;
    const before = await uploads(s.social.directory);
    expect(await s.social.call("clips.cancel", { id: waiting.id })).toMatchObject({
      status: "cancelled",
    });
    expect(await s.social.call("clips.cancel", { id: running.id })).toMatchObject({
      status: "cancelled",
    });
    await clipHost(s.social.social).clips.idle();
    expect(ended).toBe(true);
    expect(await s.work()).toEqual([]);
    expect(await uploads(s.social.directory)).toBe(before);
    expect(await s.social.call("clips.get", { id: running.id })).toMatchObject({
      status: "cancelled",
      clips: [],
    });
  }, 60_000);

  it("reports a broken speech engine and cleans up", async () => {
    const s = await setup({}, undefined, async () => {
      throw new Error("OpenAI is not signed in.");
    });
    const { id } = await s.create({ speech: { engine: "openai" } });
    await clipHost(s.social.social).clips.idle();
    expect(s.openSpeech).toHaveBeenCalledWith({ engine: "openai" }, undefined);
    expect(await s.social.call("clips.get", { id })).toMatchObject({
      status: "failed",
      engine: "openai",
      error: "OpenAI is not signed in.",
    });
    expect(await s.work()).toEqual([]);
  }, 60_000);
});

describe("clip jobs", () => {
  it("fails an interrupted job after a restart and removes its work files", async () => {
    const s = await setup();
    const folder = join(s.social.directory, "clip-work", "job-1");
    const job: ClipJob = {
      id: "job-1",
      name: "Talk",
      source: { kind: "video", uploadId: crypto.randomUUID() },
      options,
      status: "rendering",
      progress: 70,
      clips: [],
      engine: "local",
      createdAt: 1,
      updatedAt: 1,
    };
    await s.social.social.audience.putRecord("clip-job", job.id, job);
    await s.social.social.audience.putRecord("clip-job", "job-2", {
      ...job,
      id: "job-2",
      status: "done",
    });
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, "audio.pcm"), "x");
    await s.social.restart();
    attachClips(s.social.social, s.runtime());
    const jobs = await s.social.call<ClipJob[]>("clips.list");
    expect(jobs.find(({ id }) => id === "job-1")).toMatchObject({
      status: "failed",
      error: CLIP_INTERRUPTED,
    });
    // An ended job no longer holds its source file.
    expect(jobs.find(({ id }) => id === "job-1")?.source).toEqual({ kind: "video" });
    expect(jobs.find(({ id }) => id === "job-2")?.status).toBe("done");
    expect(existsSync(folder)).toBe(false);
  });

  it("refuses unknown videos, odd input and callers who are not the owner", async () => {
    const s = await setup();
    const source = { kind: "video", uploadId: crypto.randomUUID() };
    const create = (input: Record<string, unknown>) =>
      s.social.call("clips.create", { name: "Talk", source, options, ...input });
    await expect(create({})).rejects.toThrow("no longer available");
    await expect(
      create({ source: { kind: "video", url: "https://a.example/v.mp4" } }),
    ).rejects.toThrow("uploaded to this Host");
    await expect(create({ options: { ...options, count: 11 } })).rejects.toThrow("number of clips");
    await expect(create({ options: { ...options, aspectRatio: "constructor" } })).rejects.toThrow(
      "clip shape",
    );
    await expect(create({ speech: { engine: "other" } })).rejects.toThrow("speech engine");
    const { principal } = await s.social.session();
    await expect(
      s.social.call("clips.create", { name: "Talk", source, options }, principal),
    ).rejects.toThrow("Only the account owner");
  });

  it("shows a session only its own project's jobs", async () => {
    const s = await setup();
    const put = (id: string, projectId?: string) =>
      s.social.social.audience.putRecord("clip-job", id, {
        id,
        name: id,
        ...(projectId ? { projectId } : {}),
        source: { kind: "video", uploadId: crypto.randomUUID() },
        options,
        status: "done",
        progress: 100,
        clips: [],
        engine: "local",
        createdAt: 1,
        updatedAt: 1,
      });
    await put("own", s.social.a.id);
    await put("other", s.social.b.id);
    await put("shared");
    const { principal } = await s.social.session();
    const jobs = await s.social.call<ClipJob[]>("clips.list", {}, principal);
    expect(jobs.map(({ id }) => id).sort()).toEqual(["own", "shared"]);
    await expect(s.social.call("clips.get", { id: "other" }, principal)).rejects.toThrow(
      "not found",
    );
  });
});

describe("Studio results", () => {
  const studioJob = (value: Partial<StudioJob>) =>
    ({ id: "studio-1", status: "completed", projectId: null, ...value }) as StudioJob;

  it.skipIf(!available)("copies images and videos into the library, not other files", async () => {
    const s = await setup({
      studio: {
        job: async () =>
          studioJob({ outputPaths: ["out/image.png", "out/source.mp4", "out/notes.md"] }),
        root: async () => media,
      },
    });
    await mkdir(join(media, "out"), { recursive: true });
    for (const file of ["image.png", "source.mp4"])
      await copyFile(join(media, file), join(media, "out", file));
    const items = await s.social.call<LibraryItem[]>("library.addFromStudio", {
      jobId: "studio-1",
      projectId: s.social.a.id,
    });
    expect(items).toMatchObject([
      { name: "image.png", source: "studio", width: 64, height: 48, media: { kind: "image" } },
      { name: "source.mp4", source: "studio", width: 320, media: { kind: "video" } },
    ]);
    const copied = await readFile(join(s.social.directory, "media", items[0].media.uploadId!));
    expect(copied.equals(await readFile(join(media, "image.png")))).toBe(true);
    expect(await readdir(join(s.social.directory, "studio-import"))).toEqual([]);
  });

  it("refuses unfinished jobs, paths outside the project and files that only look like media", async () => {
    let job = studioJob({ status: "running", outputPaths: ["a.png"] });
    const s = await setup({
      findFfmpeg: async () => undefined,
      studio: { job: async () => job, root: async () => join(media, "project") },
    });
    await mkdir(join(media, "project"), { recursive: true });
    await writeFile(join(media, "secret.png"), "secret");
    await writeFile(join(media, "project", "fake.png"), "plain text");
    const add = () => s.social.call("library.addFromStudio", { jobId: "studio-1" });
    await expect(add()).rejects.toThrow("finished Studio job");
    job = studioJob({ outputPaths: ["../secret.png"] });
    await expect(add()).rejects.toThrow("outside the workspace");
    job = studioJob({ outputPaths: ["fake.png"] });
    await expect(add()).rejects.toThrow("not a readable image");
    job = studioJob({ outputPaths: ["gone.png"] });
    await expect(add()).rejects.toThrow("no longer in the project folder");
    expect((await s.social.call<LibraryListResult>("library.list")).items).toEqual([]);
    expect(await readdir(join(s.social.directory, "studio-import"))).toEqual([]);
  });
});
