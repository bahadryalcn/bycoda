import { elapsedSince, monotonicNow } from "../../../src/shared/lib/time/timestamps";
import { withTimeout } from "../../../src/shared/lib/withTimeout";
import {
  assertAuthenticatedGooglePage,
  clickByRoleOrLabel,
  fillPromptBox,
  selectOptionByLabel,
  uploadFilesToInput,
  waitForDownload,
  waitForGenerationComplete,
  type StudioPage,
  type StudioSurfaceDeps,
  type StudioUiTarget,
} from "../browser/studio-browser";

export const FLOW_VIDEO_URL = "https://flow.google.com";
const DEFAULT_NAV_TIMEOUT_MS = 30_000;
const DEFAULT_ACTION_TIMEOUT_MS = 10_000;
const DEFAULT_GENERATION_TIMEOUT_MS = 300_000;
const DEFAULT_DOWNLOAD_TIMEOUT_MS = 120_000;

export type FlowVideoMode =
  | "text_to_video"
  | "frames_to_video"
  | "ingredients_to_video"
  | "video_to_video"
  | "extend";

export type FlowVideoEngine = "omni_flash_1_2" | "veo_3_1_lite";
export type FlowVideoAspectRatio = "16:9" | "9:16";
export type FlowVideoResolution = "360p" | "720p" | "1080p" | "4k";

export type FlowVideoIngredient = {
  label: string;
  path: string;
};

export type FlowVideoDialogueLine =
  | string
  | {
      speaker?: string;
      line: string;
    };

export type FlowVideoInput = {
  prompt: string;
  mode?: FlowVideoMode;
  engine?: FlowVideoEngine;
  aspectRatio?: FlowVideoAspectRatio;
  durationSec?: number;
  resolution?: FlowVideoResolution;
  ingredients?: readonly FlowVideoIngredient[];
  firstFramePath?: string;
  lastFramePath?: string;
  sourceVideoPath?: string;
  cameraMotion?: string;
  nativeAudio?: boolean;
  dialogue?: readonly FlowVideoDialogueLine[];
  outputPath: string;
};

export type FlowVideoResult = {
  outputPath: string;
  sizeBytes: number;
  suggestedFilename: string;
  promptUsed: string;
  mode: FlowVideoMode;
  engine: FlowVideoEngine;
  aspectRatio: FlowVideoAspectRatio;
  resolution: FlowVideoResolution;
  durationSec?: number;
  upscaled: boolean;
  durationMs: number;
};

const MODE_LABELS: Record<FlowVideoMode, readonly (string | RegExp)[]> = {
  text_to_video: [/text to video/i, /text-to-video/i],
  frames_to_video: [/frames to video/i, /frames-to-video/i, /start.*end frame/i],
  ingredients_to_video: [/ingredients to video/i, /ingredients-to-video/i, /ingredients/i],
  video_to_video: [/video to video/i, /video-to-video/i, /edit video/i],
  extend: [/extend/i, /omni extend/i],
};

const ENGINE_LABELS: Record<FlowVideoEngine, readonly (string | RegExp)[]> = {
  omni_flash_1_2: [/omni flash 1\.2/i, /gemini omni/i, /omni flash/i],
  veo_3_1_lite: [/veo 3\.1 lite/i, /veo.*lite/i],
};

function normalizeMentionLabel(raw: string): string {
  const cleaned = raw.trim().replace(/^@+/, "").replace(/\s+/g, "_");
  return cleaned ? `@${cleaned}` : "";
}

function formatDialogueLine(entry: FlowVideoDialogueLine): string {
  const speaker = typeof entry === "string" ? undefined : entry.speaker?.trim();
  const rawLine = (typeof entry === "string" ? entry : entry.line).trim();
  if (!rawLine) return "";
  const quoted =
    (rawLine.startsWith('"') && rawLine.endsWith('"')) ||
    (rawLine.startsWith("“") && rawLine.endsWith("”"))
      ? rawLine
      : `"${rawLine.replaceAll('"', '\\"')}"`;
  return speaker ? `${speaker} says: ${quoted}` : quoted;
}

/**
 * Pure helper composing a deterministic Google Flow video prompt with
 * `@ingredient` references, camera motion cues, and quoted native lip-sync dialogue.
 */
export function buildFlowVideoPrompt(
  input: Pick<
    FlowVideoInput,
    "prompt" | "ingredients" | "cameraMotion" | "nativeAudio" | "dialogue"
  >,
): string {
  const sections: string[] = [];
  const basePrompt = input.prompt.trim();
  if (basePrompt) sections.push(basePrompt);

  if (input.ingredients && input.ingredients.length > 0) {
    const mentions = input.ingredients
      .map((item) => normalizeMentionLabel(item.label))
      .filter(Boolean);
    const missingMentions = mentions.filter(
      (mention) => !basePrompt.toLowerCase().includes(mention.toLowerCase()),
    );
    if (missingMentions.length > 0) {
      sections.push(`Ingredients: ${missingMentions.join(", ")}`);
    }
  }

  const camera = input.cameraMotion?.trim();
  if (camera) {
    sections.push(`Camera motion: ${camera}.`);
  }

  if (input.dialogue && input.dialogue.length > 0 && input.nativeAudio !== false) {
    const lines = input.dialogue.map(formatDialogueLine).filter(Boolean);
    if (lines.length > 0) {
      sections.push(`Dialogue: ${lines.join(" ")}`);
    }
  }

  if (input.nativeAudio === false) {
    sections.push("Audio: silent, no dialogue or background sound.");
  }

  return sections.join("\n").trim();
}

async function isDownloadButtonVisible(page: StudioPage): Promise<boolean> {
  const candidates = [
    page.getByRole("button", { name: /^download\b/i }),
    page.getByRole("link", { name: /^download\b/i }),
    page.getByLabel(/download.*video|download mp4|download/i),
  ];
  for (const locator of candidates) {
    const first = locator.first();
    if ((await first.count().catch(() => 0)) > 0 && (await first.isVisible().catch(() => false))) {
      return true;
    }
  }
  return false;
}

async function isGeneratingIndicatorVisible(page: StudioPage): Promise<boolean> {
  const indicators = [
    page.getByRole("progressbar"),
    page.getByText(/generating|rendering|upscaling|in progress|queued/i),
  ];
  for (const locator of indicators) {
    const first = locator.first();
    if ((await first.count().catch(() => 0)) > 0 && (await first.isVisible().catch(() => false))) {
      return true;
    }
  }
  return false;
}

function validateFlowVideoInput(input: FlowVideoInput, deps?: StudioSurfaceDeps): void {
  if (deps?.browserDownloadsEnabled === false) {
    throw new Error(
      "STUDIO_DOWNLOADS_DISABLED: Browser downloads are disabled in Bycoda settings. Enable browser downloads before generating Flow videos.",
    );
  }
  if (!input.prompt.trim()) {
    throw new Error("Flow video prompt must be non-empty.");
  }
  if (!input.outputPath.trim()) {
    throw new Error("Flow video outputPath must be non-empty.");
  }
  if (input.ingredients && input.ingredients.length > 5) {
    throw new Error("Google Flow supports at most 5 reference ingredients per video clip.");
  }
  if (input.durationSec !== undefined) {
    const engine = input.engine ?? "omni_flash_1_2";
    const mode = input.mode ?? "text_to_video";
    if (engine === "veo_3_1_lite" && ![4, 6, 8].includes(input.durationSec)) {
      throw new Error("Veo 3.1 Lite durationSec must be 4, 6, or 8 seconds.");
    }
    if (mode === "extend" && (input.durationSec < 3 || input.durationSec > 10)) {
      throw new Error("Google Flow extend durationSec must be between 3 and 10 seconds.");
    }
    if (engine === "omni_flash_1_2" && (input.durationSec < 3 || input.durationSec > 15)) {
      throw new Error("Omni Flash 1.2 durationSec must be between 3 and 15 seconds.");
    }
  }
}

/**
 * Automates Google Flow Video (Omni Flash 1.2 / Veo 3.1 Lite) in the background browser,
 * optionally upscaling to 1080p/4K and saving the resulting MP4 atomically to `input.outputPath`.
 */
export async function runFlowVideo(
  page: StudioPage,
  input: FlowVideoInput,
  deps: StudioSurfaceDeps = {},
): Promise<FlowVideoResult> {
  validateFlowVideoInput(input, deps);

  const startedAt = monotonicNow();
  const mode: FlowVideoMode = input.mode ?? "text_to_video";
  const engine: FlowVideoEngine = input.engine ?? "omni_flash_1_2";
  const aspectRatio: FlowVideoAspectRatio = input.aspectRatio ?? "16:9";
  const resolution: FlowVideoResolution = input.resolution ?? "720p";
  const navTimeout = deps.navigationTimeoutMs ?? DEFAULT_NAV_TIMEOUT_MS;
  const actionTimeout = deps.actionTimeoutMs ?? DEFAULT_ACTION_TIMEOUT_MS;
  const generationTimeout = deps.generationTimeoutMs ?? DEFAULT_GENERATION_TIMEOUT_MS;
  const downloadTimeout = deps.downloadTimeoutMs ?? DEFAULT_DOWNLOAD_TIMEOUT_MS;

  await withTimeout(
    page.goto(FLOW_VIDEO_URL, { waitUntil: "domcontentloaded", timeout: navTimeout }),
    navTimeout,
    "Navigate to Google Flow Video",
  );
  await assertAuthenticatedGooglePage(page, FLOW_VIDEO_URL, deps.needsHumanDir);

  // Switch into Video mode when Flow opens on a hub screen.
  await clickByRoleOrLabel(
    page,
    [
      { role: "tab", name: /^video$/i },
      { role: "button", name: /^new project|create video$/i },
    ],
    {
      timeoutMs: Math.min(2_000, actionTimeout),
      optional: true,
      signal: deps.signal,
    },
  );

  // Select generation mode.
  await selectOptionByLabel(
    page,
    [
      { role: "combobox", name: /mode|workflow/i },
      { role: "button", name: /mode|text to video/i },
    ],
    MODE_LABELS[mode],
    { timeoutMs: actionTimeout, optional: true, signal: deps.signal },
  );

  // Open Flow settings panel if present.
  await clickByRoleOrLabel(page, [{ role: "button", name: /settings|tune|parameters|options/i }], {
    timeoutMs: Math.min(2_000, actionTimeout),
    optional: true,
    signal: deps.signal,
  });

  // Select engine/model.
  await selectOptionByLabel(
    page,
    [
      { role: "combobox", name: /model|engine/i },
      { role: "button", name: /model|omni|veo/i },
    ],
    ENGINE_LABELS[engine],
    { timeoutMs: actionTimeout, optional: true, signal: deps.signal },
  );

  // Select aspect ratio.
  await selectOptionByLabel(
    page,
    [
      { role: "combobox", name: /aspect ratio/i },
      { role: "button", name: /aspect ratio/i },
    ],
    [
      aspectRatio,
      aspectRatio === "9:16" ? /portrait|vertical|9:16/i : /landscape|widescreen|16:9/i,
    ],
    { timeoutMs: actionTimeout, optional: true, signal: deps.signal },
  );

  // Select duration if requested.
  if (input.durationSec !== undefined) {
    const durRegex = new RegExp(`^${input.durationSec}\\s*s(?:ec)?$`, "i");
    await selectOptionByLabel(
      page,
      [
        { role: "combobox", name: /duration|length/i },
        { role: "button", name: /duration|length/i },
      ],
      [durRegex, `${input.durationSec}s`],
      { timeoutMs: actionTimeout, optional: true, signal: deps.signal },
    );
  }

  // Select base generation resolution (1080p/4K start from 720p when direct option is absent).
  const initialResolution = resolution === "360p" ? "360p" : "720p";
  await selectOptionByLabel(
    page,
    [
      { role: "combobox", name: /resolution|quality/i },
      { role: "button", name: /resolution|quality/i },
    ],
    [new RegExp(`^${resolution}$`, "i"), new RegExp(`^${initialResolution}$`, "i")],
    { timeoutMs: actionTimeout, optional: true, signal: deps.signal },
  );

  // Upload media inputs according to mode.
  if (input.ingredients && input.ingredients.length > 0) {
    await uploadFilesToInput(
      page,
      input.ingredients.map((item) => item.path),
      {
        triggerCandidates: [
          { role: "button", name: /add ingredient|upload ingredient|add reference/i },
        ],
        timeoutMs: actionTimeout,
        signal: deps.signal,
      },
    );
  }
  if (input.firstFramePath) {
    await uploadFilesToInput(page, [input.firstFramePath], {
      inputSelector: 'input[type="file"][data-role="first-frame"], input[type="file"]',
      triggerCandidates: [{ role: "button", name: /first frame|start frame|upload frame/i }],
      timeoutMs: actionTimeout,
      signal: deps.signal,
    });
  }
  if (input.lastFramePath) {
    await uploadFilesToInput(page, [input.lastFramePath], {
      inputSelector: 'input[type="file"][data-role="last-frame"], input[type="file"]',
      triggerCandidates: [{ role: "button", name: /last frame|end frame/i }],
      timeoutMs: actionTimeout,
      signal: deps.signal,
    });
  }
  if (input.sourceVideoPath) {
    await uploadFilesToInput(page, [input.sourceVideoPath], {
      inputSelector: 'input[type="file"][accept*="video"], input[type="file"]',
      triggerCandidates: [{ role: "button", name: /upload video|source video|add clip/i }],
      timeoutMs: actionTimeout,
      signal: deps.signal,
    });
  }

  const promptUsed = buildFlowVideoPrompt(input);
  await fillPromptBox(page, promptUsed, {
    labels: [/prompt/i, /describe your video/i, /video prompt/i, /describe/i],
    placeholders: [/describe/i, /prompt/i, /scene/i],
    timeoutMs: actionTimeout,
    signal: deps.signal,
  });

  await clickByRoleOrLabel(
    page,
    [
      { role: "button", name: /^generate\b/i },
      { role: "button", name: /^create\b/i },
      { role: "button", name: /generate video/i },
    ],
    { timeoutMs: actionTimeout, signal: deps.signal },
  );

  await waitForGenerationComplete(page, {
    surfaceUrl: FLOW_VIDEO_URL,
    needsHumanDir: deps.needsHumanDir,
    timeoutMs: generationTimeout,
    pollIntervalMs: deps.pollIntervalMs,
    label: "Google Flow video generation",
    signal: deps.signal,
    isReady: async (currentPage) => {
      if (await isGeneratingIndicatorVisible(currentPage)) return false;
      return (await isDownloadButtonVisible(currentPage)) ? true : false;
    },
  });

  let upscaled = false;
  if (resolution === "4k" || resolution === "1080p") {
    const upscaleTargets: StudioUiTarget[] =
      resolution === "4k"
        ? [
            { role: "button", name: /upscale.*4k|4k upscale|^4k$/i },
            { role: "menuitem", name: /4k/i },
            { role: "button", name: /^upscale$/i },
          ]
        : [
            { role: "button", name: /upscale.*1080p|1080p upscale|^1080p$/i },
            { role: "menuitem", name: /1080p/i },
            { role: "button", name: /^upscale$/i },
          ];
    const triggeredUpscale = await clickByRoleOrLabel(page, upscaleTargets, {
      timeoutMs: Math.min(2_000, actionTimeout),
      optional: true,
      signal: deps.signal,
    });
    if (triggeredUpscale) {
      await waitForGenerationComplete(page, {
        surfaceUrl: FLOW_VIDEO_URL,
        needsHumanDir: deps.needsHumanDir,
        timeoutMs: generationTimeout,
        pollIntervalMs: deps.pollIntervalMs,
        label: `Google Flow ${resolution} upscale`,
        signal: deps.signal,
        isReady: async (currentPage) => {
          if (await isGeneratingIndicatorVisible(currentPage)) return false;
          return (await isDownloadButtonVisible(currentPage)) ? true : false;
        },
      });
      upscaled = true;
    }
  }

  const downloaded = await waitForDownload(
    page,
    async () => {
      await clickByRoleOrLabel(
        page,
        [
          { role: "button", name: /download.*mp4|download video|^download$/i },
          { role: "link", name: /^download\b/i },
          { role: "menuitem", name: /mp4|download/i },
        ],
        { timeoutMs: actionTimeout, signal: deps.signal },
      );
    },
    {
      destinationPath: input.outputPath,
      allowedExtensions: [".mp4", ".mov"],
      timeoutMs: downloadTimeout,
      overwrite: deps.overwriteOutput,
      browserDownloadsEnabled: deps.browserDownloadsEnabled,
    },
  );

  return {
    outputPath: downloaded.path,
    sizeBytes: downloaded.sizeBytes,
    suggestedFilename: downloaded.suggestedFilename,
    promptUsed,
    mode,
    engine,
    aspectRatio,
    resolution,
    durationSec: input.durationSec,
    upscaled,
    durationMs: Math.round(elapsedSince(startedAt)),
  };
}
