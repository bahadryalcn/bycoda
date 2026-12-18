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
} from "../browser/studio-browser";

export const FLOW_IMAGE_URL = "https://flow.google.com";
const DEFAULT_NAV_TIMEOUT_MS = 30_000;
const DEFAULT_ACTION_TIMEOUT_MS = 10_000;
const DEFAULT_GENERATION_TIMEOUT_MS = 180_000;
const DEFAULT_DOWNLOAD_TIMEOUT_MS = 60_000;

export type FlowImageMode = "text_to_image" | "whisk_remix" | "ingredient_create" | "upscale";
export type FlowImageAspectRatio = "1:1" | "16:9" | "9:16" | "4:5" | "3:2";
export type FlowImageResolution = "1k" | "2k" | "8k_upscale";
export type FlowImageFormat = "png" | "jpg" | "webp";

export type FlowImageInput = {
  prompt: string;
  mode?: FlowImageMode;
  aspectRatio?: FlowImageAspectRatio;
  resolution?: FlowImageResolution;
  format?: FlowImageFormat;
  transparent?: boolean;
  subjectPath?: string;
  scenePath?: string;
  stylePath?: string;
  sourceImagePath?: string;
  outputPath: string;
};

export type FlowImageResult = {
  outputPath: string;
  sizeBytes: number;
  suggestedFilename: string;
  promptUsed: string;
  mode: FlowImageMode;
  aspectRatio: FlowImageAspectRatio;
  resolution: FlowImageResolution;
  format: FlowImageFormat;
  transparent: boolean;
  upscaled: boolean;
  durationMs: number;
};

const MODE_LABELS: Record<FlowImageMode, readonly (string | RegExp)[]> = {
  text_to_image: [/text to image/i, /create image/i, /image/i],
  whisk_remix: [/whisk/i, /remix/i, /subject.*scene.*style/i],
  ingredient_create: [/create ingredient/i, /ingredient/i, /character.*asset/i],
  upscale: [/upscale/i, /enhance/i],
};

const RESOLUTION_LABELS: Record<FlowImageResolution, readonly (string | RegExp)[]> = {
  "1k": [/^1k$/i, /1024/i, /standard/i],
  "2k": [/^2k$/i, /2048/i, /high/i],
  "8k_upscale": [/8k/i, /upscale.*8k/i, /^2k$/i],
};

/** Pure helper composing a deterministic Flow Image prompt including transparency/ingredient cues. */
export function buildFlowImagePrompt(
  input: Pick<FlowImageInput, "prompt" | "mode" | "transparent">,
): string {
  const parts: string[] = [];
  const base = input.prompt.trim();
  if (base) parts.push(base);
  if (input.mode === "ingredient_create" && !/isolated|clean background|reference/i.test(base)) {
    parts.push("Clean isolated character/product reference suitable as a Flow Ingredient.");
  }
  if (input.transparent && !/transparent/i.test(base)) {
    parts.push("Transparent background (alpha channel PNG, no backdrop).");
  }
  return parts.join("\n").trim();
}

async function isDownloadReady(page: StudioPage): Promise<boolean> {
  const indicators = [
    page.getByRole("progressbar"),
    page.getByText(/generating|upscaling|rendering|in progress/i),
  ];
  for (const locator of indicators) {
    const first = locator.first();
    if ((await first.count().catch(() => 0)) > 0 && (await first.isVisible().catch(() => false))) {
      return false;
    }
  }
  const downloadCandidates = [
    page.getByRole("button", { name: /^download\b/i }),
    page.getByRole("link", { name: /^download\b/i }),
    page.getByLabel(/download image|download/i),
  ];
  for (const locator of downloadCandidates) {
    const first = locator.first();
    if ((await first.count().catch(() => 0)) > 0 && (await first.isVisible().catch(() => false))) {
      return true;
    }
  }
  return false;
}

function validateFlowImageInput(input: FlowImageInput, deps?: StudioSurfaceDeps): void {
  if (deps?.browserDownloadsEnabled === false) {
    throw new Error(
      "STUDIO_DOWNLOADS_DISABLED: Browser downloads are disabled in Bycoda settings. Enable browser downloads before generating Flow images.",
    );
  }
  if (!input.outputPath.trim()) {
    throw new Error("Flow image outputPath must be non-empty.");
  }
  const mode = input.mode ?? "text_to_image";
  if (mode !== "upscale" && mode !== "whisk_remix" && !input.prompt.trim()) {
    throw new Error("Flow image prompt must be non-empty.");
  }
  if (
    mode === "whisk_remix" &&
    !input.prompt.trim() &&
    !input.subjectPath &&
    !input.scenePath &&
    !input.stylePath
  ) {
    throw new Error(
      "Whisk remix requires a prompt or at least one reference image (subjectPath, scenePath, or stylePath).",
    );
  }
}

/**
 * Automates Google Flow Image (Nano Banana / Whisk Remix / Ingredients / 8K Upscale)
 * in the background browser and saves the downloaded image atomically to `input.outputPath`.
 */
export async function runFlowImage(
  page: StudioPage,
  input: FlowImageInput,
  deps: StudioSurfaceDeps = {},
): Promise<FlowImageResult> {
  validateFlowImageInput(input, deps);

  const startedAt = monotonicNow();
  const mode: FlowImageMode = input.mode ?? "text_to_image";
  const aspectRatio: FlowImageAspectRatio = input.aspectRatio ?? "1:1";
  const resolution: FlowImageResolution = input.resolution ?? "1k";
  const format: FlowImageFormat = input.transparent ? "png" : (input.format ?? "png");
  const transparent = Boolean(input.transparent);

  const navTimeout = deps.navigationTimeoutMs ?? DEFAULT_NAV_TIMEOUT_MS;
  const actionTimeout = deps.actionTimeoutMs ?? DEFAULT_ACTION_TIMEOUT_MS;
  const generationTimeout = deps.generationTimeoutMs ?? DEFAULT_GENERATION_TIMEOUT_MS;
  const downloadTimeout = deps.downloadTimeoutMs ?? DEFAULT_DOWNLOAD_TIMEOUT_MS;

  await withTimeout(
    page.goto(FLOW_IMAGE_URL, { waitUntil: "domcontentloaded", timeout: navTimeout }),
    navTimeout,
    "Navigate to Google Flow Image",
  );
  await assertAuthenticatedGooglePage(page, FLOW_IMAGE_URL, deps.needsHumanDir);

  await clickByRoleOrLabel(
    page,
    [
      { role: "tab", name: /^image|images$/i },
      { role: "button", name: /^create image|images$/i },
    ],
    { timeoutMs: Math.min(2_000, actionTimeout), optional: true, signal: deps.signal },
  );

  await selectOptionByLabel(
    page,
    [
      { role: "combobox", name: /mode|workflow/i },
      { role: "button", name: /mode|image mode/i },
    ],
    MODE_LABELS[mode],
    { timeoutMs: actionTimeout, optional: true, signal: deps.signal },
  );

  // Upload Whisk / upscale reference images when provided.
  if (input.subjectPath) {
    await uploadFilesToInput(page, [input.subjectPath], {
      inputSelector: 'input[type="file"][data-slot="subject"], input[type="file"]',
      triggerCandidates: [{ role: "button", name: /subject|upload subject/i }],
      timeoutMs: actionTimeout,
      signal: deps.signal,
    });
  }
  if (input.scenePath) {
    await uploadFilesToInput(page, [input.scenePath], {
      inputSelector: 'input[type="file"][data-slot="scene"], input[type="file"]',
      triggerCandidates: [{ role: "button", name: /scene|upload scene/i }],
      timeoutMs: actionTimeout,
      signal: deps.signal,
    });
  }
  if (input.stylePath) {
    await uploadFilesToInput(page, [input.stylePath], {
      inputSelector: 'input[type="file"][data-slot="style"], input[type="file"]',
      triggerCandidates: [{ role: "button", name: /style|upload style/i }],
      timeoutMs: actionTimeout,
      signal: deps.signal,
    });
  }
  if (input.sourceImagePath) {
    await uploadFilesToInput(page, [input.sourceImagePath], {
      inputSelector: 'input[type="file"][accept*="image"], input[type="file"]',
      triggerCandidates: [{ role: "button", name: /upload image|source image/i }],
      timeoutMs: actionTimeout,
      signal: deps.signal,
    });
  }

  // Open settings panel if present.
  await clickByRoleOrLabel(page, [{ role: "button", name: /settings|tune|parameters|options/i }], {
    timeoutMs: Math.min(2_000, actionTimeout),
    optional: true,
    signal: deps.signal,
  });

  await selectOptionByLabel(
    page,
    [
      { role: "combobox", name: /aspect ratio/i },
      { role: "button", name: /aspect ratio/i },
    ],
    [aspectRatio],
    { timeoutMs: actionTimeout, optional: true, signal: deps.signal },
  );

  await selectOptionByLabel(
    page,
    [
      { role: "combobox", name: /resolution|size|quality/i },
      { role: "button", name: /resolution/i },
    ],
    RESOLUTION_LABELS[resolution],
    { timeoutMs: actionTimeout, optional: true, signal: deps.signal },
  );

  await selectOptionByLabel(
    page,
    [
      { role: "combobox", name: /format|file type/i },
      { role: "button", name: /format/i },
    ],
    [new RegExp(`^${format}$`, "i"), format.toUpperCase()],
    { timeoutMs: actionTimeout, optional: true, signal: deps.signal },
  );

  if (transparent) {
    await clickByRoleOrLabel(
      page,
      [
        { role: "switch", name: /transparent/i },
        { role: "checkbox", name: /transparent/i },
        { role: "button", name: /transparent/i },
      ],
      { timeoutMs: Math.min(2_000, actionTimeout), optional: true, signal: deps.signal },
    );
  }

  const promptUsed = buildFlowImagePrompt(input);
  if (promptUsed) {
    await fillPromptBox(page, promptUsed, {
      labels: [/prompt/i, /describe your image/i, /image prompt/i, /describe/i],
      placeholders: [/describe/i, /prompt/i],
      timeoutMs: actionTimeout,
      signal: deps.signal,
    });
  }

  await clickByRoleOrLabel(
    page,
    [
      { role: "button", name: /^generate\b/i },
      { role: "button", name: /^create\b/i },
      { role: "button", name: /^upscale\b/i },
      { role: "button", name: /^remix\b/i },
    ],
    { timeoutMs: actionTimeout, signal: deps.signal },
  );

  await waitForGenerationComplete(page, {
    surfaceUrl: FLOW_IMAGE_URL,
    needsHumanDir: deps.needsHumanDir,
    timeoutMs: generationTimeout,
    pollIntervalMs: deps.pollIntervalMs,
    label: "Google Flow image generation",
    signal: deps.signal,
    isReady: isDownloadReady,
  });

  let upscaled = mode === "upscale";
  if (resolution === "8k_upscale") {
    const triggeredUpscale = await clickByRoleOrLabel(
      page,
      [
        { role: "button", name: /upscale.*8k|8k upscale|^8k$/i },
        { role: "menuitem", name: /8k/i },
        { role: "button", name: /^upscale$/i },
      ],
      { timeoutMs: Math.min(2_000, actionTimeout), optional: true, signal: deps.signal },
    );
    if (triggeredUpscale) {
      await waitForGenerationComplete(page, {
        surfaceUrl: FLOW_IMAGE_URL,
        needsHumanDir: deps.needsHumanDir,
        timeoutMs: generationTimeout,
        pollIntervalMs: deps.pollIntervalMs,
        label: "Google Flow 8K image upscale",
        signal: deps.signal,
        isReady: isDownloadReady,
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
          { role: "button", name: new RegExp(`download.*${format}|^download$`, "i") },
          { role: "button", name: /download image|^download\b/i },
          { role: "link", name: /^download\b/i },
        ],
        { timeoutMs: actionTimeout, signal: deps.signal },
      );
    },
    {
      destinationPath: input.outputPath,
      allowedExtensions: [".png", ".jpg", ".jpeg", ".webp"],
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
    aspectRatio,
    resolution,
    format,
    transparent,
    upscaled,
    durationMs: Math.round(elapsedSince(startedAt)),
  };
}
