import type {
  ClipCreateInput,
  ClipJob,
  ClipOptions,
  ClipSpeech,
} from "../../../src/features/social/model/publishingKit";
import { voiceRuntimeConfig } from "../../voice/voice-runtime";
import { exact, finite, str } from "../core/social-helpers";
import type { SocialActionContext, SocialActionModule } from "../core/social-actions";
import { kitProject, kitScope } from "../publishing/kit-scope";
import { CLIP_FORMATS } from "./clip-ffmpeg";
import { clipHost } from "./clip-runtime";
import { addStudioOutputs } from "./clip-studio";

const UPLOAD_ID = /^[a-f0-9-]{36}$/;

function record(value: unknown, field: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error(`Invalid ${field}.`);
  return value as Record<string, unknown>;
}

function parseSource(raw: unknown): ClipCreateInput["source"] {
  const source = record(raw, "clip source");
  exact(source, ["kind", "url", "uploadId", "alt", "title"]);
  if (
    source.kind !== "video" ||
    typeof source.uploadId !== "string" ||
    !UPLOAD_ID.test(source.uploadId)
  )
    throw new Error("Choose a video that was uploaded to this Host.");
  return { kind: "video", uploadId: source.uploadId };
}

function parseOptions(raw: unknown): ClipOptions {
  const options = record(raw, "clip options");
  exact(options, ["count", "maxSeconds", "aspectRatio", "captions", "language", "instructions"]);
  if (typeof options.captions !== "boolean")
    throw new Error("Invalid captions. Expected true or false.");
  if (typeof options.aspectRatio !== "string" || !Object.hasOwn(CLIP_FORMATS, options.aspectRatio))
    throw new Error("Invalid clip shape. Expected 9:16, 1:1 or 16:9.");
  if (
    options.language !== undefined &&
    (typeof options.language !== "string" || !/^[a-z]{2}$/.test(options.language))
  )
    throw new Error("Invalid language. Expected a two-letter code.");
  const instructions =
    options.instructions === undefined
      ? undefined
      : str(options.instructions, "clip instructions", 2_000);
  return {
    count: Math.floor(finite(options.count, "number of clips", 1, 10)),
    maxSeconds: Math.floor(finite(options.maxSeconds, "longest clip", 10, 180)),
    aspectRatio: options.aspectRatio as ClipOptions["aspectRatio"],
    captions: options.captions,
    ...(options.language ? { language: options.language as string } : {}),
    ...(instructions ? { instructions } : {}),
  };
}

function parseSpeech(raw: unknown): ClipSpeech | undefined {
  if (raw === undefined) return undefined;
  const speech = record(raw, "speech engine");
  switch (speech.engine) {
    case "local":
      exact(speech, ["engine", "config"]);
      return {
        engine: "local",
        ...(speech.config === undefined
          ? {}
          : { config: voiceRuntimeConfig(speech.config) as Record<string, unknown> }),
      };
    case "openai":
    case "xai":
    case "openrouter":
      exact(speech, ["engine", "model"]);
      return {
        engine: speech.engine,
        ...(speech.model === undefined ? {} : { model: str(speech.model, "speech model", 200) }),
      };
    default:
      throw new Error("Invalid speech engine.");
  }
}

/** A job of another project does not exist for this caller. */
async function readableJob(ctx: SocialActionContext, input: Record<string, unknown>) {
  exact(input, ["id"]);
  const { clips } = clipHost(ctx.service);
  await clips.ready;
  const job = await clips.get(str(input.id, "clip job", 100));
  if (!(await kitScope(ctx, undefined)).includes(job)) throw new Error("Clip job not found.");
  return job;
}

/** Short captioned clips cut from a longer video, and Studio results for the media library. */
export const clipActions: SocialActionModule = {
  "clips.create": {
    readOnly: false,
    ownerOnly: true,
    run: async (ctx, input): Promise<ClipJob> => {
      exact(input, ["name", "projectId", "source", "options", "speech"]);
      const name = str(input.name, "clip job name", 200);
      const source = parseSource(input.source);
      const options = parseOptions(input.options);
      const speech = parseSpeech(input.speech);
      const projectId = await kitProject(ctx, input.projectId);
      return await clipHost(ctx.service).clips.create(ctx.principal.actorId, {
        name,
        source,
        options,
        ...(speech ? { speech } : {}),
        ...(projectId ? { projectId } : {}),
      });
    },
  },
  "clips.list": {
    readOnly: true,
    ownerOnly: false,
    tool: true,
    run: async (ctx, input): Promise<ClipJob[]> => {
      exact(input, ["projectId"]);
      const scope = await kitScope(ctx, input.projectId);
      const { clips } = clipHost(ctx.service);
      await clips.ready;
      return (await clips.jobs()).filter(scope.includes);
    },
  },
  "clips.get": {
    readOnly: true,
    ownerOnly: false,
    tool: true,
    run: readableJob,
  },
  "clips.cancel": {
    readOnly: false,
    ownerOnly: true,
    run: async (ctx, input): Promise<ClipJob> =>
      await clipHost(ctx.service).clips.cancel((await readableJob(ctx, input)).id),
  },
  "library.addFromStudio": {
    readOnly: false,
    ownerOnly: true,
    run: async (ctx, input) => {
      exact(input, ["jobId", "projectId", "name"]);
      const projectId = await kitProject(ctx, input.projectId);
      return await addStudioOutputs(clipHost(ctx.service).runtime, ctx.store, ctx.now, {
        actorId: ctx.principal.actorId,
        jobId: str(input.jobId, "Studio job", 100),
        ...(projectId ? { projectId } : {}),
        ...(input.name === undefined ? {} : { name: str(input.name, "media name", 190) }),
      });
    },
  },
};
