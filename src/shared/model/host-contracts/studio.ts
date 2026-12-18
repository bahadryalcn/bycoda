import { z } from "zod";

/** Capability advertised by Hosts that support Google AI Ultra & Media Studio tools. */
export const STUDIO_CAPABILITY = "studio.v1";

/** Capability advertised by Hosts that support owner-toggled browser downloads (default ON). */
export const BROWSER_DOWNLOADS_CAPABILITY = "browser.downloads.v1";

export const STUDIO_TIERS = ["google_ai_ultra", "google_ai_pro", "google_ai_plus", "free"] as const;
export type StudioTier = (typeof STUDIO_TIERS)[number];

export const STUDIO_BROWSER_MODES = ["persistent", "snapshot", "existing-chrome"] as const;
export type StudioBrowserMode = (typeof STUDIO_BROWSER_MODES)[number];

export const STUDIO_BROWSER_VISIBILITIES = ["hidden", "visible"] as const;
export type StudioBrowserVisibility = (typeof STUDIO_BROWSER_VISIBILITIES)[number];

export const STUDIO_SURFACE_IDS = [
  "google.gemini.web",
  "google.flow.video",
  "google.flow.image",
  "google.flow.music",
  "google.musicfx.dj",
  "google.notebook",
  "google.api.tts",
  "google.api.media",
  "local.ffmpeg",
] as const;
export type StudioSurfaceId = (typeof STUDIO_SURFACE_IDS)[number];

export const STUDIO_JOB_STATUSES = [
  "queued",
  "running",
  "needs_human",
  "completed",
  "failed",
  "cancelled",
] as const;
export type StudioJobStatus = (typeof STUDIO_JOB_STATUSES)[number];

export const studioSurfaceFlagsSchema = z.object({
  "google.gemini.web": z.boolean().default(true),
  "google.flow.video": z.boolean().default(true),
  "google.flow.image": z.boolean().default(true),
  "google.flow.music": z.boolean().default(true),
  "google.musicfx.dj": z.boolean().default(true),
  "google.notebook": z.boolean().default(true),
  "google.api.tts": z.boolean().default(true),
  "google.api.media": z.boolean().default(true),
  "local.ffmpeg": z.boolean().default(true),
});
export type StudioSurfaceFlags = z.infer<typeof studioSurfaceFlagsSchema>;

export const studioBudgetSchema = z.object({
  /** Soft/hard cap per single video/image/music job (0 = unlimited). */
  maxCreditsPerJob: z.number().int().min(0).max(25_000).default(150),
  /** Daily credit cap across all Studio jobs (0 = unlimited). */
  maxCreditsPerDay: z.number().int().min(0).max(50_000).default(2_000),
  /** Recommend/default 360p (1 credit/s) preview before high-res 720p/1080p/4K renders. */
  draftFirst360p: z.boolean().default(false),
});
export type StudioBudgetSettings = z.infer<typeof studioBudgetSchema>;

export const studioApiSettingsSchema = z.object({
  enabled: z.boolean().default(true),
  /** Prefer Gemini API v1beta for TTS when GEMINI_API_KEY is configured on Host. */
  preferApiForTts: z.boolean().default(true),
  /** Prefer Gemini API v1beta for Lyria/Omni media when GEMINI_API_KEY is configured on Host. */
  preferApiForMedia: z.boolean().default(false),
});
export type StudioApiSettings = z.infer<typeof studioApiSettingsSchema>;

export const studioSettingsSchema = z.object({
  enabled: z.boolean().default(true),
  tier: z.enum(STUDIO_TIERS).default("google_ai_ultra"),
  /** Selected BrowserProfiles id (persistent or imported snapshot) used for Google web sessions. */
  profileId: z.string().uuid().nullable().default(null),
  browserMode: z.enum(STUDIO_BROWSER_MODES).default("persistent"),
  visibility: z.enum(STUDIO_BROWSER_VISIBILITIES).default("hidden"),
  /** Computer-use desktop control stays OFF by default so the owner keeps their desktop undisturbed. */
  allowDesktop: z.boolean().default(false),
  surfaces: studioSurfaceFlagsSchema.default(() => studioSurfaceFlagsSchema.parse({})),
  budget: studioBudgetSchema.default(() => studioBudgetSchema.parse({})),
  api: studioApiSettingsSchema.default(() => studioApiSettingsSchema.parse({})),
});
export type StudioSettings = z.infer<typeof studioSettingsSchema>;

export const DEFAULT_STUDIO_SETTINGS: StudioSettings = studioSettingsSchema.parse({});

export const studioSettingsPatchSchema = z
  .object({
    enabled: z.boolean().optional(),
    tier: z.enum(STUDIO_TIERS).optional(),
    profileId: z.string().uuid().nullable().optional(),
    browserMode: z.enum(STUDIO_BROWSER_MODES).optional(),
    visibility: z.enum(STUDIO_BROWSER_VISIBILITIES).optional(),
    allowDesktop: z.boolean().optional(),
    surfaces: studioSurfaceFlagsSchema.partial().optional(),
    budget: studioBudgetSchema.partial().optional(),
    api: studioApiSettingsSchema.partial().optional(),
  })
  .strict();
export type StudioSettingsPatch = z.infer<typeof studioSettingsPatchSchema>;

export type StudioModelSpec = {
  id: string;
  name: string;
  modes: readonly string[];
  aspectRatios?: readonly string[];
  durationsSec?: { min: number; max: number; fixed?: readonly number[] };
  resolutions?: readonly string[];
  formats?: readonly string[];
  creditRule: string;
  ultraNotes: readonly string[];
};

export type StudioSurfaceCatalogEntry = {
  id: StudioSurfaceId;
  name: string;
  transport: "web" | "api" | "local";
  url?: string;
  allowedHosts?: readonly string[];
  summary: string;
  models: readonly StudioModelSpec[];
  settingsSchemaSummary: Record<string, string>;
  operationalRules: readonly string[];
};

export type StudioSurfaceStatus = {
  id: StudioSurfaceId;
  enabled: boolean;
  available: boolean;
  transport: "web" | "api" | "local";
  reason: string;
};

export type StudioCreditUsage = {
  day: string;
  usedToday: number;
  dailyLimit: number;
  remainingToday: number | null;
  maxPerJob: number;
};

export type StudioJob = {
  id: string;
  sessionId: string | null;
  projectId: string | null;
  surface: StudioSurfaceId;
  action: string;
  status: StudioJobStatus;
  estimatedCredits: number;
  actualCredits: number | null;
  outputPaths: string[];
  metadata: Record<string, unknown>;
  needsHumanReason: string | null;
  needsHumanScreenshot: string | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
  finishedAt: string | null;
};

export type StudioCapabilitiesResponse = {
  tier: StudioTier;
  tierSummary: {
    dailyFlowCredits: number;
    monthlyFlowCredits: string;
    contextWindow: string;
    usageRefreshHours: number;
    fourKUpscale: boolean;
    veoLiteDiscountPercent: number;
  };
  browserDownloadsEnabled: boolean;
  allowDesktop: boolean;
  surfaces: readonly (StudioSurfaceCatalogEntry & {
    enabled: boolean;
    available: boolean;
    reason: string;
  })[];
  credits: StudioCreditUsage;
  rules: readonly string[];
};

export type StudioStatusResponse = {
  settings: StudioSettings;
  browserDownloadsEnabled: boolean;
  profile: {
    id: string;
    name: string;
    kind: "snapshot" | "persistent";
    agents: boolean;
  } | null;
  geminiApiKeyConfigured: boolean;
  ffmpegAvailable: boolean;
  ffmpegPath: string | null;
  surfaces: StudioSurfaceStatus[];
  credits: StudioCreditUsage;
  activeJobs: StudioJob[];
};
