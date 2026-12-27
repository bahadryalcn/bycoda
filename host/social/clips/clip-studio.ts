import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import {
  CLIP_SOURCE_LIMITS,
  SOCIAL_IMAGE_MAX_BYTES,
  type LibraryItem,
} from "../../../src/features/social/model/publishingKit";
import type { StudioJob } from "../../../src/shared/model/host-contracts/studio";
import { FfmpegComposer, resolveSafeWorkspacePath } from "../../studio/compose/ffmpeg-compose";
import type { SocialAudienceStore } from "../store/social-audience-store";
import { addLibraryItem } from "../publishing/media-library";
import { compactImageArgs } from "./clip-ffmpeg";
import { copyBounded, mediaType, registerOwnedFile } from "./clip-media";
import { runClipCommand } from "./clip-process";
import type { ClipRuntime } from "./clip-runtime";

const MAX_OUTPUTS = 20;
const COPY_DEADLINE_MS = 10 * 60_000;
/** Studio originals are converted at most from this size. */
const MAX_IMAGE_BYTES = 64 * 1024 * 1024;

const isMedia = (path: string) => /\.(?:png|jpe?g|webp|mp4|mov|webm)$/i.test(path);

/**
 * Copies a finished Studio job's images and videos into the owner's Social uploads and lists them
 * in the media library. The project files stay where they are.
 */
export async function addStudioOutputs(
  runtime: ClipRuntime,
  audience: SocialAudienceStore,
  now: () => number,
  input: { actorId: string; jobId: string; projectId?: string; name?: string },
): Promise<LibraryItem[]> {
  if (!runtime.studio) throw new Error("Studio is unavailable on this Host.");
  const job = await runtime.studio.job(input.jobId);
  if (!job) throw new Error("Studio job not found.");
  if (job.status !== "completed") throw new Error("Only a finished Studio job can be added.");
  const outputs = job.outputPaths.filter(isMedia).slice(0, MAX_OUTPUTS);
  if (!outputs.length) throw new Error("This Studio job has no image or video.");
  const root = await runtime.studio.root(job);
  const folder = join(runtime.directory, "studio-import", randomUUID());
  const signal = AbortSignal.timeout(COPY_DEADLINE_MS);
  try {
    await mkdir(folder, { recursive: true, mode: 0o700 });
    // Every file is checked and copied before the first item is stored: a job is added whole.
    const prepared: Prepared[] = [];
    for (const [index, output] of outputs.entries())
      prepared.push(await prepare(runtime, root, output, folder, index, signal));
    const items: LibraryItem[] = [];
    for (const [index, file] of prepared.entries()) {
      const uploadId = await registerOwnedFile(runtime, input.actorId, file.path);
      const name = input.name ?? basename(outputs[index]);
      items.push(
        await addLibraryItem(audience, now(), {
          name: input.name && prepared.length > 1 ? `${name} ${index + 1}` : name,
          projectId: input.projectId ?? projectOf(job),
          media: { kind: file.kind, uploadId },
          source: "studio",
          width: file.width,
          height: file.height,
          durationSeconds: file.durationSeconds,
        }),
      );
    }
    return items;
  } finally {
    await rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

const PDF_HEAD = /^%PDF-(?:1\.[0-7]|2\.0)(?:\r|\n)/;

/** Copies one image, video or PDF of this computer into the media library. The file stays. */
export async function addHostFile(
  runtime: ClipRuntime,
  audience: SocialAudienceStore,
  now: () => number,
  input: {
    actorId: string;
    file: string;
    name: string;
    projectId?: string;
    tags: string[];
    alt?: string;
  },
): Promise<LibraryItem> {
  const document = /\.pdf$/i.test(input.file);
  if (!document && !isMedia(input.file))
    throw new Error("Choose a PNG, JPEG, WebP, MP4, MOV, WebM or PDF file.");
  const folder = join(runtime.directory, "studio-import", randomUUID());
  const signal = AbortSignal.timeout(COPY_DEADLINE_MS);
  try {
    await mkdir(folder, { recursive: true, mode: 0o700 });
    let prepared: Omit<Prepared, "kind"> & { kind: LibraryItem["media"]["kind"] };
    if (document) {
      const path = join(folder, "0");
      if ((await stat(input.file)).size > SOCIAL_IMAGE_MAX_BYTES)
        throw new Error("Upload a complete PDF document up to 5 MiB.");
      await copyBounded(input.file, path, SOCIAL_IMAGE_MAX_BYTES, signal);
      const bytes = await readFile(path);
      if (
        !PDF_HEAD.test(bytes.toString("latin1", 0, 10)) ||
        !/%%EOF\s*$/.test(bytes.subarray(-1024).toString("latin1"))
      )
        throw new Error("Upload a complete PDF document up to 5 MiB.");
      prepared = { path, kind: "document" };
    } else
      prepared = await prepare(
        runtime,
        dirname(input.file),
        basename(input.file),
        folder,
        0,
        signal,
      );
    const uploadId = await registerOwnedFile(runtime, input.actorId, prepared.path);
    return await addLibraryItem(audience, now(), {
      name: input.name,
      projectId: input.projectId,
      media: { kind: prepared.kind, uploadId, ...(input.alt ? { alt: input.alt } : {}) },
      width: prepared.width,
      height: prepared.height,
      durationSeconds: prepared.durationSeconds,
      tags: input.tags,
    });
  } finally {
    await rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

const projectOf = (job: StudioJob) => job.projectId ?? undefined;

type Prepared = {
  path: string;
  kind: "image" | "video";
  width?: number;
  height?: number;
  durationSeconds?: number;
};

async function prepare(
  runtime: ClipRuntime,
  root: string,
  output: string,
  folder: string,
  index: number,
  signal: AbortSignal,
): Promise<Prepared> {
  const name = basename(output);
  const source = await resolveSafeWorkspacePath(root, output);
  const file = await stat(source).catch(() => undefined);
  if (!file?.isFile()) throw new Error(`${name} is no longer in the project folder.`);
  const video = /\.(?:mp4|mov|webm)$/i.test(output);
  if (file.size > (video ? CLIP_SOURCE_LIMITS.bytes : MAX_IMAGE_BYTES))
    throw new Error(video ? `${name} is larger than 4 GiB.` : `${name} is larger than 64 MiB.`);
  let path = join(folder, String(index));
  await copyBounded(source, path, file.size, signal);
  const type = await mediaType(path);
  if (!type || (type === "video") !== video)
    throw new Error(`${name} is not a readable image or video.`);
  const ffmpeg = await runtime.findFfmpeg();
  if (!video && (type === "webp" || file.size > SOCIAL_IMAGE_MAX_BYTES)) {
    if (!ffmpeg)
      throw new Error(
        `${name} must be converted to JPEG up to 5 MiB. Install FFmpeg on this computer, then try again.`,
      );
    const converted = `${index}.jpg`;
    await (runtime.run ?? runClipCommand)({
      file: ffmpeg,
      args: compactImageArgs(path, join(folder, converted)),
      label: "Converting the image",
      cwd: folder,
      timeoutMs: 60_000,
      signal,
    });
    path = join(folder, converted);
    if ((await stat(path)).size > SOCIAL_IMAGE_MAX_BYTES)
      throw new Error(`${name} is larger than 5 MiB after conversion.`);
  }
  // Sizes are a convenience in the library, so a missing ffprobe never blocks the copy.
  const probe = ffmpeg
    ? await new FfmpegComposer({
        workspaceRoot: folder,
        findFfmpeg: async () => ffmpeg,
        findFfprobe: () => runtime.findFfprobe(ffmpeg),
      })
        .probeMedia(path, undefined, { signal })
        .catch(() => undefined)
    : undefined;
  return {
    path,
    kind: video ? "video" : "image",
    ...(probe?.width && probe.height ? { width: probe.width, height: probe.height } : {}),
    ...(video && probe?.durationSec
      ? { durationSeconds: Number(probe.durationSec.toFixed(2)) }
      : {}),
  };
}
