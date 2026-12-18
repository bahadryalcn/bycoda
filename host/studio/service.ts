import { readFile } from "node:fs/promises";
import { extname, join, relative } from "node:path";
import {
  STUDIO_SURFACE_IDS,
  type StudioCapabilitiesResponse,
  type StudioJob,
  type StudioSettings,
  type StudioSettingsPatch,
  type StudioStatusResponse,
  type StudioSurfaceId,
  type StudioSurfaceStatus,
} from "../../src/shared/model/host-contracts/studio";
import type { BrowserProfiles } from "../browser/browser-profiles";
import { findFfmpegOnPath } from "../browser/browser-recording-encode";
import {
  geminiApiConfigured,
  generateGeminiTts,
  generateLyriaApi,
  generateOmniVideoApi,
  type GeminiApiDeps,
  type GeminiReferenceImage,
  type GenerateGeminiTtsInput,
  type GenerateGeminiTtsResult,
  type GenerateLyriaApiResult,
  type GenerateOmniVideoApiResult,
} from "./api/gemini-media-api";
import {
  isStudioNeedsHumanError,
  StudioBrowserManager,
  type StudioNeedsHumanKind,
  type StudioPlaywrightRuntime,
  type StudioResolvedProfile,
} from "./browser/studio-browser";
import {
  estimateFlowCredits,
  GOOGLE_ULTRA_CATALOG,
  GOOGLE_ULTRA_OPERATIONAL_RULES,
  tierSummaryFor,
  validateFlowTierRequest,
} from "./catalog/google-ultra-catalog";
import {
  FfmpegComposer,
  findFfprobeOnPath,
  type BurnSubtitlesInput,
  type BurnSubtitlesResult,
  type ConcatClipsInput,
  type ConcatClipsResult,
  type ExtractFrameInput,
  type ExtractFrameResult,
  type FormatSocialInput,
  type FormatSocialResult,
  type MediaProbeResult,
  type MixAudioInput,
  type MixAudioResult,
} from "./compose/ffmpeg-compose";
import { runFlowImage, type FlowImageInput, type FlowImageResult } from "./google-ultra/flow-image";
import {
  runFlowMusic,
  type FlowMusicEngine,
  type FlowMusicInput,
  type FlowMusicResult,
} from "./google-ultra/flow-music";
import { runFlowVideo, type FlowVideoInput, type FlowVideoResult } from "./google-ultra/flow-video";
import {
  runGeminiNotebook,
  type GeminiNotebookInput,
  type GeminiNotebookResult,
} from "./google-ultra/gemini-notebook";
import {
  readGeminiUsageStatus,
  runGeminiWeb,
  type GeminiUsageStatus,
  type GeminiWebInput,
  type GeminiWebResult,
} from "./google-ultra/gemini-web";
import {
  runMusicFxDj,
  type MusicFxDjDeps,
  type MusicFxDjInput,
  type MusicFxDjResult,
} from "./google-ultra/musicfx-dj";
import { StudioStore, type ListStudioJobsFilter, type StudioSqliteDb } from "./store/studio-store";
import { workspacePath } from "../workspaces/workspace";

export type StudioProfilesPort = Pick<
  BrowserProfiles,
  "list" | "browserDownloadsEnabled" | "getProfileById"
>;

export type StudioServiceOptions = {
  dataDir: string;
  db?: StudioSqliteDb;
  profiles?: StudioProfilesPort;
  loadPlaywright?: () => Promise<StudioPlaywrightRuntime>;
  findFfmpeg?: () => Promise<string | undefined>;
  findFfprobe?: () => Promise<string | undefined>;
  env?: NodeJS.ProcessEnv;
  /** Optional DI overrides used by deterministic tests. */
  browserManager?: StudioBrowserManager;
  composer?: FfmpegComposer;
  apiDeps?: GeminiApiDeps;
  surfaceDeps?: MusicFxDjDeps;
};

export type StudioExecutionContext = {
  sessionId?: string | null;
  projectId?: string | null;
  signal?: AbortSignal;
};

export type StudioNeedsHumanNotice = {
  kind: StudioNeedsHumanKind;
  reason: string;
  url: string;
  screenshotPath: string | null;
};

export type StudioRunOutcome<T> =
  | {
      status: "completed";
      job: StudioJob;
      result: T;
    }
  | {
      status: "needs_human";
      job: StudioJob;
      needsHuman: StudioNeedsHumanNotice;
    };

export type StudioGeminiInput = ({ action?: "run" } & GeminiWebInput) | { action: "usage" };

export type StudioGeminiOutput =
  | { action: "run"; data: GeminiWebResult }
  | { action: "usage"; data: GeminiUsageStatus };

export type StudioFlowVideoOutput = {
  transport: "web" | "api";
  outputPath: string;
  relativePath: string;
  probe?: MediaProbeResult;
  web?: FlowVideoResult;
  api?: GenerateOmniVideoApiResult;
};

export type StudioFlowImageOutput = FlowImageResult & {
  relativePath: string;
};

export type StudioMusicInput =
  | ({
      surface?: "google.flow.music";
      previousInteractionId?: string;
    } & FlowMusicInput)
  | ({
      surface: "google.musicfx.dj";
      prompt?: string;
    } & Omit<MusicFxDjInput, "prompts"> & {
        prompts?: MusicFxDjInput["prompts"];
      });

export type StudioMusicOutput = {
  surface: "google.flow.music" | "google.musicfx.dj";
  transport: "web" | "api";
  outputPath?: string;
  relativePath?: string;
  flow?: FlowMusicResult;
  api?: GenerateLyriaApiResult;
  dj?: MusicFxDjResult;
};

export type StudioNotebookOutput = GeminiNotebookResult & {
  relativePath: string;
};

export type StudioTtsInput = Omit<GenerateGeminiTtsInput, "signal">;
export type StudioTtsOutput = GenerateGeminiTtsResult & {
  relativePath: string;
};

export type StudioComposeInput =
  | { operation: "probe"; inputPath: string }
  | ({ operation: "concat_clips" } & Omit<ConcatClipsInput, "workspaceRoot" | "signal">)
  | ({ operation: "mix_audio" } & Omit<MixAudioInput, "workspaceRoot" | "signal">)
  | ({ operation: "burn_subtitles" } & Omit<BurnSubtitlesInput, "workspaceRoot" | "signal">)
  | ({ operation: "format_social" } & Omit<FormatSocialInput, "workspaceRoot" | "signal">)
  | ({ operation: "extract_frame" } & Omit<ExtractFrameInput, "workspaceRoot" | "signal">);

export type StudioComposeOutput =
  | { operation: "probe"; probe: MediaProbeResult }
  | { operation: "concat_clips"; result: ConcatClipsResult; relativePath: string }
  | { operation: "mix_audio"; result: MixAudioResult; relativePath: string }
  | { operation: "burn_subtitles"; result: BurnSubtitlesResult; relativePath: string }
  | {
      operation: "format_social";
      result: FormatSocialResult;
      relativePath: string;
      posterRelativePath: string | null;
    }
  | { operation: "extract_frame"; result: ExtractFrameResult; relativePath: string };

const WEB_DOWNLOAD_SURFACES = new Set<StudioSurfaceId>([
  "google.flow.video",
  "google.flow.image",
  "google.flow.music",
  "google.musicfx.dj",
  "google.notebook",
]);

const ACTIVE_JOB_STATUSES = new Set(["queued", "running", "needs_human"]);

function toRelativePosix(root: string, absPath: string): string {
  return relative(root, absPath).split("\\").join("/");
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function mimeForImagePath(filePath: string): string {
  const ext = extname(filePath).toLowerCase();
  if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg";
  if (ext === ".webp") return "image/webp";
  return "image/png";
}

function lyriaApiModelFor(
  engine?: FlowMusicEngine,
): "lyria-4" | "lyria-3.5" | "lyria-3-clip-preview" {
  if (engine === "lyria_3_5") return "lyria-3.5";
  if (engine === "lyria_3_clip") return "lyria-3-clip-preview";
  return "lyria-4";
}

/**
 * Host domain service coordinating Bycoda Google AI Ultra & Media Studio:
 * settings, credit budgets, persistent job tracking, background Chromium automation,
 * Gemini v1beta API adapters, and local FFmpeg composition.
 */
export class StudioService {
  readonly store: StudioStore;
  readonly browser: StudioBrowserManager;
  readonly composer: FfmpegComposer;

  private readonly profiles?: StudioProfilesPort;
  private readonly loadPlaywright?: () => Promise<StudioPlaywrightRuntime>;
  private readonly env: NodeJS.ProcessEnv;
  private readonly needsHumanDir: string;
  private readonly apiDeps?: GeminiApiDeps;
  private readonly surfaceDeps?: MusicFxDjDeps;
  private readonly activeAborts = new Map<string, AbortController>();
  private initPromise?: Promise<void>;

  constructor(options: StudioServiceOptions) {
    this.profiles = options.profiles;
    this.loadPlaywright = options.loadPlaywright;
    this.env = options.env ?? process.env;
    this.needsHumanDir = join(options.dataDir, "studio", "needs-human");
    this.apiDeps = options.apiDeps;
    this.surfaceDeps = options.surfaceDeps;

    this.store = new StudioStore(options.dataDir, options.db);
    this.browser =
      options.browserManager ??
      new StudioBrowserManager({
        loadPlaywright: options.loadPlaywright,
      });
    this.composer =
      options.composer ??
      new FfmpegComposer({
        findFfmpeg: options.findFfmpeg ?? (() => findFfmpegOnPath()),
        findFfprobe: options.findFfprobe,
      });
  }

  async initialize(): Promise<void> {
    if (!this.initPromise) {
      this.initPromise = this.store.initialize().catch((error: unknown) => {
        this.initPromise = undefined;
        throw error;
      });
    }
    await this.initPromise;
  }

  async close(): Promise<void> {
    for (const controller of this.activeAborts.values()) {
      controller.abort(new Error("Studio service is shutting down."));
    }
    this.activeAborts.clear();
    await this.browser.close();
  }

  async getSettings(): Promise<StudioSettings> {
    await this.initialize();
    return this.store.getSettings();
  }

  async updateSettings(patch: StudioSettingsPatch): Promise<StudioSettings> {
    await this.initialize();
    return this.store.updateSettings(patch);
  }

  async listJobs(filter?: ListStudioJobsFilter): Promise<StudioJob[]> {
    await this.initialize();
    return this.store.listJobs(filter);
  }

  async getJob(id: string): Promise<StudioJob | undefined> {
    await this.initialize();
    return this.store.getJob(id);
  }

  async cancelJob(id: string): Promise<StudioJob | undefined> {
    await this.initialize();
    const controller = this.activeAborts.get(id);
    if (controller) {
      this.activeAborts.delete(id);
      controller.abort(new Error("Studio job was cancelled."));
    }
    return this.store.cancelJob(id);
  }

  private isGeminiApiConfigured(): boolean {
    return Boolean(this.apiDeps?.apiKey?.trim()) || geminiApiConfigured(this.env);
  }

  private resolvedApiDeps(): GeminiApiDeps {
    return {
      ...this.apiDeps,
      apiKey: this.apiDeps?.apiKey ?? this.env.GEMINI_API_KEY,
    };
  }

  private async isBrowserDownloadsEnabled(): Promise<boolean> {
    if (!this.profiles) return true;
    return this.profiles.browserDownloadsEnabled().catch(() => true);
  }

  private async resolveSelectedProfile(settings: StudioSettings) {
    if (!this.profiles) return undefined;
    if (settings.profileId) {
      return this.profiles.getProfileById(settings.profileId);
    }
    const listed = await this.profiles.list().catch(() => undefined);
    if (!listed) return undefined;
    if (listed.defaultProfileId) {
      const def = await this.profiles.getProfileById(listed.defaultProfileId);
      if (def) return def;
    }
    const persistent = listed.profiles.find((p) => p.kind === "persistent" && p.agents);
    if (persistent) return this.profiles.getProfileById(persistent.id);
    const anyGranted = listed.profiles.find((p) => p.agents);
    if (anyGranted) return this.profiles.getProfileById(anyGranted.id);
    return undefined;
  }

  private computeSurfaceStatuses(input: {
    settings: StudioSettings;
    browserDownloadsEnabled: boolean;
    hasProfile: boolean;
    hasBrowserRuntime: boolean;
    apiConfigured: boolean;
    ffmpegAvailable: boolean;
  }): StudioSurfaceStatus[] {
    const {
      settings,
      browserDownloadsEnabled,
      hasProfile,
      hasBrowserRuntime,
      apiConfigured,
      ffmpegAvailable,
    } = input;
    return STUDIO_SURFACE_IDS.map((id) => {
      const catalog = GOOGLE_ULTRA_CATALOG.find((entry) => entry.id === id);
      const transport = catalog?.transport ?? "local";
      const surfaceEnabled = Boolean(settings.surfaces[id]);
      if (!settings.enabled) {
        return {
          id,
          enabled: false,
          available: false,
          transport,
          reason: "Studio is disabled in Host settings.",
        };
      }
      if (!surfaceEnabled) {
        return {
          id,
          enabled: false,
          available: false,
          transport,
          reason: "Surface is disabled in Studio settings.",
        };
      }
      if (transport === "local") {
        return {
          id,
          enabled: true,
          available: ffmpegAvailable,
          transport,
          reason: ffmpegAvailable
            ? "FFmpeg is available locally."
            : "FFmpeg was not found on this host.",
        };
      }
      if (transport === "api") {
        if (!settings.api.enabled) {
          return {
            id,
            enabled: true,
            available: false,
            transport,
            reason: "Gemini API access is disabled in Studio settings.",
          };
        }
        if (!apiConfigured) {
          return {
            id,
            enabled: true,
            available: false,
            transport,
            reason: "GEMINI_API_KEY is not configured on this host.",
          };
        }
        return {
          id,
          enabled: true,
          available: true,
          transport,
          reason: "Gemini v1beta API is ready.",
        };
      }

      // Web surfaces (Flow Video/Music may also satisfy via API when preferApiForMedia is opted in).
      const canUseApiMedia =
        (id === "google.flow.video" || id === "google.flow.music") &&
        settings.api.enabled &&
        settings.api.preferApiForMedia &&
        settings.surfaces["google.api.media"] &&
        apiConfigured;
      if (canUseApiMedia) {
        return {
          id,
          enabled: true,
          available: true,
          transport,
          reason: "Ready via Gemini v1beta media API (preferApiForMedia enabled).",
        };
      }
      if (!hasProfile) {
        return {
          id,
          enabled: true,
          available: false,
          transport,
          reason: "No Google browser profile is configured in Studio settings.",
        };
      }
      if (!hasBrowserRuntime) {
        return {
          id,
          enabled: true,
          available: false,
          transport,
          reason: "Playwright browser runtime is unavailable on this host.",
        };
      }
      if (WEB_DOWNLOAD_SURFACES.has(id) && !browserDownloadsEnabled) {
        return {
          id,
          enabled: true,
          available: false,
          transport,
          reason: "Browser downloads are disabled in Bycoda settings.",
        };
      }
      return {
        id,
        enabled: true,
        available: true,
        transport,
        reason: "Ready via background Chromium profile.",
      };
    });
  }

  async getStatus(): Promise<StudioStatusResponse> {
    await this.initialize();
    const [settings, browserDownloadsEnabled, ffmpeg, credits, recentJobs] = await Promise.all([
      this.store.getSettings(),
      this.isBrowserDownloadsEnabled(),
      this.composer.detectFfmpeg(),
      this.store.getCreditUsage(),
      this.store.listJobs({ limit: 100 }),
    ]);
    const selectedProfile = await this.resolveSelectedProfile(settings);
    const apiConfigured = this.isGeminiApiConfigured();
    const hasBrowserRuntime = Boolean(this.loadPlaywright || this.browser);
    const surfaces = this.computeSurfaceStatuses({
      settings,
      browserDownloadsEnabled,
      hasProfile: Boolean(selectedProfile),
      hasBrowserRuntime,
      apiConfigured,
      ffmpegAvailable: ffmpeg.available,
    });
    const activeJobs = recentJobs.filter((job) => ACTIVE_JOB_STATUSES.has(job.status));
    return {
      settings,
      browserDownloadsEnabled,
      profile: selectedProfile
        ? {
            id: selectedProfile.id,
            name: selectedProfile.name,
            kind: selectedProfile.kind,
            agents: selectedProfile.agents,
          }
        : null,
      geminiApiKeyConfigured: apiConfigured,
      ffmpegAvailable: ffmpeg.available,
      ffmpegPath: ffmpeg.ffmpegPath,
      surfaces,
      credits,
      activeJobs,
    };
  }

  async getCapabilities(): Promise<StudioCapabilitiesResponse> {
    const status = await this.getStatus();
    const statusById = new Map(status.surfaces.map((entry) => [entry.id, entry]));
    const surfaces = GOOGLE_ULTRA_CATALOG.map((entry) => {
      const live = statusById.get(entry.id);
      return {
        ...entry,
        enabled: live?.enabled ?? false,
        available: live?.available ?? false,
        reason: live?.reason ?? "Surface availability unknown.",
      };
    });
    return {
      tier: status.settings.tier,
      tierSummary: tierSummaryFor(status.settings.tier),
      browserDownloadsEnabled: status.browserDownloadsEnabled,
      allowDesktop: status.settings.allowDesktop,
      surfaces,
      credits: status.credits,
      rules: GOOGLE_ULTRA_OPERATIONAL_RULES,
    };
  }

  private async openWebSession(settings: StudioSettings) {
    if (settings.browserMode === "existing-chrome") {
      throw new Error(
        "Studio existing-chrome mode is not attached; select a persistent or snapshot profile in Studio settings.",
      );
    }
    const selected = await this.resolveSelectedProfile(settings);
    if (!selected) {
      throw new Error(
        "No Google browser profile is configured for Studio. Sign into a browser profile in Settings before running Google web surfaces.",
      );
    }
    const browserDownloadsEnabled = await this.isBrowserDownloadsEnabled();
    const profile: StudioResolvedProfile =
      selected.kind === "persistent" && selected.persistentDir
        ? {
            kind: "persistent",
            id: selected.id,
            name: selected.name,
            userDataDir: selected.persistentDir,
          }
        : {
            kind: "snapshot",
            id: selected.id,
            name: selected.name,
            storageState: selected.storage,
          };
    const session = await this.browser.openSession({
      settings,
      profile,
      browserDownloadsEnabled,
      needsHumanDir: this.needsHumanDir,
    });
    return { session, browserDownloadsEnabled };
  }

  private async requireSurfaceEnabled(surface: StudioSurfaceId): Promise<StudioSettings> {
    await this.initialize();
    const settings = await this.store.getSettings();
    if (!settings.enabled) {
      throw new Error("Bycoda Studio is disabled in Host settings.");
    }
    if (!settings.surfaces[surface]) {
      throw new Error(`Studio surface "${surface}" is disabled in Studio settings.`);
    }
    return settings;
  }

  private async runTrackedJob<T>(params: {
    surface: StudioSurfaceId;
    action: string;
    estimatedCredits: number;
    metadata?: Record<string, unknown>;
    ctx?: StudioExecutionContext;
    execute: (signal: AbortSignal) => Promise<{
      result: T;
      outputPaths?: string[];
      actualCredits?: number;
      metadata?: Record<string, unknown>;
    }>;
  }): Promise<StudioRunOutcome<T>> {
    const budget = await this.store.checkBudget(params.estimatedCredits);
    if (!budget.allowed) {
      throw new Error(budget.reason ?? "Studio credit budget exceeded.");
    }
    const job = await this.store.createJob({
      sessionId: params.ctx?.sessionId ?? null,
      projectId: params.ctx?.projectId ?? null,
      surface: params.surface,
      action: params.action,
      estimatedCredits: params.estimatedCredits,
      metadata: params.metadata,
    });
    await this.store.updateJob(job.id, { status: "running" });

    const controller = new AbortController();
    this.activeAborts.set(job.id, controller);
    const signal = params.ctx?.signal
      ? AbortSignal.any([params.ctx.signal, controller.signal])
      : controller.signal;

    try {
      const outcome = await params.execute(signal);
      const completed = await this.store.updateJob(job.id, {
        status: "completed",
        actualCredits: outcome.actualCredits ?? params.estimatedCredits,
        outputPaths: outcome.outputPaths ?? [],
        ...(outcome.metadata ? { metadata: outcome.metadata } : {}),
      });
      return {
        status: "completed",
        job: completed,
        result: outcome.result,
      };
    } catch (error) {
      if (isStudioNeedsHumanError(error)) {
        const paused = await this.store.updateJob(job.id, {
          status: "needs_human",
          actualCredits: 0,
          needsHumanReason: error.reason,
          needsHumanScreenshot: error.screenshotPath ?? null,
          error: error.message,
        });
        return {
          status: "needs_human",
          job: paused,
          needsHuman: {
            kind: error.kind,
            reason: error.reason,
            url: error.url,
            screenshotPath: error.screenshotPath ?? null,
          },
        };
      }
      const message = errorMessage(error);
      const current = await this.store.getJob(job.id).catch(() => undefined);
      const cancelled =
        controller.signal.aborted || params.ctx?.signal?.aborted || current?.status === "cancelled";
      await this.store
        .updateJob(job.id, {
          status: cancelled ? "cancelled" : "failed",
          actualCredits: 0,
          error: message,
        })
        .catch(() => undefined);
      throw error;
    } finally {
      this.activeAborts.delete(job.id);
    }
  }

  async runGemini(
    root: string,
    input: StudioGeminiInput,
    ctx: StudioExecutionContext = {},
  ): Promise<StudioRunOutcome<StudioGeminiOutput>> {
    const settings = await this.requireSurfaceEnabled("google.gemini.web");
    if (input.action === "usage") {
      return this.runTrackedJob<StudioGeminiOutput>({
        surface: "google.gemini.web",
        action: "gemini.usage",
        estimatedCredits: 0,
        ctx,
        execute: async (signal) => {
          const { session, browserDownloadsEnabled } = await this.openWebSession(settings);
          try {
            const data = await readGeminiUsageStatus(session.page, {
              ...this.surfaceDeps,
              needsHumanDir: this.needsHumanDir,
              browserDownloadsEnabled,
              signal,
            });
            return {
              result: { action: "usage", data },
              metadata: { throttled: data.throttled, url: data.url },
            };
          } finally {
            await session.close();
          }
        },
      });
    }

    const resolvedAttachments = input.attachments?.map((file) => workspacePath(root, file));
    const resolvedOutputPath = input.outputPath?.trim()
      ? workspacePath(root, input.outputPath.trim())
      : undefined;

    return this.runTrackedJob<StudioGeminiOutput>({
      surface: "google.gemini.web",
      action: `gemini.${input.mode ?? "chat"}`,
      estimatedCredits: 0,
      metadata: { mode: input.mode ?? "chat", model: input.model ?? "auto" },
      ctx,
      execute: async (signal) => {
        const { session, browserDownloadsEnabled } = await this.openWebSession(settings);
        try {
          const data = await runGeminiWeb(
            session.page,
            {
              ...input,
              ...(resolvedAttachments ? { attachments: resolvedAttachments } : {}),
              ...(resolvedOutputPath ? { outputPath: resolvedOutputPath } : {}),
            },
            {
              ...this.surfaceDeps,
              needsHumanDir: this.needsHumanDir,
              browserDownloadsEnabled,
              signal,
            },
          );
          const outputPaths = resolvedOutputPath ? [toRelativePosix(root, resolvedOutputPath)] : [];
          return {
            result: { action: "run", data },
            outputPaths,
            metadata: {
              mode: data.mode,
              model: data.model,
              freshChat: data.freshChat,
              citationsCount: data.citations.length,
              durationMs: data.durationMs,
            },
          };
        } finally {
          await session.close();
        }
      },
    });
  }

  async runFlowVideo(
    root: string,
    input: FlowVideoInput,
    ctx: StudioExecutionContext = {},
  ): Promise<StudioRunOutcome<StudioFlowVideoOutput>> {
    const settings = await this.requireSurfaceEnabled("google.flow.video");
    const tierError = validateFlowTierRequest({
      tier: settings.tier,
      engine: input.engine,
      durationSec: input.durationSec,
      resolution: input.resolution,
    });
    if (tierError) {
      throw new Error(tierError);
    }

    const resolvedOutputPath = workspacePath(root, input.outputPath);
    const resolvedIngredients = input.ingredients?.map((item) => ({
      label: item.label,
      path: workspacePath(root, item.path),
    }));
    const resolvedFirstFrame = input.firstFramePath
      ? workspacePath(root, input.firstFramePath)
      : undefined;
    const resolvedLastFrame = input.lastFramePath
      ? workspacePath(root, input.lastFramePath)
      : undefined;
    const resolvedSourceVideo = input.sourceVideoPath
      ? workspacePath(root, input.sourceVideoPath)
      : undefined;

    const useApi =
      settings.api.enabled &&
      settings.api.preferApiForMedia &&
      settings.surfaces["google.api.media"] &&
      this.isGeminiApiConfigured();

    const estimatedCredits = useApi
      ? 0
      : estimateFlowCredits({
          surface: "google.flow.video",
          tier: settings.tier,
          engine: input.engine,
          mode: input.mode,
          durationSec: input.durationSec,
          resolution: input.resolution,
        });

    return this.runTrackedJob<StudioFlowVideoOutput>({
      surface: "google.flow.video",
      action: `flow.video.${input.mode ?? "text_to_video"}`,
      estimatedCredits,
      metadata: {
        engine: input.engine ?? "omni_flash_1_2",
        mode: input.mode ?? "text_to_video",
        resolution: input.resolution ?? "720p",
        aspectRatio: input.aspectRatio ?? "16:9",
        transport: useApi ? "api" : "web",
      },
      ctx,
      execute: async (signal) => {
        const relOutput = toRelativePosix(root, resolvedOutputPath);
        let apiResult: GenerateOmniVideoApiResult | undefined;
        let webResult: FlowVideoResult | undefined;

        if (useApi) {
          let referenceImages: GeminiReferenceImage[] | undefined;
          if (resolvedIngredients && resolvedIngredients.length > 0) {
            referenceImages = await Promise.all(
              resolvedIngredients.map(async (item) => ({
                mimeType: mimeForImagePath(item.path),
                dataBase64: (await readFile(item.path)).toString("base64"),
              })),
            );
          }
          apiResult = await generateOmniVideoApi(
            {
              prompt: input.prompt,
              aspectRatio: input.aspectRatio,
              durationSec: input.durationSec,
              nativeAudio: input.nativeAudio,
              ...(referenceImages ? { referenceImages } : {}),
              outputPath: resolvedOutputPath,
              signal,
            },
            this.resolvedApiDeps(),
          );
        } else {
          const { session, browserDownloadsEnabled } = await this.openWebSession(settings);
          try {
            webResult = await runFlowVideo(
              session.page,
              {
                ...input,
                ...(resolvedIngredients ? { ingredients: resolvedIngredients } : {}),
                ...(resolvedFirstFrame ? { firstFramePath: resolvedFirstFrame } : {}),
                ...(resolvedLastFrame ? { lastFramePath: resolvedLastFrame } : {}),
                ...(resolvedSourceVideo ? { sourceVideoPath: resolvedSourceVideo } : {}),
                outputPath: resolvedOutputPath,
              },
              {
                ...this.surfaceDeps,
                needsHumanDir: this.needsHumanDir,
                browserDownloadsEnabled,
                signal,
              },
            );
          } finally {
            await session.close();
          }
        }

        const probe = await this.composer
          .forWorkspace(root)
          .probeMedia(relOutput, root, { signal })
          .catch(() => undefined);

        return {
          result: {
            transport: useApi ? "api" : "web",
            outputPath: resolvedOutputPath,
            relativePath: relOutput,
            ...(probe ? { probe } : {}),
            ...(webResult ? { web: webResult } : {}),
            ...(apiResult ? { api: apiResult } : {}),
          },
          outputPaths: [relOutput],
          actualCredits: estimatedCredits,
          metadata: {
            transport: useApi ? "api" : "web",
            ...(probe ? { probe } : {}),
          },
        };
      },
    });
  }

  async runFlowImage(
    root: string,
    input: FlowImageInput,
    ctx: StudioExecutionContext = {},
  ): Promise<StudioRunOutcome<StudioFlowImageOutput>> {
    const settings = await this.requireSurfaceEnabled("google.flow.image");
    const resolvedOutputPath = workspacePath(root, input.outputPath);
    const resolvedSubject = input.subjectPath ? workspacePath(root, input.subjectPath) : undefined;
    const resolvedScene = input.scenePath ? workspacePath(root, input.scenePath) : undefined;
    const resolvedStyle = input.stylePath ? workspacePath(root, input.stylePath) : undefined;
    const resolvedSource = input.sourceImagePath
      ? workspacePath(root, input.sourceImagePath)
      : undefined;

    const estimatedCredits = estimateFlowCredits({
      surface: "google.flow.image",
      tier: settings.tier,
      mode: input.mode,
      resolution: input.resolution,
    });

    return this.runTrackedJob<StudioFlowImageOutput>({
      surface: "google.flow.image",
      action: `flow.image.${input.mode ?? "text_to_image"}`,
      estimatedCredits,
      metadata: {
        mode: input.mode ?? "text_to_image",
        aspectRatio: input.aspectRatio ?? "1:1",
        resolution: input.resolution ?? "1k",
      },
      ctx,
      execute: async (signal) => {
        const { session, browserDownloadsEnabled } = await this.openWebSession(settings);
        try {
          const data = await runFlowImage(
            session.page,
            {
              ...input,
              ...(resolvedSubject ? { subjectPath: resolvedSubject } : {}),
              ...(resolvedScene ? { scenePath: resolvedScene } : {}),
              ...(resolvedStyle ? { stylePath: resolvedStyle } : {}),
              ...(resolvedSource ? { sourceImagePath: resolvedSource } : {}),
              outputPath: resolvedOutputPath,
            },
            {
              ...this.surfaceDeps,
              needsHumanDir: this.needsHumanDir,
              browserDownloadsEnabled,
              signal,
            },
          );
          const relOutput = toRelativePosix(root, resolvedOutputPath);
          return {
            result: { ...data, relativePath: relOutput },
            outputPaths: [relOutput],
            actualCredits: estimatedCredits,
            metadata: { sizeBytes: data.sizeBytes, upscaled: data.upscaled },
          };
        } finally {
          await session.close();
        }
      },
    });
  }

  async runMusic(
    root: string,
    input: StudioMusicInput,
    ctx: StudioExecutionContext = {},
  ): Promise<StudioRunOutcome<StudioMusicOutput>> {
    const surface = input.surface ?? "google.flow.music";
    const settings = await this.requireSurfaceEnabled(surface);

    if (surface === "google.musicfx.dj") {
      const djInput = input as Extract<StudioMusicInput, { surface: "google.musicfx.dj" }>;
      const resolvedOutputPath = workspacePath(root, djInput.outputPath);
      const prompts =
        djInput.prompts && djInput.prompts.length > 0
          ? djInput.prompts
          : djInput.prompt?.trim()
            ? [{ text: djInput.prompt.trim() }]
            : [];
      return this.runTrackedJob<StudioMusicOutput>({
        surface: "google.musicfx.dj",
        action: "musicfx.dj.capture",
        estimatedCredits: 0,
        metadata: { promptCount: prompts.length, recordDurationSec: djInput.recordDurationSec },
        ctx,
        execute: async (signal) => {
          const { session, browserDownloadsEnabled } = await this.openWebSession(settings);
          try {
            const dj = await runMusicFxDj(
              session.page,
              {
                prompts,
                bpm: djInput.bpm,
                key: djInput.key,
                density: djInput.density,
                brightness: djInput.brightness,
                recordDurationSec: djInput.recordDurationSec,
                outputPath: resolvedOutputPath,
              },
              {
                ...this.surfaceDeps,
                needsHumanDir: this.needsHumanDir,
                browserDownloadsEnabled,
                signal,
              },
            );
            const relOutput = toRelativePosix(root, resolvedOutputPath);
            return {
              result: {
                surface: "google.musicfx.dj",
                transport: "web",
                outputPath: resolvedOutputPath,
                relativePath: relOutput,
                dj,
              },
              outputPaths: [relOutput],
              actualCredits: 0,
              metadata: { sizeBytes: dj.sizeBytes, recordDurationSec: dj.recordDurationSec },
            };
          } finally {
            await session.close();
          }
        },
      });
    }

    const flowInput = input as Extract<StudioMusicInput, { surface?: "google.flow.music" }>;
    const resolvedOutputPath = flowInput.outputPath?.trim()
      ? workspacePath(root, flowInput.outputPath.trim())
      : undefined;
    const resolvedReferenceAudio = flowInput.referenceAudioPath
      ? workspacePath(root, flowInput.referenceAudioPath)
      : undefined;

    const useApi =
      flowInput.mode !== "plan_only" &&
      settings.api.enabled &&
      settings.api.preferApiForMedia &&
      settings.surfaces["google.api.media"] &&
      this.isGeminiApiConfigured();

    const estimatedCredits = useApi
      ? 0
      : estimateFlowCredits({
          surface: "google.flow.music",
          tier: settings.tier,
          engine: flowInput.engine,
          mode: flowInput.mode,
          durationSec: flowInput.durationSec,
        });

    return this.runTrackedJob<StudioMusicOutput>({
      surface: "google.flow.music",
      action: `flow.music.${flowInput.mode ?? "plan_and_generate"}`,
      estimatedCredits,
      metadata: {
        engine: flowInput.engine ?? "lyria_4",
        mode: flowInput.mode ?? "plan_and_generate",
        transport: useApi ? "api" : "web",
      },
      ctx,
      execute: async (signal) => {
        if (useApi) {
          if (!resolvedOutputPath) {
            throw new Error("Flow music requires outputPath when generating audio via API.");
          }
          const api = await generateLyriaApi(
            {
              prompt: flowInput.prompt,
              model: lyriaApiModelFor(flowInput.engine),
              durationSec: flowInput.durationSec,
              negativePrompt: flowInput.negativePrompt,
              seed: flowInput.seed,
              previousInteractionId: flowInput.previousInteractionId,
              format: flowInput.format,
              outputPath: resolvedOutputPath,
              signal,
            },
            this.resolvedApiDeps(),
          );
          const relOutput = toRelativePosix(root, resolvedOutputPath);
          return {
            result: {
              surface: "google.flow.music",
              transport: "api",
              outputPath: resolvedOutputPath,
              relativePath: relOutput,
              api,
            },
            outputPaths: [relOutput],
            actualCredits: 0,
            metadata: {
              transport: "api",
              model: api.model,
              ...(api.interactionId ? { interactionId: api.interactionId } : {}),
            },
          };
        }

        const { session, browserDownloadsEnabled } = await this.openWebSession(settings);
        try {
          const flow = await runFlowMusic(
            session.page,
            {
              ...flowInput,
              ...(resolvedReferenceAudio ? { referenceAudioPath: resolvedReferenceAudio } : {}),
              ...(resolvedOutputPath ? { outputPath: resolvedOutputPath } : {}),
            },
            {
              ...this.surfaceDeps,
              needsHumanDir: this.needsHumanDir,
              browserDownloadsEnabled,
              signal,
            },
          );
          const relOutput = resolvedOutputPath
            ? toRelativePosix(root, resolvedOutputPath)
            : undefined;
          return {
            result: {
              surface: "google.flow.music",
              transport: "web",
              ...(resolvedOutputPath ? { outputPath: resolvedOutputPath } : {}),
              ...(relOutput ? { relativePath: relOutput } : {}),
              flow,
            },
            outputPaths: relOutput ? [relOutput] : [],
            actualCredits: estimatedCredits,
            metadata: {
              transport: "web",
              mode: flow.mode,
              engine: flow.engine,
              ...(flow.songPlan ? { hasSongPlan: true } : {}),
            },
          };
        } finally {
          await session.close();
        }
      },
    });
  }

  async runNotebook(
    root: string,
    input: GeminiNotebookInput,
    ctx: StudioExecutionContext = {},
  ): Promise<StudioRunOutcome<StudioNotebookOutput>> {
    const settings = await this.requireSurfaceEnabled("google.notebook");
    const resolvedOutputPath = workspacePath(root, input.outputPath);
    const resolvedSources = input.sources.map((source) =>
      source.type === "file" ? { ...source, value: workspacePath(root, source.value) } : source,
    );

    return this.runTrackedJob<StudioNotebookOutput>({
      surface: "google.notebook",
      action: `notebook.${input.mode ?? "audio_overview"}`,
      estimatedCredits: 0,
      metadata: {
        mode: input.mode ?? "audio_overview",
        audioFormat: input.audioFormat ?? "deep_dive",
        immersive: Boolean(input.immersive),
        sourceCount: resolvedSources.length,
      },
      ctx,
      execute: async (signal) => {
        const { session, browserDownloadsEnabled } = await this.openWebSession(settings);
        try {
          const data = await runGeminiNotebook(
            session.page,
            {
              ...input,
              sources: resolvedSources,
              outputPath: resolvedOutputPath,
            },
            {
              ...this.surfaceDeps,
              needsHumanDir: this.needsHumanDir,
              browserDownloadsEnabled,
              signal,
            },
          );
          const relOutput = toRelativePosix(root, resolvedOutputPath);
          return {
            result: { ...data, relativePath: relOutput },
            outputPaths: [relOutput],
            actualCredits: 0,
            metadata: { sourcesAttached: data.sourcesAttached, immersive: data.immersive },
          };
        } finally {
          await session.close();
        }
      },
    });
  }

  async runTts(
    root: string,
    input: StudioTtsInput,
    ctx: StudioExecutionContext = {},
  ): Promise<StudioRunOutcome<StudioTtsOutput>> {
    const settings = await this.requireSurfaceEnabled("google.api.tts");
    if (!settings.api.enabled) {
      throw new Error("Gemini API access is disabled in Studio settings.");
    }
    if (!this.isGeminiApiConfigured()) {
      throw new Error("GEMINI_API_KEY is not configured on this Host.");
    }
    const resolvedOutputPath = workspacePath(root, input.outputPath);

    return this.runTrackedJob<StudioTtsOutput>({
      surface: "google.api.tts",
      action: "api.tts.generate",
      estimatedCredits: 0,
      metadata: {
        model: input.model ?? "gemini-3.8-flash-tts",
        speakerCount: Math.max(1, input.speakers?.length ?? 0),
      },
      ctx,
      execute: async (signal) => {
        const data = await generateGeminiTts(
          {
            ...input,
            outputPath: resolvedOutputPath,
            signal,
          },
          this.resolvedApiDeps(),
        );
        const relOutput = toRelativePosix(root, resolvedOutputPath);
        return {
          result: { ...data, relativePath: relOutput },
          outputPaths: [relOutput],
          actualCredits: 0,
          metadata: { mimeType: data.mimeType, bytes: data.bytes, model: data.model },
        };
      },
    });
  }

  async runCompose(
    root: string,
    input: StudioComposeInput,
    ctx: StudioExecutionContext = {},
  ): Promise<StudioRunOutcome<StudioComposeOutput>> {
    await this.requireSurfaceEnabled("local.ffmpeg");
    const composer = this.composer.forWorkspace(root);

    // Pre-validate every path against workspace containment before creating a job record.
    switch (input.operation) {
      case "probe":
        workspacePath(root, input.inputPath);
        break;
      case "concat_clips":
        for (const clip of input.clips) workspacePath(root, clip.path);
        workspacePath(root, input.outputPath);
        break;
      case "mix_audio":
        workspacePath(root, input.videoPath);
        if (input.musicPath) workspacePath(root, input.musicPath);
        if (input.voiceoverPath) workspacePath(root, input.voiceoverPath);
        workspacePath(root, input.outputPath);
        break;
      case "burn_subtitles":
        workspacePath(root, input.videoPath);
        workspacePath(root, input.subtitlePath);
        workspacePath(root, input.outputPath);
        break;
      case "format_social":
        workspacePath(root, input.inputPath);
        workspacePath(root, input.outputPath);
        if (input.posterPath) workspacePath(root, input.posterPath);
        break;
      case "extract_frame":
        workspacePath(root, input.videoPath);
        workspacePath(root, input.outputPath);
        break;
    }

    return this.runTrackedJob<StudioComposeOutput>({
      surface: "local.ffmpeg",
      action: `ffmpeg.${input.operation}`,
      estimatedCredits: 0,
      metadata: { operation: input.operation },
      ctx,
      execute: async (signal) => {
        switch (input.operation) {
          case "probe": {
            const probe = await composer.probeMedia(input.inputPath, root, { signal });
            return { result: { operation: "probe", probe }, outputPaths: [] };
          }
          case "concat_clips": {
            const result = await composer.concatClips({ ...input, workspaceRoot: root, signal });
            const relativePath = toRelativePosix(root, result.outputPath);
            return {
              result: { operation: "concat_clips", result, relativePath },
              outputPaths: [relativePath],
            };
          }
          case "mix_audio": {
            const result = await composer.mixAudio({ ...input, workspaceRoot: root, signal });
            const relativePath = toRelativePosix(root, result.outputPath);
            return {
              result: { operation: "mix_audio", result, relativePath },
              outputPaths: [relativePath],
            };
          }
          case "burn_subtitles": {
            const result = await composer.burnSubtitles({ ...input, workspaceRoot: root, signal });
            const relativePath = toRelativePosix(root, result.outputPath);
            return {
              result: { operation: "burn_subtitles", result, relativePath },
              outputPaths: [relativePath],
            };
          }
          case "format_social": {
            const result = await composer.formatSocial({ ...input, workspaceRoot: root, signal });
            const relativePath = toRelativePosix(root, result.outputPath);
            const posterRelativePath = result.posterPath
              ? toRelativePosix(root, result.posterPath)
              : null;
            return {
              result: {
                operation: "format_social",
                result,
                relativePath,
                posterRelativePath,
              },
              outputPaths: posterRelativePath ? [relativePath, posterRelativePath] : [relativePath],
            };
          }
          case "extract_frame": {
            const result = await composer.extractFrame({ ...input, workspaceRoot: root, signal });
            const relativePath = toRelativePosix(root, result.outputPath);
            return {
              result: { operation: "extract_frame", result, relativePath },
              outputPaths: [relativePath],
            };
          }
        }
      },
    });
  }
}

export { findFfprobeOnPath };
