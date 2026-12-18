import { STUDIO_JOB_STATUSES } from "../../src/shared/model/host-contracts/studio";
import {
  SOCIAL_FORMAT_PRESETS,
  type ConcatClipSpec,
  type SocialFormatPreset,
} from "../studio/compose/ffmpeg-compose";
import type {
  FlowImageAspectRatio,
  FlowImageFormat,
  FlowImageMode,
  FlowImageResolution,
} from "../studio/google-ultra/flow-image";
import type {
  FlowMusicEngine,
  FlowMusicFormat,
  FlowMusicMode,
  FlowMusicVocalMode,
} from "../studio/google-ultra/flow-music";
import type {
  FlowVideoAspectRatio,
  FlowVideoDialogueLine,
  FlowVideoEngine,
  FlowVideoIngredient,
  FlowVideoMode,
  FlowVideoResolution,
} from "../studio/google-ultra/flow-video";
import type {
  GeminiNotebookAudioFormat,
  GeminiNotebookMode,
  GeminiNotebookSource,
} from "../studio/google-ultra/gemini-notebook";
import type { GeminiWebMode, GeminiWebModel } from "../studio/google-ultra/gemini-web";
import type { MusicFxDjPrompt } from "../studio/google-ultra/musicfx-dj";
import type {
  StudioComposeInput,
  StudioGeminiInput,
  StudioMusicInput,
  StudioService,
} from "../studio/service";

const shortString = { type: "string", minLength: 1, maxLength: 300 };
const pathString = { type: "string", minLength: 1, maxLength: 4096 };
const object = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});

const SOCIAL_PRESET_ENUM = Object.keys(SOCIAL_FORMAT_PRESETS) as SocialFormatPreset[];

export const STUDIO_READ_ACTIONS = [
  "studio.capabilities",
  "studio.status",
  "studio.jobs.list",
  "studio.jobs.status",
] as const;

export const CONVERSATION_STUDIO_TOOLS = {
  "studio.capabilities": object({}),
  "studio.status": object({}),
  "studio.gemini.run": object({
    action: {
      enum: ["run", "usage"],
      description:
        "Use 'run' (default) to execute a prompt or 'usage' to read gemini.google.com/usage.",
    },
    mode: {
      enum: ["chat", "deep_think", "deep_research", "canvas"],
      description: "Gemini Web workflow mode (default chat).",
    },
    prompt: {
      type: "string",
      minLength: 1,
      maxLength: 60_000,
      description: "Prompt text for Gemini Web (required unless action is 'usage').",
    },
    model: {
      enum: ["auto", "carbon", "neon", "pro", "flash"],
      description: "Optional Gemini Web model choice (default auto).",
    },
    freshChat: {
      type: "boolean",
      description:
        "Start a fresh chat so history is not reprocessed. Defaults to true for deep_think and deep_research.",
    },
    includeWorkspace: {
      type: "boolean",
      description: "Enable Google Workspace extensions when supported in Gemini.",
    },
    attachments: {
      type: "array",
      maxItems: 20,
      items: pathString,
      description: "Workspace-relative file paths to attach to the Gemini prompt.",
    },
    outputPath: {
      ...pathString,
      description: "Optional workspace-relative Markdown path to save the response and citations.",
    },
  }),
  "studio.flow.video": object(
    {
      mode: {
        enum: [
          "text_to_video",
          "frames_to_video",
          "ingredients_to_video",
          "video_to_video",
          "extend",
        ],
        description: "Google Flow video generation mode (default text_to_video).",
      },
      engine: {
        enum: ["omni_flash_1_2", "veo_3_1_lite"],
        description: "Flow video model (default omni_flash_1_2).",
      },
      prompt: {
        type: "string",
        minLength: 1,
        maxLength: 8_000,
        description: "Cinematic scene description; quote dialogue for native lip-sync.",
      },
      aspectRatio: { enum: ["16:9", "9:16"], description: "Default 16:9." },
      durationSec: {
        type: "integer",
        minimum: 3,
        maximum: 15,
        description: "Clip length in seconds (3..15 Omni, 4/6/8 Veo Lite, 3..10 extend).",
      },
      resolution: {
        enum: ["360p", "720p", "1080p", "4k"],
        description: "Output resolution (360p drafts are 1 credit/s; 4k requires Ultra).",
      },
      ingredients: {
        type: "array",
        maxItems: 5,
        items: object({ label: shortString, path: pathString }, ["label", "path"]),
        description: "Up to 5 workspace image references ({ label, path }) for @mentions.",
      },
      firstFramePath: { ...pathString, description: "Workspace path to opening frame image." },
      lastFramePath: { ...pathString, description: "Workspace path to closing frame image." },
      sourceVideoPath: {
        ...pathString,
        description: "Workspace path to source video for video_to_video or extend.",
      },
      cameraMotion: {
        ...shortString,
        description: "Optional camera direction (pan, tilt, zoom, tracking, push_in, aerial).",
      },
      nativeAudio: {
        type: "boolean",
        description: "Enable synchronized ambient audio and dialogue (default true).",
      },
      dialogue: {
        type: "array",
        maxItems: 30,
        items: {
          oneOf: [
            shortString,
            object(
              {
                speaker: shortString,
                line: { type: "string", minLength: 1, maxLength: 2_000 },
              },
              ["line"],
            ),
          ],
        },
        description: "Optional quoted dialogue lines for native lip-sync.",
      },
      outputPath: {
        ...pathString,
        description: "Workspace-relative .mp4 or .mov destination path.",
      },
    },
    ["prompt", "outputPath"],
  ),
  "studio.flow.image": object(
    {
      mode: {
        enum: ["text_to_image", "whisk_remix", "ingredient_create", "upscale"],
        description: "Flow Image mode (default text_to_image).",
      },
      prompt: {
        type: "string",
        maxLength: 8_000,
        description: "Visual prompt (required for text_to_image and ingredient_create).",
      },
      aspectRatio: { enum: ["1:1", "16:9", "9:16", "4:5", "3:2"], description: "Default 1:1." },
      resolution: {
        enum: ["1k", "2k", "8k_upscale"],
        description: "Output resolution (default 1k; 8k_upscale runs web 8K upscaling).",
      },
      format: { enum: ["png", "jpg", "webp"], description: "Default png." },
      transparent: {
        type: "boolean",
        description: "Request transparent alpha-channel PNG output.",
      },
      subjectPath: { ...pathString, description: "Workspace image path for Whisk subject." },
      scenePath: { ...pathString, description: "Workspace image path for Whisk scene." },
      stylePath: { ...pathString, description: "Workspace image path for Whisk style." },
      sourceImagePath: {
        ...pathString,
        description: "Workspace image path to upscale in upscale mode.",
      },
      outputPath: {
        ...pathString,
        description: "Workspace-relative image destination path.",
      },
    },
    ["outputPath"],
  ),
  "studio.music.generate": object({
    surface: {
      enum: ["google.flow.music", "google.musicfx.dj"],
      description: "Music surface: google.flow.music (Lyria 4, default) or google.musicfx.dj.",
    },
    engine: {
      enum: ["lyria_4", "lyria_3_5", "lyria_3_clip"],
      description: "Flow Music engine (default lyria_4).",
    },
    mode: {
      enum: [
        "plan_only",
        "plan_and_generate",
        "generate_from_plan",
        "inpaint_section",
        "swap_stem",
        "genre_flip",
        "translate_lyrics",
        "audio_reference",
      ],
      description: "Flow Music co-production mode (default plan_and_generate).",
    },
    prompt: {
      type: "string",
      maxLength: 8_000,
      description: "Musical brief, instrumentation, structure, or edit directive.",
    },
    prompts: {
      type: "array",
      minItems: 1,
      maxItems: 12,
      items: object(
        {
          text: shortString,
          weight: { type: "number", minimum: 0.1, maximum: 2.0 },
        },
        ["text"],
      ),
      description: "Weighted prompts for google.musicfx.dj (weight 0.1..2.0).",
    },
    durationSec: {
      type: "integer",
      minimum: 30,
      maximum: 300,
      description: "Target Flow Music length in seconds (30..300).",
    },
    recordDurationSec: {
      type: "integer",
      minimum: 10,
      maximum: 180,
      description: "Recording duration in seconds for google.musicfx.dj (10..180).",
    },
    vocalMode: { enum: ["vocals", "instrumental"], description: "Vocals or instrumental bed." },
    genre: shortString,
    mood: shortString,
    bpm: { type: "number", minimum: 40, maximum: 220 },
    key: shortString,
    density: {
      type: "number",
      minimum: 0,
      maximum: 1,
      description: "MusicFX DJ density slider (0..1).",
    },
    brightness: {
      type: "number",
      minimum: 0,
      maximum: 1,
      description: "MusicFX DJ brightness slider (0..1).",
    },
    lyrics: { type: "string", maxLength: 20_000 },
    songPlan: { type: "string", maxLength: 20_000 },
    negativePrompt: { type: "string", maxLength: 2_000 },
    seed: { type: "integer", minimum: 0, maximum: 2_147_483_647 },
    referenceAudioPath: {
      ...pathString,
      description: "Optional workspace path to a 5-20s audio or hum reference.",
    },
    targetSection: shortString,
    targetStem: shortString,
    targetLanguage: shortString,
    previousInteractionId: {
      ...shortString,
      description: "Optional multi-turn Lyria API interaction ID.",
    },
    format: { enum: ["wav", "mp3"], description: "Default wav (48 kHz stereo)." },
    outputPath: {
      ...pathString,
      description: "Workspace-relative .wav or .mp3 destination path (optional for plan_only).",
    },
  }),
  "studio.notebook.audio": object(
    {
      mode: {
        enum: ["audio_overview", "study_brief"],
        description: "Generate Audio Overview (default) or Markdown study_brief.",
      },
      notebookTitle: shortString,
      notebookUrl: {
        type: "string",
        minLength: 1,
        maxLength: 2048,
        description: "Optional existing notebook.google.com or notebooklm.google.com URL.",
      },
      sources: {
        type: "array",
        maxItems: 50,
        items: object(
          {
            type: { enum: ["url", "text", "file"] },
            value: { type: "string", minLength: 1, maxLength: 50_000 },
            title: shortString,
          },
          ["type", "value"],
        ),
        description: "Sources to ground the notebook (URL, pasted text, or workspace file path).",
      },
      audioFormat: {
        enum: ["deep_dive", "brief", "critique", "debate"],
        description: "Audio Overview style (default deep_dive).",
      },
      immersive: {
        type: "boolean",
        description: "Enable Immersive Audio Overview with multi-voice hosts and sound design.",
      },
      language: shortString,
      customInstructions: { type: "string", maxLength: 4_000 },
      outputPath: {
        ...pathString,
        description: "Workspace-relative destination path (.wav, .mp3, or .md for study_brief).",
      },
    },
    ["outputPath"],
  ),
  "studio.voice.tts": object(
    {
      model: {
        enum: ["gemini-3.8-flash-tts", "gemini-2.5-flash-tts"],
        description: "Gemini v1beta TTS model (default gemini-3.8-flash-tts).",
      },
      script: {
        type: "string",
        minLength: 1,
        maxLength: 40_000,
        description: "Spoken script or speaker-labeled dialogue; supports inline [emotion] tags.",
      },
      language: {
        ...shortString,
        description: "Optional BCP-47 language code or name (e.g. tr-TR, en-US).",
      },
      speakers: {
        type: "array",
        minItems: 1,
        maxItems: 8,
        items: object({ name: shortString, voice: shortString }, ["name", "voice"]),
        description: "Single or multi-speaker voice assignments ({ name, voice }).",
      },
      format: { enum: ["wav", "mp3"], description: "Default wav." },
      outputPath: {
        ...pathString,
        description: "Workspace-relative .wav or .mp3 destination path.",
      },
    },
    ["script", "outputPath"],
  ),
  "studio.compose": object(
    {
      operation: {
        enum: [
          "probe",
          "concat_clips",
          "mix_audio",
          "burn_subtitles",
          "format_social",
          "extract_frame",
        ],
        description: "Local FFmpeg composition operation.",
      },
      inputPath: { ...pathString, description: "Input media path for probe or format_social." },
      videoPath: {
        ...pathString,
        description: "Video path for mix_audio, burn_subtitles, or extract_frame.",
      },
      clips: {
        type: "array",
        minItems: 1,
        maxItems: 64,
        items: object(
          {
            path: pathString,
            trimStartSec: { type: "number", minimum: 0 },
            trimEndSec: { type: "number", minimum: 0 },
          },
          ["path"],
        ),
        description: "Ordered clips to concatenate for concat_clips.",
      },
      musicPath: { ...pathString, description: "Optional background music track for mix_audio." },
      voiceoverPath: { ...pathString, description: "Optional voiceover track for mix_audio." },
      subtitlePath: { ...pathString, description: "SRT/ASS subtitle file for burn_subtitles." },
      outputPath: { ...pathString, description: "Destination path inside the workspace." },
      width: { type: "integer", minimum: 2, maximum: 7680 },
      height: { type: "integer", minimum: 2, maximum: 4320 },
      fps: { type: "number", minimum: 1, maximum: 120 },
      includeAudio: { type: "boolean" },
      musicVolume: { type: "number", minimum: 0, maximum: 2 },
      duckMusicDb: { type: "number", minimum: -36, maximum: 36 },
      keepOriginalAudio: { type: "boolean" },
      preset: {
        enum: SOCIAL_PRESET_ENUM,
        description: "Social format preset for format_social.",
      },
      posterPath: {
        ...pathString,
        description: "Optional poster frame image path to extract during format_social.",
      },
      posterAtSec: { type: "number", minimum: 0 },
      atSec: {
        type: "number",
        minimum: 0,
        description: "Timestamp in seconds for extract_frame.",
      },
    },
    ["operation"],
  ),
  "studio.jobs.list": object({
    status: {
      enum: [...STUDIO_JOB_STATUSES],
      description: "Optional job status filter.",
    },
    allSessions: {
      type: "boolean",
      description: "Set true to list Studio jobs across all sessions; defaults to this session.",
    },
    limit: { type: "integer", minimum: 1, maximum: 100, description: "Max jobs (default 50)." },
  }),
  "studio.jobs.status": object(
    {
      jobId: { ...shortString, description: "Studio job ID returned by a studio.* execution." },
    },
    ["jobId"],
  ),
  "studio.jobs.cancel": object(
    {
      jobId: { ...shortString, description: "Studio job ID to cancel." },
    },
    ["jobId"],
  ),
} as const;

export const isStudioConversationTool = (action: string): boolean =>
  Object.hasOwn(CONVERSATION_STUDIO_TOOLS, action);

const STUDIO_TOOL_DESCRIPTIONS: Record<keyof typeof CONVERSATION_STUDIO_TOOLS, string> = {
  "studio.capabilities":
    "Inspect all Google AI Ultra & Media Studio surfaces (Gemini Web, Flow Video/Image/Music, MusicFX DJ, Gemini Notebook, Gemini TTS/Media APIs, local FFmpeg), their models, settings, credit rules, operational rules, and live availability. Call this first before planning media or research runs.",
  "studio.status":
    "Read live Bycoda Studio readiness: active Google browser profile, browser downloads switch, GEMINI_API_KEY configuration, local FFmpeg availability, today's credit budget usage, per-surface status, and active jobs.",
  "studio.gemini.run":
    "Run Gemini Web (Deep Think, Deep Research, Canvas, or Chat) or inspect rolling 5-hour compute quota (action: 'usage') in background Chromium. Deep Think and Deep Research default to freshChat: true. Returns text, citations, optional saved Markdown path, or needs_human when sign-in/verification is required.",
  "studio.flow.video":
    "Generate or extend video via Google Flow (Omni Flash 1.2 or Veo 3.1 Lite; supports Text-to-Video, Frames-to-Video, Ingredients-to-Video, Video-to-Video, Extend, native audio/dialogue, and 1080p/4K Ultra upscale) or Gemini Media API when preferApiForMedia is enabled. Enforces tier rules, credit budgets, workspace output containment, and optional ffprobe verification.",
  "studio.flow.image":
    "Generate, remix (Whisk Subject+Scene+Style), create Ingredients, or 8K-upscale images in Google Flow (Nano Banana 3) using the background Chromium profile and save inside the workspace.",
  "studio.music.generate":
    "Generate or edit 48 kHz studio music via Google Flow Music (Lyria 4 Plan-First co-production, section inpainting, stem swaps, genre flips, lyric translation, audio reference) or MusicFX DJ (Lyria RealTime multi-prompt mixer), or Lyria v1beta API when preferApiForMedia is enabled.",
  "studio.notebook.audio":
    "Create source-grounded Gemini Notebook Audio Overviews (Deep Dive, Brief, Critique, Debate; standard or Immersive) or study briefs from URLs, text, or workspace files.",
  "studio.voice.tts":
    "Generate fast browserless single- or multi-speaker voiceovers via Gemini TTS v1beta (gemini-3.8-flash-tts / gemini-2.5-flash-tts) with inline [emotion] tags, saved as WAV/MP3 inside the workspace.",
  "studio.compose":
    "Run zero-credit local FFmpeg/FFprobe media operations inside the workspace: probe, concat_clips, mix_audio (with automatic music ducking under voiceover), burn_subtitles, format_social (Reels/Shorts/TikTok/YouTube presets), or extract_frame.",
  "studio.jobs.list":
    "List tracked Bycoda Studio jobs for this conversation (or all sessions with allSessions: true) with optional status and limit filters. Read-only.",
  "studio.jobs.status":
    "Inspect one tracked Bycoda Studio job by jobId, including status, credit usage, output paths, errors, and needs_human details. Read-only.",
  "studio.jobs.cancel":
    "Cancel an active or queued Bycoda Studio job by jobId and abort its underlying browser/API/FFmpeg work.",
};

export function describeStudioConversationTool(action: string): string | undefined {
  return Object.hasOwn(STUDIO_TOOL_DESCRIPTIONS, action)
    ? STUDIO_TOOL_DESCRIPTIONS[action as keyof typeof STUDIO_TOOL_DESCRIPTIONS]
    : undefined;
}

export type StudioConversationToolOptions = {
  studio: StudioService;
  sessionId: string;
  projectId: string;
  authorized: () => Promise<boolean>;
  signal?: AbortSignal;
};

function requireString(value: unknown, field: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`${field} is required.`);
  }
  return value.trim();
}

function buildComposeInput(input: Record<string, unknown>): StudioComposeInput {
  const operation = String(input.operation ?? "");
  switch (operation) {
    case "probe":
      return {
        operation: "probe",
        inputPath: requireString(input.inputPath ?? input.videoPath, "inputPath"),
      };
    case "concat_clips":
      if (!Array.isArray(input.clips) || input.clips.length === 0) {
        throw new Error("concat_clips requires a non-empty clips array.");
      }
      return {
        operation: "concat_clips",
        clips: input.clips as ConcatClipSpec[],
        outputPath: requireString(input.outputPath, "outputPath"),
        ...(typeof input.width === "number" ? { width: input.width } : {}),
        ...(typeof input.height === "number" ? { height: input.height } : {}),
        ...(typeof input.fps === "number" ? { fps: input.fps } : {}),
        ...(typeof input.includeAudio === "boolean" ? { includeAudio: input.includeAudio } : {}),
      };
    case "mix_audio":
      return {
        operation: "mix_audio",
        videoPath: requireString(input.videoPath ?? input.inputPath, "videoPath"),
        outputPath: requireString(input.outputPath, "outputPath"),
        ...(typeof input.musicPath === "string" ? { musicPath: input.musicPath } : {}),
        ...(typeof input.voiceoverPath === "string" ? { voiceoverPath: input.voiceoverPath } : {}),
        ...(typeof input.musicVolume === "number" ? { musicVolume: input.musicVolume } : {}),
        ...(typeof input.duckMusicDb === "number" ? { duckMusicDb: input.duckMusicDb } : {}),
        ...(typeof input.keepOriginalAudio === "boolean"
          ? { keepOriginalAudio: input.keepOriginalAudio }
          : {}),
      };
    case "burn_subtitles":
      return {
        operation: "burn_subtitles",
        videoPath: requireString(input.videoPath ?? input.inputPath, "videoPath"),
        subtitlePath: requireString(input.subtitlePath, "subtitlePath"),
        outputPath: requireString(input.outputPath, "outputPath"),
      };
    case "format_social":
      return {
        operation: "format_social",
        inputPath: requireString(input.inputPath ?? input.videoPath, "inputPath"),
        outputPath: requireString(input.outputPath, "outputPath"),
        preset: requireString(input.preset, "preset") as SocialFormatPreset,
        ...(typeof input.posterPath === "string" ? { posterPath: input.posterPath } : {}),
        ...(typeof input.posterAtSec === "number" ? { posterAtSec: input.posterAtSec } : {}),
      };
    case "extract_frame":
      if (typeof input.atSec !== "number" || !Number.isFinite(input.atSec) || input.atSec < 0) {
        throw new Error("extract_frame requires a non-negative atSec timestamp.");
      }
      return {
        operation: "extract_frame",
        videoPath: requireString(input.videoPath ?? input.inputPath, "videoPath"),
        atSec: input.atSec,
        outputPath: requireString(input.outputPath, "outputPath"),
      };
    default:
      throw new Error(`Unsupported studio.compose operation: ${operation}`);
  }
}

export async function callStudioConversationTool(
  root: string,
  action: string,
  input: Record<string, unknown>,
  options: StudioConversationToolOptions,
): Promise<unknown> {
  if (!(await options.authorized())) {
    throw new Error("Studio authority was revoked.");
  }
  const ctx = {
    sessionId: options.sessionId,
    projectId: options.projectId,
    signal: options.signal,
  };

  switch (action) {
    case "studio.capabilities":
      return options.studio.getCapabilities();
    case "studio.status":
      return options.studio.getStatus();
    case "studio.gemini.run": {
      if (input.action === "usage") {
        return options.studio.runGemini(root, { action: "usage" }, ctx);
      }
      const geminiInput: StudioGeminiInput = {
        action: "run",
        prompt: requireString(input.prompt, "prompt"),
        ...(typeof input.mode === "string" ? { mode: input.mode as GeminiWebMode } : {}),
        ...(typeof input.model === "string" ? { model: input.model as GeminiWebModel } : {}),
        ...(typeof input.freshChat === "boolean" ? { freshChat: input.freshChat } : {}),
        ...(typeof input.includeWorkspace === "boolean"
          ? { includeWorkspace: input.includeWorkspace }
          : {}),
        ...(Array.isArray(input.attachments) ? { attachments: input.attachments as string[] } : {}),
        ...(typeof input.outputPath === "string" ? { outputPath: input.outputPath } : {}),
      };
      return options.studio.runGemini(root, geminiInput, ctx);
    }
    case "studio.flow.video":
      return options.studio.runFlowVideo(
        root,
        {
          prompt: requireString(input.prompt, "prompt"),
          outputPath: requireString(input.outputPath, "outputPath"),
          ...(typeof input.mode === "string" ? { mode: input.mode as FlowVideoMode } : {}),
          ...(typeof input.engine === "string" ? { engine: input.engine as FlowVideoEngine } : {}),
          ...(typeof input.aspectRatio === "string"
            ? { aspectRatio: input.aspectRatio as FlowVideoAspectRatio }
            : {}),
          ...(typeof input.durationSec === "number" ? { durationSec: input.durationSec } : {}),
          ...(typeof input.resolution === "string"
            ? { resolution: input.resolution as FlowVideoResolution }
            : {}),
          ...(Array.isArray(input.ingredients)
            ? { ingredients: input.ingredients as FlowVideoIngredient[] }
            : {}),
          ...(typeof input.firstFramePath === "string"
            ? { firstFramePath: input.firstFramePath }
            : {}),
          ...(typeof input.lastFramePath === "string"
            ? { lastFramePath: input.lastFramePath }
            : {}),
          ...(typeof input.sourceVideoPath === "string"
            ? { sourceVideoPath: input.sourceVideoPath }
            : {}),
          ...(typeof input.cameraMotion === "string" ? { cameraMotion: input.cameraMotion } : {}),
          ...(typeof input.nativeAudio === "boolean" ? { nativeAudio: input.nativeAudio } : {}),
          ...(Array.isArray(input.dialogue)
            ? { dialogue: input.dialogue as FlowVideoDialogueLine[] }
            : {}),
        },
        ctx,
      );
    case "studio.flow.image":
      return options.studio.runFlowImage(
        root,
        {
          prompt: typeof input.prompt === "string" ? input.prompt : "",
          outputPath: requireString(input.outputPath, "outputPath"),
          ...(typeof input.mode === "string" ? { mode: input.mode as FlowImageMode } : {}),
          ...(typeof input.aspectRatio === "string"
            ? { aspectRatio: input.aspectRatio as FlowImageAspectRatio }
            : {}),
          ...(typeof input.resolution === "string"
            ? { resolution: input.resolution as FlowImageResolution }
            : {}),
          ...(typeof input.format === "string" ? { format: input.format as FlowImageFormat } : {}),
          ...(typeof input.transparent === "boolean" ? { transparent: input.transparent } : {}),
          ...(typeof input.subjectPath === "string" ? { subjectPath: input.subjectPath } : {}),
          ...(typeof input.scenePath === "string" ? { scenePath: input.scenePath } : {}),
          ...(typeof input.stylePath === "string" ? { stylePath: input.stylePath } : {}),
          ...(typeof input.sourceImagePath === "string"
            ? { sourceImagePath: input.sourceImagePath }
            : {}),
        },
        ctx,
      );
    case "studio.music.generate": {
      if (input.surface === "google.musicfx.dj") {
        const djInput: StudioMusicInput = {
          surface: "google.musicfx.dj",
          outputPath: requireString(input.outputPath, "outputPath"),
          ...(typeof input.prompt === "string" ? { prompt: input.prompt } : {}),
          ...(Array.isArray(input.prompts) ? { prompts: input.prompts as MusicFxDjPrompt[] } : {}),
          ...(typeof input.bpm === "number" ? { bpm: input.bpm } : {}),
          ...(typeof input.key === "string" ? { key: input.key } : {}),
          ...(typeof input.density === "number" ? { density: input.density } : {}),
          ...(typeof input.brightness === "number" ? { brightness: input.brightness } : {}),
          ...(typeof input.recordDurationSec === "number"
            ? { recordDurationSec: input.recordDurationSec }
            : {}),
        };
        return options.studio.runMusic(root, djInput, ctx);
      }
      const flowMusicInput: StudioMusicInput = {
        surface: "google.flow.music",
        prompt: typeof input.prompt === "string" ? input.prompt : "",
        ...(typeof input.engine === "string" ? { engine: input.engine as FlowMusicEngine } : {}),
        ...(typeof input.mode === "string" ? { mode: input.mode as FlowMusicMode } : {}),
        ...(typeof input.durationSec === "number" ? { durationSec: input.durationSec } : {}),
        ...(typeof input.vocalMode === "string"
          ? { vocalMode: input.vocalMode as FlowMusicVocalMode }
          : {}),
        ...(typeof input.genre === "string" ? { genre: input.genre } : {}),
        ...(typeof input.mood === "string" ? { mood: input.mood } : {}),
        ...(typeof input.bpm === "number" ? { bpm: input.bpm } : {}),
        ...(typeof input.key === "string" ? { key: input.key } : {}),
        ...(typeof input.lyrics === "string" ? { lyrics: input.lyrics } : {}),
        ...(typeof input.songPlan === "string" ? { songPlan: input.songPlan } : {}),
        ...(typeof input.negativePrompt === "string"
          ? { negativePrompt: input.negativePrompt }
          : {}),
        ...(typeof input.seed === "number" ? { seed: input.seed } : {}),
        ...(typeof input.referenceAudioPath === "string"
          ? { referenceAudioPath: input.referenceAudioPath }
          : {}),
        ...(typeof input.targetSection === "string" ? { targetSection: input.targetSection } : {}),
        ...(typeof input.targetStem === "string" ? { targetStem: input.targetStem } : {}),
        ...(typeof input.targetLanguage === "string"
          ? { targetLanguage: input.targetLanguage }
          : {}),
        ...(typeof input.previousInteractionId === "string"
          ? { previousInteractionId: input.previousInteractionId }
          : {}),
        ...(typeof input.format === "string" ? { format: input.format as FlowMusicFormat } : {}),
        ...(typeof input.outputPath === "string" ? { outputPath: input.outputPath } : {}),
      };
      return options.studio.runMusic(root, flowMusicInput, ctx);
    }
    case "studio.notebook.audio":
      return options.studio.runNotebook(
        root,
        {
          sources: Array.isArray(input.sources) ? (input.sources as GeminiNotebookSource[]) : [],
          outputPath: requireString(input.outputPath, "outputPath"),
          ...(typeof input.mode === "string" ? { mode: input.mode as GeminiNotebookMode } : {}),
          ...(typeof input.notebookTitle === "string"
            ? { notebookTitle: input.notebookTitle }
            : {}),
          ...(typeof input.notebookUrl === "string" ? { notebookUrl: input.notebookUrl } : {}),
          ...(typeof input.audioFormat === "string"
            ? { audioFormat: input.audioFormat as GeminiNotebookAudioFormat }
            : {}),
          ...(typeof input.immersive === "boolean" ? { immersive: input.immersive } : {}),
          ...(typeof input.language === "string" ? { language: input.language } : {}),
          ...(typeof input.customInstructions === "string"
            ? { customInstructions: input.customInstructions }
            : {}),
        },
        ctx,
      );
    case "studio.voice.tts":
      return options.studio.runTts(
        root,
        {
          script: requireString(input.script, "script"),
          outputPath: requireString(input.outputPath, "outputPath"),
          ...(input.model === "gemini-3.8-flash-tts" || input.model === "gemini-2.5-flash-tts"
            ? { model: input.model }
            : {}),
          ...(typeof input.language === "string" ? { language: input.language } : {}),
          ...(Array.isArray(input.speakers)
            ? { speakers: input.speakers as { name: string; voice: string }[] }
            : {}),
          ...(input.format === "wav" || input.format === "mp3" ? { format: input.format } : {}),
        },
        ctx,
      );
    case "studio.compose":
      return options.studio.runCompose(root, buildComposeInput(input), ctx);
    case "studio.jobs.list": {
      const jobs = await options.studio.listJobs({
        ...(input.allSessions === true ? {} : { sessionId: options.sessionId }),
        ...(typeof input.status === "string"
          ? { status: input.status as (typeof STUDIO_JOB_STATUSES)[number] }
          : {}),
        limit: typeof input.limit === "number" ? input.limit : 50,
      });
      return { jobs };
    }
    case "studio.jobs.status": {
      const jobId = requireString(input.jobId, "jobId");
      const job = await options.studio.getJob(jobId);
      if (!job) {
        throw new Error(`Studio job not found: ${jobId}`);
      }
      return { job };
    }
    case "studio.jobs.cancel": {
      const jobId = requireString(input.jobId, "jobId");
      const job = await options.studio.cancelJob(jobId);
      return { cancelled: Boolean(job), job: job ?? null };
    }
    default:
      throw new Error(`Unknown Studio conversation tool: ${action}`);
  }
}
