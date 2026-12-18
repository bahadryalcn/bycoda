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

export const FLOW_MUSIC_URL = "https://flow.google.com";
const DEFAULT_NAV_TIMEOUT_MS = 30_000;
const DEFAULT_ACTION_TIMEOUT_MS = 10_000;
const DEFAULT_GENERATION_TIMEOUT_MS = 300_000;
const DEFAULT_DOWNLOAD_TIMEOUT_MS = 120_000;

export type FlowMusicEngine = "lyria_4" | "lyria_3_5" | "lyria_3_clip";
export type FlowMusicMode =
  | "plan_only"
  | "plan_and_generate"
  | "generate_from_plan"
  | "inpaint_section"
  | "swap_stem"
  | "genre_flip"
  | "translate_lyrics"
  | "audio_reference";
export type FlowMusicVocalMode = "vocals" | "instrumental";
export type FlowMusicFormat = "wav" | "mp3";

export type FlowMusicInput = {
  prompt: string;
  engine?: FlowMusicEngine;
  mode?: FlowMusicMode;
  durationSec?: number;
  vocalMode?: FlowMusicVocalMode;
  genre?: string;
  mood?: string;
  bpm?: number;
  key?: string;
  lyrics?: string;
  songPlan?: string;
  negativePrompt?: string;
  seed?: number;
  referenceAudioPath?: string;
  targetSection?: string;
  targetStem?: string;
  targetLanguage?: string;
  format?: FlowMusicFormat;
  outputPath?: string;
};

export type FlowMusicResult = {
  mode: FlowMusicMode;
  engine: FlowMusicEngine;
  promptUsed: string;
  songPlan?: string;
  outputPath?: string;
  sizeBytes?: number;
  suggestedFilename?: string;
  format: FlowMusicFormat;
  durationMs: number;
};

const ENGINE_LABELS: Record<FlowMusicEngine, readonly (string | RegExp)[]> = {
  lyria_4: [/lyria 4/i, /lyria.*pro/i],
  lyria_3_5: [/lyria 3\.5/i],
  lyria_3_clip: [/lyria 3 clip/i, /lyria 3/i],
};

const MODE_LABELS: Record<FlowMusicMode, readonly (string | RegExp)[]> = {
  plan_only: [/plan only|song plan|plan first/i],
  plan_and_generate: [/plan.*generate|co-production|new track/i],
  generate_from_plan: [/from plan|generate from plan/i],
  inpaint_section: [/inpaint|edit section|section edit/i],
  swap_stem: [/swap stem|stem swap|replace stem/i],
  genre_flip: [/genre flip|change genre/i],
  translate_lyrics: [/translate lyrics|translate vocal/i],
  audio_reference: [/audio reference|hum reference|reference audio/i],
};

/**
 * Pure helper composing a deterministic Lyria / Flow Music prompt with
 * mode directives, tempo/key/vocal controls, exclusions, lyrics, and song plan.
 */
export function buildFlowMusicPrompt(input: FlowMusicInput): string {
  const lines: string[] = [];
  const mode: FlowMusicMode = input.mode ?? "plan_and_generate";

  switch (mode) {
    case "plan_only":
      lines.push("Mode: Create a timestamped song plan only (do not render audio yet).");
      break;
    case "inpaint_section":
      lines.push(
        `Mode: Inpaint section${input.targetSection ? ` (${input.targetSection.trim()})` : ""}.`,
      );
      break;
    case "swap_stem":
      lines.push(`Mode: Swap stem${input.targetStem ? ` (${input.targetStem.trim()})` : ""}.`);
      break;
    case "genre_flip":
      lines.push(`Mode: Genre flip${input.genre ? ` to ${input.genre.trim()}` : ""}.`);
      break;
    case "translate_lyrics":
      lines.push(
        `Mode: Translate vocals and lyrics${input.targetLanguage ? ` into ${input.targetLanguage.trim()}` : ""}.`,
      );
      break;
    case "audio_reference":
      lines.push("Mode: Follow the uploaded audio reference.");
      break;
    case "generate_from_plan":
      lines.push("Mode: Generate 48 kHz studio track from the song plan below.");
      break;
    case "plan_and_generate":
      break;
  }

  const base = input.prompt.trim();
  if (base) lines.push(base);

  const meta: string[] = [];
  if (input.genre?.trim()) meta.push(`Genre: ${input.genre.trim()}`);
  if (input.mood?.trim()) meta.push(`Mood: ${input.mood.trim()}`);
  if (input.bpm !== undefined) meta.push(`BPM: ${Math.round(input.bpm)}`);
  if (input.key?.trim()) meta.push(`Key: ${input.key.trim()}`);
  if (input.vocalMode) meta.push(`Vocals: ${input.vocalMode}`);
  if (input.durationSec !== undefined) meta.push(`Duration: ${Math.round(input.durationSec)}s`);
  if (input.seed !== undefined) meta.push(`Seed: ${Math.round(input.seed)}`);
  if (meta.length > 0) lines.push(meta.join(" | "));

  if (input.negativePrompt?.trim()) {
    lines.push(`Exclude: ${input.negativePrompt.trim()}`);
  }
  if (input.songPlan?.trim()) {
    lines.push(`Song Plan:\n${input.songPlan.trim()}`);
  }
  if (input.lyrics?.trim()) {
    lines.push(`Lyrics:\n${input.lyrics.trim()}`);
  }

  return lines.join("\n").trim();
}

async function extractSongPlan(page: StudioPage): Promise<string | undefined> {
  const selectors = [
    page.getByRole("region", { name: /song plan|track plan|plan/i }),
    page.locator('[data-testid="song-plan"], [data-song-plan], [aria-label*="Song plan" i]'),
    page.getByRole("article", { name: /plan/i }),
  ];
  for (const locator of selectors) {
    const first = locator.first();
    if ((await first.count().catch(() => 0)) > 0 && (await first.isVisible().catch(() => false))) {
      const text = (await first.textContent().catch(() => null))?.trim();
      if (text) return text;
    }
  }
  return undefined;
}

async function isAudioDownloadVisible(page: StudioPage): Promise<boolean> {
  const progress = [
    page.getByRole("progressbar"),
    page.getByText(/generating|composing|mastering|rendering|in progress/i),
  ];
  for (const locator of progress) {
    const first = locator.first();
    if ((await first.count().catch(() => 0)) > 0 && (await first.isVisible().catch(() => false))) {
      return false;
    }
  }
  const buttons = [
    page.getByRole("button", { name: /download.*wav|download.*mp3|download audio|^download\b/i }),
    page.getByRole("link", { name: /^download\b/i }),
    page.getByLabel(/download audio|download track|download/i),
  ];
  for (const locator of buttons) {
    const first = locator.first();
    if ((await first.count().catch(() => 0)) > 0 && (await first.isVisible().catch(() => false))) {
      return true;
    }
  }
  return false;
}

async function isApprovePlanButtonVisible(page: StudioPage): Promise<boolean> {
  const buttons = [
    page.getByRole("button", { name: /generate track|generate audio|approve plan|render track/i }),
  ];
  for (const locator of buttons) {
    const first = locator.first();
    if ((await first.count().catch(() => 0)) > 0 && (await first.isVisible().catch(() => false))) {
      return true;
    }
  }
  return false;
}

function validateFlowMusicInput(input: FlowMusicInput, deps?: StudioSurfaceDeps): void {
  const mode: FlowMusicMode = input.mode ?? "plan_and_generate";
  if (mode !== "plan_only" && deps?.browserDownloadsEnabled === false) {
    throw new Error(
      "STUDIO_DOWNLOADS_DISABLED: Browser downloads are disabled in Bycoda settings. Enable browser downloads before generating Flow music tracks.",
    );
  }
  if (!input.prompt.trim() && !input.songPlan?.trim()) {
    throw new Error("Flow music requires a non-empty prompt or songPlan.");
  }
  if (mode !== "plan_only" && !input.outputPath?.trim()) {
    throw new Error("Flow music requires outputPath unless mode is 'plan_only'.");
  }
  if (input.durationSec !== undefined && (input.durationSec < 30 || input.durationSec > 300)) {
    throw new Error("Flow music durationSec must be between 30 and 300 seconds.");
  }
  if (input.bpm !== undefined && (input.bpm < 40 || input.bpm > 220)) {
    throw new Error("Flow music bpm must be between 40 and 220.");
  }
}

/**
 * Automates Google Flow Music (Lyria 4 / Lyria 3.5 / Lyria 3 Clip) with Plan-First extraction
 * and 48 kHz WAV/MP3 capture.
 */
export async function runFlowMusic(
  page: StudioPage,
  input: FlowMusicInput,
  deps: StudioSurfaceDeps = {},
): Promise<FlowMusicResult> {
  validateFlowMusicInput(input, deps);

  const startedAt = monotonicNow();
  const engine: FlowMusicEngine = input.engine ?? "lyria_4";
  const mode: FlowMusicMode = input.mode ?? "plan_and_generate";
  const format: FlowMusicFormat = input.format ?? "wav";
  const navTimeout = deps.navigationTimeoutMs ?? DEFAULT_NAV_TIMEOUT_MS;
  const actionTimeout = deps.actionTimeoutMs ?? DEFAULT_ACTION_TIMEOUT_MS;
  const generationTimeout = deps.generationTimeoutMs ?? DEFAULT_GENERATION_TIMEOUT_MS;
  const downloadTimeout = deps.downloadTimeoutMs ?? DEFAULT_DOWNLOAD_TIMEOUT_MS;

  await withTimeout(
    page.goto(FLOW_MUSIC_URL, { waitUntil: "domcontentloaded", timeout: navTimeout }),
    navTimeout,
    "Navigate to Google Flow Music",
  );
  await assertAuthenticatedGooglePage(page, FLOW_MUSIC_URL, deps.needsHumanDir);

  // Switch into Music studio tab when present.
  await clickByRoleOrLabel(
    page,
    [
      { role: "tab", name: /^music$/i },
      { role: "button", name: /^music|create music$/i },
    ],
    { timeoutMs: Math.min(2_000, actionTimeout), optional: true, signal: deps.signal },
  );

  // Select engine and mode when controls are visible.
  await selectOptionByLabel(
    page,
    [
      { role: "combobox", name: /model|engine/i },
      { role: "button", name: /lyria|model/i },
    ],
    ENGINE_LABELS[engine],
    { timeoutMs: actionTimeout, optional: true, signal: deps.signal },
  );

  await selectOptionByLabel(
    page,
    [
      { role: "combobox", name: /mode|workflow/i },
      { role: "button", name: /mode/i },
    ],
    MODE_LABELS[mode],
    { timeoutMs: actionTimeout, optional: true, signal: deps.signal },
  );

  if (input.vocalMode) {
    await selectOptionByLabel(
      page,
      [
        { role: "combobox", name: /vocal/i },
        { role: "button", name: /vocal/i },
      ],
      [input.vocalMode === "instrumental" ? /instrumental/i : /^vocals$/i],
      { timeoutMs: actionTimeout, optional: true, signal: deps.signal },
    );
  }

  if (input.referenceAudioPath) {
    await uploadFilesToInput(page, [input.referenceAudioPath], {
      inputSelector: 'input[type="file"][accept*="audio"], input[type="file"]',
      triggerCandidates: [{ role: "button", name: /reference audio|upload audio|add audio/i }],
      timeoutMs: actionTimeout,
      signal: deps.signal,
    });
  }

  const promptUsed = buildFlowMusicPrompt(input);
  await fillPromptBox(page, promptUsed, {
    labels: [/music prompt/i, /describe.*song|describe.*track|prompt/i, /describe/i],
    placeholders: [/describe.*music|describe.*song|prompt/i],
    timeoutMs: actionTimeout,
    signal: deps.signal,
  });

  if (mode === "plan_only") {
    await clickByRoleOrLabel(
      page,
      [
        { role: "button", name: /create plan|generate plan|^plan$/i },
        { role: "button", name: /^generate\b/i },
      ],
      { timeoutMs: actionTimeout, signal: deps.signal },
    );

    const songPlan = await waitForGenerationComplete(page, {
      surfaceUrl: FLOW_MUSIC_URL,
      needsHumanDir: deps.needsHumanDir,
      timeoutMs: generationTimeout,
      pollIntervalMs: deps.pollIntervalMs,
      label: "Google Flow Music song plan",
      signal: deps.signal,
      isReady: async (currentPage) => (await extractSongPlan(currentPage)) ?? false,
    });

    return {
      mode,
      engine,
      promptUsed,
      songPlan,
      format,
      durationMs: Math.round(elapsedSince(startedAt)),
    };
  }

  await clickByRoleOrLabel(
    page,
    [
      { role: "button", name: /plan.*generate|generate track|generate music|^generate\b/i },
      { role: "button", name: /^create\b/i },
    ],
    { timeoutMs: actionTimeout, signal: deps.signal },
  );

  // Plan-first flow: either audio becomes downloadable directly, or a song plan appears
  // awaiting confirmation ("Generate track" / "Approve plan").
  let capturedPlan: string | undefined;
  const phase = await waitForGenerationComplete<"download" | "approve_plan">(page, {
    surfaceUrl: FLOW_MUSIC_URL,
    needsHumanDir: deps.needsHumanDir,
    timeoutMs: generationTimeout,
    pollIntervalMs: deps.pollIntervalMs,
    label: "Google Flow Music generation",
    signal: deps.signal,
    isReady: async (currentPage) => {
      const plan = await extractSongPlan(currentPage);
      if (plan) capturedPlan = plan;
      if (await isAudioDownloadVisible(currentPage)) return "download";
      if (await isApprovePlanButtonVisible(currentPage)) return "approve_plan";
      return false;
    },
  });

  if (phase === "approve_plan") {
    capturedPlan = (await extractSongPlan(page)) ?? capturedPlan;
    await clickByRoleOrLabel(
      page,
      [{ role: "button", name: /generate track|generate audio|approve plan|render track/i }],
      { timeoutMs: actionTimeout, signal: deps.signal },
    );
    await waitForGenerationComplete(page, {
      surfaceUrl: FLOW_MUSIC_URL,
      needsHumanDir: deps.needsHumanDir,
      timeoutMs: generationTimeout,
      pollIntervalMs: deps.pollIntervalMs,
      label: "Google Flow Music audio rendering",
      signal: deps.signal,
      isReady: async (currentPage) => ((await isAudioDownloadVisible(currentPage)) ? true : false),
    });
  }

  const songPlan = (await extractSongPlan(page)) ?? capturedPlan;

  // Select output audio format if a selector is present before download.
  await selectOptionByLabel(
    page,
    [
      { role: "combobox", name: /format|audio format/i },
      { role: "button", name: /format/i },
    ],
    [new RegExp(`^${format}$`, "i"), format === "wav" ? /wav.*48/i : /mp3/i],
    { timeoutMs: Math.min(2_000, actionTimeout), optional: true, signal: deps.signal },
  );

  const downloaded = await waitForDownload(
    page,
    async () => {
      await clickByRoleOrLabel(
        page,
        [
          { role: "button", name: new RegExp(`download.*${format}`, "i") },
          { role: "button", name: /download audio|download track|^download\b/i },
          { role: "link", name: /^download\b/i },
        ],
        { timeoutMs: actionTimeout, signal: deps.signal },
      );
    },
    {
      destinationPath: input.outputPath!,
      allowedExtensions: [".wav", ".mp3"],
      timeoutMs: downloadTimeout,
      overwrite: deps.overwriteOutput,
      browserDownloadsEnabled: deps.browserDownloadsEnabled,
    },
  );

  return {
    mode,
    engine,
    promptUsed,
    ...(songPlan ? { songPlan } : {}),
    outputPath: downloaded.path,
    sizeBytes: downloaded.sizeBytes,
    suggestedFilename: downloaded.suggestedFilename,
    format,
    durationMs: Math.round(elapsedSince(startedAt)),
  };
}
