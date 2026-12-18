import { setTimeout as sleep } from "node:timers/promises";
import { elapsedSince, monotonicNow } from "../../../src/shared/lib/time/timestamps";
import { withTimeout } from "../../../src/shared/lib/withTimeout";
import {
  assertAuthenticatedGooglePage,
  clickByRoleOrLabel,
  fillPromptBox,
  selectOptionByLabel,
  waitForDownload,
  waitForGenerationComplete,
  type StudioPage,
  type StudioSurfaceDeps,
} from "../browser/studio-browser";

export const MUSICFX_DJ_URL = "https://labs.google/fx/tools/music-fx-dj";
const DEFAULT_NAV_TIMEOUT_MS = 30_000;
const DEFAULT_ACTION_TIMEOUT_MS = 10_000;
const DEFAULT_DOWNLOAD_TIMEOUT_MS = 120_000;
const DEFAULT_RECORD_DURATION_SEC = 30;

export type MusicFxDjPrompt = {
  text: string;
  /** Blend weight in [0.1, 2.0]; defaults to 1.0. */
  weight?: number;
};

export type MusicFxDjInput = {
  prompts: readonly MusicFxDjPrompt[];
  bpm?: number;
  key?: string;
  density?: number;
  brightness?: number;
  recordDurationSec?: number;
  outputPath: string;
};

export type MusicFxDjDeps = StudioSurfaceDeps & {
  /** Override real-time recording wait duration in ms (used in deterministic tests). */
  recordWaitMs?: number;
};

export type MusicFxDjResult = {
  outputPath: string;
  sizeBytes: number;
  suggestedFilename: string;
  promptsApplied: readonly { text: string; weight: number }[];
  bpm?: number;
  key?: string;
  density?: number;
  brightness?: number;
  recordDurationSec: number;
  durationMs: number;
};

function validateMusicFxDjInput(
  input: MusicFxDjInput,
  deps?: MusicFxDjDeps,
): { prompts: { text: string; weight: number }[]; recordDurationSec: number } {
  if (deps?.browserDownloadsEnabled === false) {
    throw new Error(
      "STUDIO_DOWNLOADS_DISABLED: Browser downloads are disabled in Bycoda settings. Enable browser downloads to capture MusicFX DJ audio.",
    );
  }
  if (!input.outputPath.trim()) {
    throw new Error("MusicFX DJ outputPath must be non-empty.");
  }
  if (!input.prompts || input.prompts.length === 0) {
    throw new Error("MusicFX DJ requires at least one prompt.");
  }
  const normalizedPrompts = input.prompts.map((entry, index) => {
    const text = entry.text.trim();
    if (!text) {
      throw new Error(`MusicFX DJ prompt at index ${index} must be non-empty.`);
    }
    const weight = entry.weight ?? 1.0;
    if (!Number.isFinite(weight) || weight < 0.1 || weight > 2.0) {
      throw new Error(
        `MusicFX DJ prompt "${text}" weight must be between 0.1 and 2.0 (got ${entry.weight}).`,
      );
    }
    return { text, weight: Math.round(weight * 100) / 100 };
  });

  if (
    input.bpm !== undefined &&
    (!Number.isFinite(input.bpm) || input.bpm < 60 || input.bpm > 200)
  ) {
    throw new Error("MusicFX DJ bpm must be between 60 and 200.");
  }
  if (
    input.density !== undefined &&
    (!Number.isFinite(input.density) || input.density < 0 || input.density > 1)
  ) {
    throw new Error("MusicFX DJ density must be between 0 and 1.");
  }
  if (
    input.brightness !== undefined &&
    (!Number.isFinite(input.brightness) || input.brightness < 0 || input.brightness > 1)
  ) {
    throw new Error("MusicFX DJ brightness must be between 0 and 1.");
  }

  const recordDurationSec = input.recordDurationSec ?? DEFAULT_RECORD_DURATION_SEC;
  if (!Number.isFinite(recordDurationSec) || recordDurationSec < 10 || recordDurationSec > 180) {
    throw new Error("MusicFX DJ recordDurationSec must be between 10 and 180 seconds.");
  }

  return { prompts: normalizedPrompts, recordDurationSec: Math.round(recordDurationSec) };
}

async function setNumericControl(
  page: StudioPage,
  name: RegExp,
  value: string,
  actionTimeout: number,
): Promise<boolean> {
  const candidates = [
    page.getByRole("slider", { name }),
    page.getByRole("spinbutton", { name }),
    page.getByRole("textbox", { name }),
    page.getByLabel(name),
  ];
  for (const locator of candidates) {
    const first = locator.first();
    if ((await first.count().catch(() => 0)) > 0 && (await first.isVisible().catch(() => false))) {
      await withTimeout(
        first.fill(value, { timeout: actionTimeout }),
        actionTimeout,
        `Set ${name}`,
      );
      return true;
    }
  }
  return false;
}

async function isDownloadButtonVisible(page: StudioPage): Promise<boolean> {
  const candidates = [
    page.getByRole("button", {
      name: /download.*wav|download.*mp3|download recording|^download\b/i,
    }),
    page.getByRole("link", { name: /^download\b/i }),
    page.getByLabel(/download audio|download/i),
  ];
  for (const locator of candidates) {
    const first = locator.first();
    if ((await first.count().catch(() => 0)) > 0 && (await first.isVisible().catch(() => false))) {
      return true;
    }
  }
  return false;
}

/**
 * Automates MusicFX DJ (Lyria RealTime) on `https://labs.google/fx/tools/music-fx-dj`,
 * applying weighted prompts and live BPM/Key/Density/Brightness controls, recording for
 * `recordDurationSec`, and capturing the downloaded WAV/MP3 atomically to `input.outputPath`.
 */
export async function runMusicFxDj(
  page: StudioPage,
  input: MusicFxDjInput,
  deps: MusicFxDjDeps = {},
): Promise<MusicFxDjResult> {
  const { prompts, recordDurationSec } = validateMusicFxDjInput(input, deps);

  const startedAt = monotonicNow();
  const navTimeout = deps.navigationTimeoutMs ?? DEFAULT_NAV_TIMEOUT_MS;
  const actionTimeout = deps.actionTimeoutMs ?? DEFAULT_ACTION_TIMEOUT_MS;
  const downloadTimeout = deps.downloadTimeoutMs ?? DEFAULT_DOWNLOAD_TIMEOUT_MS;

  await withTimeout(
    page.goto(MUSICFX_DJ_URL, { waitUntil: "domcontentloaded", timeout: navTimeout }),
    navTimeout,
    "Navigate to MusicFX DJ",
  );
  await assertAuthenticatedGooglePage(page, MUSICFX_DJ_URL, deps.needsHumanDir);

  // Add each weighted prompt to the mixer.
  for (const prompt of prompts) {
    await fillPromptBox(page, prompt.text, {
      labels: [/add prompt|prompt|instrument|genre|sound/i],
      placeholders: [/add.*prompt|add.*instrument|type.*sound|prompt/i],
      timeoutMs: actionTimeout,
      signal: deps.signal,
    });
    const clickedAdd = await clickByRoleOrLabel(
      page,
      [{ role: "button", name: /^add\b|add prompt|\+/i }],
      { timeoutMs: Math.min(2_000, actionTimeout), optional: true, signal: deps.signal },
    );
    if (!clickedAdd) {
      await page.keyboard?.press("Enter").catch(() => undefined);
    }

    if (prompt.weight !== 1.0) {
      const escaped = prompt.text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      await setNumericControl(
        page,
        new RegExp(`${escaped}.*weight|weight.*${escaped}|weight`, "i"),
        String(prompt.weight),
        actionTimeout,
      );
    }
  }

  // Open DJ controls drawer if collapsed.
  await clickByRoleOrLabel(page, [{ role: "button", name: /controls|mixer|settings|tune/i }], {
    timeoutMs: Math.min(1_500, actionTimeout),
    optional: true,
    signal: deps.signal,
  });

  if (input.bpm !== undefined) {
    await setNumericControl(page, /\bbpm\b|tempo/i, String(Math.round(input.bpm)), actionTimeout);
  }

  if (input.key?.trim()) {
    await selectOptionByLabel(
      page,
      [
        { role: "combobox", name: /\bkey\b|scale|musical key/i },
        { role: "button", name: /\bkey\b|scale/i },
      ],
      [
        new RegExp(`^${input.key.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i"),
        input.key.trim(),
      ],
      { timeoutMs: actionTimeout, optional: true, signal: deps.signal },
    );
  }

  if (input.density !== undefined) {
    await setNumericControl(
      page,
      /density/i,
      String(Math.round(input.density * 100) / 100),
      actionTimeout,
    );
  }

  if (input.brightness !== undefined) {
    await setNumericControl(
      page,
      /brightness/i,
      String(Math.round(input.brightness * 100) / 100),
      actionTimeout,
    );
  }

  // Start playback and recording if explicit Record/Play controls exist.
  await clickByRoleOrLabel(page, [{ role: "button", name: /^play\b|start session|start dj/i }], {
    timeoutMs: Math.min(2_000, actionTimeout),
    optional: true,
    signal: deps.signal,
  });

  const startedRecording = await clickByRoleOrLabel(
    page,
    [{ role: "button", name: /^record\b|start recording|capture/i }],
    { timeoutMs: Math.min(2_000, actionTimeout), optional: true, signal: deps.signal },
  );

  if (startedRecording) {
    const waitMs = deps.recordWaitMs ?? recordDurationSec * 1_000;
    if (waitMs > 0) {
      await sleep(waitMs, undefined, deps.signal ? { signal: deps.signal } : undefined);
    }
    await assertAuthenticatedGooglePage(page, MUSICFX_DJ_URL, deps.needsHumanDir);
    await clickByRoleOrLabel(
      page,
      [{ role: "button", name: /stop recording|^stop\b|finish recording/i }],
      { timeoutMs: actionTimeout, optional: true, signal: deps.signal },
    );
  }

  await waitForGenerationComplete(page, {
    surfaceUrl: MUSICFX_DJ_URL,
    needsHumanDir: deps.needsHumanDir,
    timeoutMs: deps.generationTimeoutMs ?? Math.max(60_000, recordDurationSec * 1_000 + 30_000),
    pollIntervalMs: deps.pollIntervalMs,
    label: "MusicFX DJ capture",
    signal: deps.signal,
    isReady: isDownloadButtonVisible,
  });

  const downloaded = await waitForDownload(
    page,
    async () => {
      await clickByRoleOrLabel(
        page,
        [
          { role: "button", name: /download.*wav|download.*mp3|download recording|^download\b/i },
          { role: "link", name: /^download\b/i },
        ],
        { timeoutMs: actionTimeout, signal: deps.signal },
      );
    },
    {
      destinationPath: input.outputPath.trim(),
      allowedExtensions: [".wav", ".mp3"],
      timeoutMs: downloadTimeout,
      overwrite: deps.overwriteOutput,
      browserDownloadsEnabled: deps.browserDownloadsEnabled,
    },
  );

  return {
    outputPath: downloaded.path,
    sizeBytes: downloaded.sizeBytes,
    suggestedFilename: downloaded.suggestedFilename,
    promptsApplied: prompts,
    ...(input.bpm !== undefined ? { bpm: Math.round(input.bpm) } : {}),
    ...(input.key?.trim() ? { key: input.key.trim() } : {}),
    ...(input.density !== undefined ? { density: input.density } : {}),
    ...(input.brightness !== undefined ? { brightness: input.brightness } : {}),
    recordDurationSec,
    durationMs: Math.round(elapsedSince(startedAt)),
  };
}
