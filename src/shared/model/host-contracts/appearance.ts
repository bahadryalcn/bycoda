import { z } from "zod";
import { WIRE_UUID_V4_PATTERN } from "./schemas";
import { SessionProviderSchema } from "./session-commands";

const AppearanceJobIdSchema = z.string().regex(WIRE_UUID_V4_PATTERN);

/** A text-only model chosen in Settings; the Host runs one isolated prompt with it. */
export const AppearanceThemeSuggestionsParamsSchema = z.strictObject({
  prompt: z.string().min(1).max(500),
  harness: SessionProviderSchema,
  model: z.string().min(1).max(200),
  modelSettings: z.record(z.string(), z.string()).optional(),
  /** bycoda provider account profile; absent means the provider's own default login. */
  providerAccountId: z.string().min(1).max(80).optional(),
});

const HexColorSchema = z.string().min(7).max(7);

export const AppearanceBackgroundSuggestionSchema = z.strictObject({
  name: z.string().max(40),
  stops: z.array(HexColorSchema).min(2).max(3),
  angle: z.number().min(0).max(360),
  type: z.enum(["linear", "radial", "mesh", "solid"]),
});

/** Theme context passed to background image generation so art matches the look's tone and palette. */
export const AppearanceImageContextSchema = z.strictObject({
  scheme: z.enum(["dark", "light"]),
  canvas: HexColorSchema,
  accent: HexColorSchema,
  palette: z.array(HexColorSchema).max(3).optional(),
});

/** Measured backdrop characteristics from the real rendered asset, shared with review/refine. */
export const AppearanceBackdropStatsSchema = z.strictObject({
  kind: z.enum(["image", "live", "scene"]),
  meanLuminance: z.number().min(0).max(1),
  p10Luminance: z.number().min(0).max(1),
  p90Luminance: z.number().min(0).max(1),
  readingLuminance: z.number().min(0).max(1),
  busyness: z.number().min(0).max(1),
  readingBusyness: z.number().min(0).max(1),
  dominantHue: z.number().min(0).max(360).optional(),
  dominantChroma: z.number().min(0).max(1),
  toneMismatch: z.boolean().optional(),
  adjustments: z.array(z.string().max(120)).max(8).optional(),
});

/**
 * One group of optional settings (typography, interface, chat, background, image, motion). The keys and
 * limits (including at most 24 keys per group) live in the settings model, which
 * `parseThemeSuggestions` applies on the Host and in the desktop; the wire schema only bounds the
 * shape because wire schemas cannot carry custom refinements.
 */
const AppearanceThemeFieldGroupSchema = z.record(
  z.string().max(40),
  z.union([z.string().max(100), z.number(), z.boolean()]),
);

/** Tint and accent always; every other Appearance field is optional and left alone when absent. */
export const AppearanceThemeSuggestionSchema = z.strictObject({
  name: z.string().min(1).max(40),
  hue: z.number().min(0).max(360),
  saturation: z.number().min(0).max(100),
  accent: HexColorSchema,
  scheme: z.enum(["system", "light", "dark"]).optional(),
  darkLightness: z.number().min(0).max(30).optional(),
  canvas: z.enum(["pure", "tinted"]).optional(),
  gradient: AppearanceBackgroundSuggestionSchema.optional(),
  interfaceFont: z.string().min(1).max(60).optional(),
  codeFont: z.string().min(1).max(60).optional(),
  codeTheme: z.enum(["github", "dracula"]).optional(),
  density: z.enum(["compact", "comfortable", "touch"]).optional(),
  typography: AppearanceThemeFieldGroupSchema.optional(),
  interface: AppearanceThemeFieldGroupSchema.optional(),
  chat: AppearanceThemeFieldGroupSchema.optional(),
  background: AppearanceThemeFieldGroupSchema.optional(),
  image: AppearanceThemeFieldGroupSchema.optional(),
  motion: AppearanceThemeFieldGroupSchema.optional(),
  imagePrompt: z.string().min(1).max(400).optional(),
});

export const AppearanceThemeSuggestionsResultSchema = z.strictObject({
  suggestions: z.array(AppearanceThemeSuggestionSchema).max(3),
});

export const AppearanceThemeReviewSchema = z.strictObject({
  candidate: AppearanceThemeSuggestionSchema,
  feedback: z.string().max(500).optional(),
  /** JPEG of the generated sample only. No desktop or project content. */
  preview: z.string().min(4).max(180_000).optional(),
  /** True for the automatic post-backdrop polish pass; replaces the look in place. */
  auto: z.boolean().optional(),
  /** Measured pixel/scene statistics for the active backdrop behind the sample. */
  backdrop: AppearanceBackdropStatsSchema.optional(),
});

/** A text-only model writes one gradient for the workspace background; the Host validates it too. */
export const AppearanceBackgroundSuggestionsParamsSchema = AppearanceThemeSuggestionsParamsSchema;

export const AppearanceBackgroundSuggestionsResultSchema = z.strictObject({
  gradient: AppearanceBackgroundSuggestionSchema,
});

/**
 * What one design generation needs; the job around it owns the id, status and cancellation. An
 * image is drawn by the provider's native image generation (Codex ImageGen, or Gemini when the
 * Host has an image model configured). The Host returns a validated file it wrote, and the desktop
 * copies it into its own background store.
 */
export const AppearanceCreateDesignParamsSchema = AppearanceThemeSuggestionsParamsSchema.extend({
  kind: z.enum(["image", "scene", "motion"]),
  prompt: z.string().min(1).max(2000),
  previousSource: z.string().max(120_000).optional(),
  /** JPEG (base64) of the picture an image generation changes, instead of drawing a new one. */
  previousImage: z.string().min(4).max(180_000).optional(),
  /** Results the owner has already seen for this description; the next one has to differ. */
  avoid: z.array(z.string().min(1).max(160)).max(12).optional(),
  imageProvider: z.enum(["codex", "gemini"]).optional(),
  imageContext: AppearanceImageContextSchema.optional(),
});
export const AppearanceCreateDesignResultSchema = z.strictObject({
  kind: z.enum(["image", "scene", "motion"]),
  name: z.string().min(1).max(160),
  path: z.string().min(1).max(4096).optional(),
  html: z.string().max(2_097_152).optional(),
  motion: AppearanceThemeSuggestionSchema.optional(),
});

/**
 * One AI generation the Host owns. The client picks `jobId`, so a repeated start (a lost reply, a
 * reconnect) finds the running job instead of paying for a second one.
 */
export const AppearanceJobStartParamsSchema = AppearanceCreateDesignParamsSchema.extend({
  jobId: AppearanceJobIdSchema,
  kind: z.enum(["themes", "image", "scene", "motion"]),
  /** Short label for status rows and the toast. */
  name: z.string().min(1).max(160),
  /** Current appearance values only, serialized locally without artwork paths or project details. */
  currentLook: z.string().max(6000).optional(),
  /** Font families installed on the desktop, so a generated theme names fonts it can render. */
  installedFonts: z
    .strictObject({
      all: z.array(z.string().max(100)).max(5000),
      monospace: z.array(z.string().max(100)).max(5000),
    })
    .optional(),
  review: AppearanceThemeReviewSchema.optional(),
});

export const AppearanceJobSchema = z.strictObject({
  jobId: AppearanceJobIdSchema,
  kind: z.enum(["themes", "image", "scene", "motion"]),
  name: z.string().min(1).max(160),
  /** Empty only when the Host's record of the job is damaged. */
  prompt: z.string().max(2000),
  imageProvider: z.enum(["codex", "gemini"]).optional(),
  status: z.enum(["running", "done", "failed", "cancelled"]),
  /** This theme job reviewed an existing candidate. */
  revision: z.boolean().optional(),
  /** Automatic self-verification polish pass triggered after a backdrop arrives. */
  autoRefine: z.boolean().optional(),
  /** With `failed`: the Host stopped while it ran. Only the owner may start a new attempt. */
  interrupted: z.boolean().optional(),
  /** With `failed`: its saved files cannot be used. Only the owner may start a new attempt. */
  damaged: z.boolean().optional(),
  startedAt: z.number(),
  /** Why it failed. With `done`: why the result is not saved on the Host. */
  error: z.string().max(1000).optional(),
});

export const AppearanceJobParamsSchema = z.strictObject({ jobId: AppearanceJobIdSchema });
export const AppearanceJobListParamsSchema = z.strictObject({});
export const AppearanceJobListResultSchema = z.strictObject({
  jobs: z.array(AppearanceJobSchema).max(64),
});
/** Read apart from the list, because a scene can be 2 MiB. Exactly one field is set. */
export const AppearanceJobResultSchema = z.strictObject({
  suggestions: z.array(AppearanceThemeSuggestionSchema).max(3).optional(),
  design: AppearanceCreateDesignResultSchema.optional(),
});
/** Status after the cancel: a job that finished first stays finished; `null` is an unknown job. */
export const AppearanceJobCancelResultSchema = z.strictObject({
  status: z.enum(["running", "done", "failed", "cancelled"]).nullable(),
});
export const AppearanceJobDismissResultSchema = z.strictObject({ dismissed: z.boolean() });
