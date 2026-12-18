import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  GOOGLE_ULTRA_CATALOG,
  GOOGLE_ULTRA_OPERATIONAL_RULES,
} from "./catalog/google-ultra-catalog";
import {
  StudioBrowserManager,
  StudioBrowserSession,
  StudioNeedsHumanError,
  type StudioDownload,
  type StudioLocator,
  type StudioPage,
} from "./browser/studio-browser";
import { FfmpegComposer, type MediaProbeResult } from "./compose/ffmpeg-compose";
import { StudioService, type StudioProfilesPort } from "./service";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(
    tempDirs
      .splice(0)
      .map((dir) => rm(dir, { recursive: true, force: true }).catch(() => undefined)),
  );
});

const PROFILE_ID = "11111111-1111-4111-8111-111111111111";

function createFakeProfiles(options: {
  dir: string;
  browserDownloads?: boolean;
  hasProfile?: boolean;
}): StudioProfilesPort {
  const browserDownloads = options.browserDownloads ?? true;
  const hasProfile = options.hasProfile ?? true;
  const profile = {
    id: PROFILE_ID,
    name: "Google Ultra",
    kind: "persistent" as const,
    agents: true,
    storage: { cookies: [], origins: [] },
    persistentDir: join(options.dir, "persistent-google"),
  };
  return {
    list: vi.fn(async () => ({
      agentAccess: true,
      claudeChrome: false,
      agentScripts: false,
      browserDownloads,
      autoShow: true,
      recordingFps: 10,
      liveFps: 60,
      localSignIn: true,
      defaultProfileId: hasProfile ? PROFILE_ID : null,
      developmentProfileId: null,
      profiles: hasProfile
        ? [{ id: profile.id, name: profile.name, kind: profile.kind, agents: profile.agents }]
        : [],
    })),
    browserDownloadsEnabled: vi.fn(async () => browserDownloads),
    getProfileById: vi.fn(async (id: string) =>
      hasProfile && id === PROFILE_ID ? profile : undefined,
    ),
  };
}

function makeButtonLocator(visible = true, onClick?: () => void): StudioLocator {
  const loc: StudioLocator = {
    first: () => loc,
    count: async () => (visible ? 1 : 0),
    isVisible: async () => visible,
    click: async () => {
      onClick?.();
    },
    fill: async () => undefined,
    setInputFiles: async () => undefined,
    textContent: async () => (visible ? "Model reply text" : null),
  };
  return loc;
}

function createFakeStudioPage(
  options: {
    url?: string;
    needsHuman?: StudioNeedsHumanError;
    downloadFilename?: string;
    downloadBytes?: Buffer;
    responseText?: string;
    usageText?: string;
  } = {},
): StudioPage {
  let currentUrl = options.url ?? "https://flow.google.com";
  let downloadResolver: ((dl: StudioDownload) => void) | undefined;

  const triggerDownload = () => {
    const filename = options.downloadFilename ?? "output.mp4";
    const bytes =
      options.downloadBytes ??
      Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32]);
    const dl: StudioDownload = {
      suggestedFilename: () => filename,
      path: async () => null,
      saveAs: async (dest: string) => {
        await writeFile(dest, bytes);
      },
    };
    downloadResolver?.(dl);
  };

  return {
    url: () => currentUrl,
    goto: async (url: string) => {
      currentUrl = url;
      if (options.needsHuman) throw options.needsHuman;
    },
    evaluate: async <T>(expression: string): Promise<T> => {
      if (expression.includes("captchaFrame")) {
        const parsed = new URL(currentUrl);
        return {
          href: currentUrl,
          origin: parsed.origin,
          hostname: parsed.hostname,
          path: parsed.pathname,
          captchaFrame: false,
          challengeText: false,
          verificationField: false,
          loginGate: false,
          quotaWall: false,
          accessWall: false,
        } as T;
      }
      if (expression.includes("model-response")) {
        return {
          text: options.responseText ?? "Deep Think answer.",
          citations: [{ title: "Google AI", url: "https://ai.google.dev" }],
        } as T;
      }
      if (
        options.usageText !== undefined &&
        expression.includes("document.querySelector('main')")
      ) {
        return options.usageText as T;
      }
      return "" as T;
    },
    locator: (selector: string) => {
      if (selector.includes('input[type="file"]')) {
        return makeButtonLocator(true);
      }
      return makeButtonLocator(false);
    },
    getByRole: (role, opts) => {
      const nameStr = opts?.name instanceof RegExp ? opts.name.source : String(opts?.name ?? "");
      if (role === "progressbar") return makeButtonLocator(false);
      if (role === "button" && /stop/i.test(nameStr)) return makeButtonLocator(false);
      if (role === "button" && /start research/i.test(nameStr)) return makeButtonLocator(false);
      if (role === "button" && /approve plan|generate track/i.test(nameStr))
        return makeButtonLocator(false);
      if (role === "button" && /download/i.test(nameStr)) {
        return makeButtonLocator(true, triggerDownload);
      }
      if (role === "button" && /upscale/i.test(nameStr)) return makeButtonLocator(false);
      if (role === "region" && /plan/i.test(nameStr)) {
        const loc = makeButtonLocator(true);
        loc.textContent = async () => "0:00 Intro - 0:30 Chorus";
        return loc;
      }
      return makeButtonLocator(true);
    },
    getByLabel: () => makeButtonLocator(false),
    getByPlaceholder: () => makeButtonLocator(false),
    getByText: () => makeButtonLocator(false),
    waitForEvent: async () =>
      new Promise<StudioDownload>((resolve) => {
        downloadResolver = resolve;
      }),
    close: async () => undefined,
  };
}

function createFakeBrowserManager(pageFactory: () => StudioPage) {
  const closeFn = vi.fn(async () => undefined);
  const openSession = vi.fn(async () => {
    const page = pageFactory();
    return new StudioBrowserSession(
      page,
      {
        mode: "persistent",
        visibility: "hidden",
        allowDesktop: false,
        browserDownloadsEnabled: true,
      },
      async () => undefined,
    );
  });
  const manager = {
    openSession,
    close: closeFn,
  } as unknown as StudioBrowserManager;
  return { manager, openSession, closeFn };
}

describe("StudioService", () => {
  it("reports settings, live status, and full Google AI Ultra capability catalog", async () => {
    const dataDir = await makeTempDir("studio-svc-status-");
    const profiles = createFakeProfiles({ dir: dataDir, browserDownloads: true, hasProfile: true });
    const service = new StudioService({
      dataDir,
      profiles,
      loadPlaywright: vi.fn(),
      findFfmpeg: async () => "/usr/bin/ffmpeg",
      findFfprobe: async () => "/usr/bin/ffprobe",
      env: { GEMINI_API_KEY: "test-key" },
    });

    const settings = await service.getSettings();
    expect(settings.enabled).toBe(true);
    expect(settings.tier).toBe("google_ai_ultra");

    const updated = await service.updateSettings({
      profileId: PROFILE_ID,
      budget: { maxCreditsPerJob: 80, maxCreditsPerDay: 500 },
    });
    expect(updated.profileId).toBe(PROFILE_ID);
    expect(updated.budget.maxCreditsPerJob).toBe(80);

    const status = await service.getStatus();
    expect(status.browserDownloadsEnabled).toBe(true);
    expect(status.profile).toEqual({
      id: PROFILE_ID,
      name: "Google Ultra",
      kind: "persistent",
      agents: true,
    });
    expect(status.geminiApiKeyConfigured).toBe(true);
    expect(status.ffmpegAvailable).toBe(true);
    expect(status.ffmpegPath).toBe("/usr/bin/ffmpeg");
    expect(status.surfaces.every((s) => s.available)).toBe(true);

    const caps = await service.getCapabilities();
    expect(caps.tier).toBe("google_ai_ultra");
    expect(caps.tierSummary.fourKUpscale).toBe(true);
    expect(caps.tierSummary.veoLiteDiscountPercent).toBe(50);
    expect(caps.surfaces).toHaveLength(GOOGLE_ULTRA_CATALOG.length);
    expect(caps.rules).toEqual(GOOGLE_ULTRA_OPERATIONAL_RULES);
  });

  it("enforces settings.enabled, surface flags, tier restrictions, budget caps, and workspace containment", async () => {
    const dataDir = await makeTempDir("studio-svc-gates-");
    const workspace = await makeTempDir("studio-ws-gates-");
    const { manager } = createFakeBrowserManager(() => createFakeStudioPage());
    const service = new StudioService({
      dataDir,
      profiles: createFakeProfiles({ dir: dataDir }),
      browserManager: manager,
      findFfmpeg: async () => undefined,
      env: {},
    });

    // Reject path escape before creating any job.
    await expect(
      service.runFlowVideo(workspace, {
        prompt: "A sunrise over Istanbul",
        outputPath: "../escape.mp4",
      }),
    ).rejects.toThrow(/outside the workspace/i);
    expect(await service.listJobs()).toHaveLength(0);

    // Reject 4K on non-Ultra tier.
    await service.updateSettings({ tier: "google_ai_pro" });
    await expect(
      service.runFlowVideo(workspace, {
        prompt: "A sunrise",
        resolution: "4k",
        outputPath: "out/video.mp4",
      }),
    ).rejects.toThrow(/Google AI Ultra/i);

    // Reject credit budget violation.
    await service.updateSettings({
      tier: "google_ai_ultra",
      budget: { maxCreditsPerJob: 5, maxCreditsPerDay: 500 },
    });
    await expect(
      service.runFlowVideo(workspace, {
        prompt: "A sunrise",
        resolution: "720p",
        durationSec: 8,
        outputPath: "out/video.mp4",
      }),
    ).rejects.toThrow(/per-job limit/i);

    // Reject disabled surface.
    await service.updateSettings({ surfaces: { "google.flow.image": false } });
    await expect(
      service.runFlowImage(workspace, {
        prompt: "Logo",
        outputPath: "out/logo.png",
      }),
    ).rejects.toThrow(/disabled/i);

    // Reject disabled Studio globally.
    await service.updateSettings({ enabled: false });
    await expect(service.runGemini(workspace, { action: "usage" })).rejects.toThrow(/disabled/i);
  });

  it("maps StudioNeedsHumanError to needs_human job status with reason and screenshot", async () => {
    const dataDir = await makeTempDir("studio-svc-human-");
    const workspace = await makeTempDir("studio-ws-human-");
    const needsHumanErr = new StudioNeedsHumanError({
      kind: "login",
      reason: "Google sign-in is required.",
      url: "https://accounts.google.com/signin",
      screenshotPath: join(dataDir, "studio", "needs-human", "gate.png"),
    });
    const { manager } = createFakeBrowserManager(() =>
      createFakeStudioPage({ needsHuman: needsHumanErr }),
    );
    const service = new StudioService({
      dataDir,
      profiles: createFakeProfiles({ dir: dataDir }),
      browserManager: manager,
      findFfmpeg: async () => undefined,
      env: {},
    });

    const outcome = await service.runGemini(
      workspace,
      { mode: "deep_think", prompt: "Prove correctness." },
      { sessionId: "sess-1", projectId: "proj-1" },
    );

    expect(outcome.status).toBe("needs_human");
    if (outcome.status !== "needs_human") throw new Error("expected needs_human");
    expect(outcome.job.status).toBe("needs_human");
    expect(outcome.job.needsHumanReason).toBe("Google sign-in is required.");
    expect(outcome.job.needsHumanScreenshot).toBe(
      join(dataDir, "studio", "needs-human", "gate.png"),
    );
    expect(outcome.needsHuman.kind).toBe("login");

    const stored = await service.getJob(outcome.job.id);
    expect(stored?.status).toBe("needs_human");
    expect(stored?.actualCredits).toBe(0);
  });

  it("runs Flow video via web browser by default and switches to Gemini API only when preferApiForMedia is enabled", async () => {
    const dataDir = await makeTempDir("studio-svc-video-");
    const workspace = await makeTempDir("studio-ws-video-");
    const { manager, openSession } = createFakeBrowserManager(() =>
      createFakeStudioPage({ downloadFilename: "clip.mp4" }),
    );
    const fakeProbe: MediaProbeResult = {
      durationSec: 5,
      width: 1280,
      height: 720,
      hasVideo: true,
      hasAudio: true,
      format: "mp4",
      sizeBytes: 12,
    };
    const fakeComposer = {
      detectFfmpeg: async () => ({
        available: true,
        ffmpegPath: "/bin/ffmpeg",
        ffprobePath: "/bin/ffprobe",
      }),
      forWorkspace: () => ({
        probeMedia: vi.fn(async () => fakeProbe),
      }),
    } as unknown as FfmpegComposer;

    const fakeFetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            done: true,
            response: {
              generateVideoResponse: {
                generatedSamples: [
                  {
                    video: {
                      mimeType: "video/mp4",
                      bytesBase64Encoded: Buffer.from("00000018667479706d703432", "hex").toString(
                        "base64",
                      ),
                    },
                  },
                ],
              },
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    );

    const service = new StudioService({
      dataDir,
      profiles: createFakeProfiles({ dir: dataDir }),
      browserManager: manager,
      composer: fakeComposer,
      env: { GEMINI_API_KEY: "test-api-key" },
      apiDeps: { fetchImpl: fakeFetch as unknown as typeof fetch, pollIntervalMs: 1 },
      surfaceDeps: { pollIntervalMs: 1 },
    });

    // Default: preferApiForMedia is false -> uses browser even though API key exists.
    const webOutcome = await service.runFlowVideo(
      workspace,
      { prompt: "Ocean waves", durationSec: 5, resolution: "360p", outputPath: "media/web.mp4" },
      { sessionId: "s-1", projectId: "p-1" },
    );
    expect(webOutcome.status).toBe("completed");
    if (webOutcome.status !== "completed") throw new Error("expected completed");
    expect(webOutcome.result.transport).toBe("web");
    expect(webOutcome.result.probe).toEqual(fakeProbe);
    expect(openSession).toHaveBeenCalledTimes(1);
    expect(fakeFetch).not.toHaveBeenCalled();

    // Opt-in preferApiForMedia -> uses generateOmniVideoApi without opening browser.
    await service.updateSettings({ api: { enabled: true, preferApiForMedia: true } });
    const apiOutcome = await service.runFlowVideo(
      workspace,
      { prompt: "Ocean waves", durationSec: 5, resolution: "720p", outputPath: "media/api.mp4" },
      { sessionId: "s-1", projectId: "p-1" },
    );
    expect(apiOutcome.status).toBe("completed");
    if (apiOutcome.status !== "completed") throw new Error("expected completed");
    expect(apiOutcome.result.transport).toBe("api");
    expect(openSession).toHaveBeenCalledTimes(1);
    expect(fakeFetch).toHaveBeenCalledTimes(1);
  });

  it("runs Gemini TTS v1beta, local FFmpeg compose, job listing, cancellation, and close", async () => {
    const dataDir = await makeTempDir("studio-svc-tts-");
    const workspace = await makeTempDir("studio-ws-tts-");
    await writeFile(join(workspace, "input.mp4"), Buffer.from("00000018667479706d703432", "hex"));

    const { manager, closeFn } = createFakeBrowserManager(() => createFakeStudioPage());
    const pcmBytes = Buffer.alloc(16, 1);
    const fakeFetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      inlineData: {
                        mimeType: "audio/L16;rate=24000",
                        data: pcmBytes.toString("base64"),
                      },
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    );
    const fakeComposer = {
      detectFfmpeg: async () => ({
        available: true,
        ffmpegPath: "/bin/ffmpeg",
        ffprobePath: "/bin/ffprobe",
      }),
      forWorkspace: () => ({
        probeMedia: vi.fn(async () => ({
          durationSec: 4,
          width: 1080,
          height: 1920,
          hasVideo: true,
          hasAudio: true,
          sizeBytes: 12,
        })),
      }),
    } as unknown as FfmpegComposer;

    const service = new StudioService({
      dataDir,
      profiles: createFakeProfiles({ dir: dataDir }),
      browserManager: manager,
      composer: fakeComposer,
      env: { GEMINI_API_KEY: "tts-key" },
      apiDeps: { fetchImpl: fakeFetch as unknown as typeof fetch },
    });

    const tts = await service.runTts(
      workspace,
      {
        script: "[positive] Welcome to Bycoda Studio!",
        outputPath: "audio/welcome.wav",
      },
      { sessionId: "s-tts", projectId: "p-1" },
    );
    expect(tts.status).toBe("completed");
    if (tts.status !== "completed") throw new Error("expected completed");
    expect(tts.result.mimeType).toBe("audio/wav");
    expect(tts.result.relativePath).toBe("audio/welcome.wav");

    const compose = await service.runCompose(
      workspace,
      { operation: "probe", inputPath: "input.mp4" },
      { sessionId: "s-tts", projectId: "p-1" },
    );
    expect(compose.status).toBe("completed");
    if (compose.status !== "completed") throw new Error("expected completed");
    expect(compose.result.operation).toBe("probe");

    const jobs = await service.listJobs({ sessionId: "s-tts" });
    expect(jobs).toHaveLength(2);

    const pendingJob = await service.store.createJob({
      sessionId: "s-tts",
      surface: "google.flow.video",
      action: "flow.video.text_to_video",
      estimatedCredits: 10,
    });
    const cancelled = await service.cancelJob(pendingJob.id);
    expect(cancelled?.status).toBe("cancelled");

    await service.close();
    expect(closeFn).toHaveBeenCalledTimes(1);
  });
});
