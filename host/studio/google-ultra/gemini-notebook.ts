import { elapsedSince, monotonicNow } from "../../../src/shared/lib/time/timestamps";
import { withTimeout } from "../../../src/shared/lib/withTimeout";
import { writeFileAtomic } from "../../storage/atomic-write";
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

export const GEMINI_NOTEBOOK_URL = "https://notebook.google.com";
const ALLOWED_NOTEBOOK_HOSTS = new Set(["notebook.google.com", "notebooklm.google.com"]);
const DEFAULT_NAV_TIMEOUT_MS = 30_000;
const DEFAULT_ACTION_TIMEOUT_MS = 10_000;
const DEFAULT_GENERATION_TIMEOUT_MS = 480_000;
const DEFAULT_DOWNLOAD_TIMEOUT_MS = 120_000;

export type GeminiNotebookMode = "audio_overview" | "study_brief";
export type GeminiNotebookAudioFormat = "deep_dive" | "brief" | "critique" | "debate";

export type GeminiNotebookSource = {
  type: "url" | "text" | "file";
  value: string;
  title?: string;
};

export type GeminiNotebookInput = {
  notebookTitle?: string;
  notebookUrl?: string;
  mode?: GeminiNotebookMode;
  sources: readonly GeminiNotebookSource[];
  audioFormat?: GeminiNotebookAudioFormat;
  immersive?: boolean;
  language?: string;
  customInstructions?: string;
  outputPath: string;
};

export type GeminiNotebookResult = {
  mode: GeminiNotebookMode;
  audioFormat?: GeminiNotebookAudioFormat;
  immersive: boolean;
  sourcesAttached: number;
  outputPath: string;
  sizeBytes?: number;
  suggestedFilename?: string;
  briefingText?: string;
  durationMs: number;
};

const AUDIO_FORMAT_LABELS: Record<GeminiNotebookAudioFormat, readonly (string | RegExp)[]> = {
  deep_dive: [/deep dive/i],
  brief: [/^brief$/i, /brief summary/i],
  critique: [/critique/i],
  debate: [/debate/i],
};

function validateNotebookInput(input: GeminiNotebookInput, deps?: StudioSurfaceDeps): void {
  const mode: GeminiNotebookMode = input.mode ?? "audio_overview";
  if (mode === "audio_overview" && deps?.browserDownloadsEnabled === false) {
    throw new Error(
      "STUDIO_DOWNLOADS_DISABLED: Browser downloads are disabled in Bycoda settings. Enable browser downloads to capture Notebook Audio Overviews.",
    );
  }
  if (!input.outputPath.trim()) {
    throw new Error("Gemini Notebook outputPath must be non-empty.");
  }
  if (!input.notebookUrl && input.sources.length === 0) {
    throw new Error("Gemini Notebook requires at least one source or an existing notebookUrl.");
  }
  if (input.notebookUrl) {
    let parsed: URL;
    try {
      parsed = new URL(input.notebookUrl);
    } catch {
      throw new Error("Gemini Notebook notebookUrl must be a valid HTTPS URL.");
    }
    if (
      parsed.protocol !== "https:" ||
      !ALLOWED_NOTEBOOK_HOSTS.has(parsed.hostname.toLowerCase())
    ) {
      throw new Error(
        "Gemini Notebook notebookUrl must point to https://notebook.google.com or https://notebooklm.google.com.",
      );
    }
  }
  for (const source of input.sources) {
    if (!source.value.trim()) {
      throw new Error(`Gemini Notebook ${source.type} source must have a non-empty value.`);
    }
    if (source.type === "url") {
      let parsed: URL;
      try {
        parsed = new URL(source.value.trim());
      } catch {
        throw new Error(`Invalid Notebook URL source: "${source.value}".`);
      }
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
        throw new Error(`Notebook URL source must use HTTP or HTTPS: "${source.value}".`);
      }
    }
  }
}

async function attachNotebookSource(
  page: StudioPage,
  source: GeminiNotebookSource,
  actionTimeout: number,
  signal?: AbortSignal,
): Promise<void> {
  await clickByRoleOrLabel(page, [{ role: "button", name: /add source|add sources|\+ source/i }], {
    timeoutMs: Math.min(2_000, actionTimeout),
    optional: true,
    signal,
  });

  if (source.type === "file") {
    await uploadFilesToInput(page, [source.value.trim()], {
      triggerCandidates: [{ role: "button", name: /upload|choose file|upload source/i }],
      timeoutMs: actionTimeout,
      signal,
    });
    return;
  }

  if (source.type === "url") {
    await clickByRoleOrLabel(
      page,
      [
        { role: "button", name: /website|web link|link|url/i },
        { role: "tab", name: /website|link|url/i },
      ],
      { timeoutMs: actionTimeout, optional: true, signal },
    );
    await fillPromptBox(page, source.value.trim(), {
      labels: [/paste url|website url|url|link/i],
      placeholders: [/https?:\/\/|paste url|website/i],
      timeoutMs: actionTimeout,
      signal,
    });
    await clickByRoleOrLabel(page, [{ role: "button", name: /^insert\b|^add\b|add link|save/i }], {
      timeoutMs: actionTimeout,
      signal,
    });
    return;
  }

  // source.type === "text"
  await clickByRoleOrLabel(
    page,
    [
      { role: "button", name: /copied text|paste text|text source/i },
      { role: "tab", name: /copied text|paste text|text/i },
    ],
    { timeoutMs: actionTimeout, optional: true, signal },
  );
  await fillPromptBox(page, source.value.trim(), {
    labels: [/paste text|copied text|source text|content/i],
    placeholders: [/paste text|enter text/i],
    timeoutMs: actionTimeout,
    signal,
  });
  await clickByRoleOrLabel(page, [{ role: "button", name: /^insert\b|^add\b|save/i }], {
    timeoutMs: actionTimeout,
    signal,
  });
}

async function isAudioOverviewReady(page: StudioPage): Promise<boolean> {
  const progress = [
    page.getByRole("progressbar"),
    page.getByText(/generating audio|creating overview|in progress/i),
  ];
  for (const locator of progress) {
    const first = locator.first();
    if ((await first.count().catch(() => 0)) > 0 && (await first.isVisible().catch(() => false))) {
      return false;
    }
  }
  const downloadButtons = [
    page.getByRole("button", { name: /download audio|download.*wav|download.*mp3|^download\b/i }),
    page.getByRole("link", { name: /^download\b/i }),
    page.getByLabel(/download audio|download/i),
  ];
  for (const locator of downloadButtons) {
    const first = locator.first();
    if ((await first.count().catch(() => 0)) > 0 && (await first.isVisible().catch(() => false))) {
      return true;
    }
  }
  return false;
}

async function extractBriefingText(page: StudioPage): Promise<string | undefined> {
  const candidates = [
    page.getByRole("region", { name: /briefing|study brief|study guide|note/i }),
    page.locator('[data-testid="briefing-doc"], [data-testid="study-brief"], article, main'),
  ];
  for (const locator of candidates) {
    const first = locator.first();
    if ((await first.count().catch(() => 0)) > 0 && (await first.isVisible().catch(() => false))) {
      const text = (await first.textContent().catch(() => null))?.trim();
      if (text) return text;
    }
  }
  return undefined;
}

/**
 * Automates Gemini Notebook (Audio Overviews / Immersive Audio Overviews and Study Briefs)
 * in the background browser, attaching sources and capturing audio or briefing output.
 */
export async function runGeminiNotebook(
  page: StudioPage,
  input: GeminiNotebookInput,
  deps: StudioSurfaceDeps = {},
): Promise<GeminiNotebookResult> {
  validateNotebookInput(input, deps);

  const startedAt = monotonicNow();
  const mode: GeminiNotebookMode = input.mode ?? "audio_overview";
  const audioFormat: GeminiNotebookAudioFormat = input.audioFormat ?? "deep_dive";
  const immersive = Boolean(input.immersive);
  const targetUrl = input.notebookUrl ?? GEMINI_NOTEBOOK_URL;

  const navTimeout = deps.navigationTimeoutMs ?? DEFAULT_NAV_TIMEOUT_MS;
  const actionTimeout = deps.actionTimeoutMs ?? DEFAULT_ACTION_TIMEOUT_MS;
  const generationTimeout = deps.generationTimeoutMs ?? DEFAULT_GENERATION_TIMEOUT_MS;
  const downloadTimeout = deps.downloadTimeoutMs ?? DEFAULT_DOWNLOAD_TIMEOUT_MS;

  await withTimeout(
    page.goto(targetUrl, { waitUntil: "domcontentloaded", timeout: navTimeout }),
    navTimeout,
    "Navigate to Gemini Notebook",
  );
  await assertAuthenticatedGooglePage(page, targetUrl, deps.needsHumanDir);

  if (!input.notebookUrl) {
    await clickByRoleOrLabel(
      page,
      [{ role: "button", name: /new notebook|create new|create notebook/i }],
      { timeoutMs: actionTimeout, optional: true, signal: deps.signal },
    );
    if (input.notebookTitle?.trim()) {
      const titleBox = page
        .getByRole("textbox", { name: /notebook title|title|untitled/i })
        .first();
      if (
        (await titleBox.count().catch(() => 0)) > 0 &&
        (await titleBox.isVisible().catch(() => false))
      ) {
        await withTimeout(
          titleBox.fill(input.notebookTitle.trim(), { timeout: actionTimeout }),
          actionTimeout,
          "Set notebook title",
        );
      }
    }
  }

  for (const source of input.sources) {
    await attachNotebookSource(page, source, actionTimeout, deps.signal);
  }

  if (mode === "study_brief") {
    await clickByRoleOrLabel(
      page,
      [
        { role: "button", name: /briefing doc|study brief|study guide/i },
        { role: "menuitem", name: /briefing doc|study brief|study guide/i },
      ],
      { timeoutMs: actionTimeout, signal: deps.signal },
    );

    const briefingText = await waitForGenerationComplete(page, {
      surfaceUrl: targetUrl,
      needsHumanDir: deps.needsHumanDir,
      timeoutMs: generationTimeout,
      pollIntervalMs: deps.pollIntervalMs,
      label: "Gemini Notebook study brief",
      signal: deps.signal,
      isReady: async (currentPage) => (await extractBriefingText(currentPage)) ?? false,
    });

    await writeFileAtomic(input.outputPath.trim(), `${briefingText.trim()}\n`, { mode: 0o644 });

    return {
      mode,
      immersive: false,
      sourcesAttached: input.sources.length,
      outputPath: input.outputPath.trim(),
      briefingText,
      durationMs: Math.round(elapsedSince(startedAt)),
    };
  }

  // Audio Overview workflow.
  await clickByRoleOrLabel(
    page,
    [
      { role: "button", name: /customize.*audio|audio overview settings|customize/i },
      { role: "tab", name: /audio overview/i },
    ],
    { timeoutMs: Math.min(2_000, actionTimeout), optional: true, signal: deps.signal },
  );

  await selectOptionByLabel(
    page,
    [
      { role: "combobox", name: /format|style|overview type/i },
      { role: "button", name: /format/i },
    ],
    AUDIO_FORMAT_LABELS[audioFormat],
    { timeoutMs: actionTimeout, optional: true, signal: deps.signal },
  );

  if (immersive) {
    await clickByRoleOrLabel(
      page,
      [
        { role: "switch", name: /immersive/i },
        { role: "checkbox", name: /immersive/i },
        { role: "button", name: /immersive/i },
      ],
      { timeoutMs: Math.min(2_000, actionTimeout), optional: true, signal: deps.signal },
    );
  }

  if (input.language?.trim()) {
    await selectOptionByLabel(
      page,
      [
        { role: "combobox", name: /language|output language/i },
        { role: "button", name: /language/i },
      ],
      [new RegExp(input.language.trim(), "i")],
      { timeoutMs: actionTimeout, optional: true, signal: deps.signal },
    );
  }

  if (input.customInstructions?.trim()) {
    await fillPromptBox(page, input.customInstructions.trim(), {
      labels: [/custom instructions|focus on|instructions|customize/i],
      placeholders: [/focus on|instructions|topics/i],
      timeoutMs: actionTimeout,
      signal: deps.signal,
    });
  }

  await clickByRoleOrLabel(
    page,
    [
      { role: "button", name: /generate audio overview|generate audio|^generate\b/i },
      { role: "button", name: /^create\b/i },
    ],
    { timeoutMs: actionTimeout, signal: deps.signal },
  );

  await waitForGenerationComplete(page, {
    surfaceUrl: targetUrl,
    needsHumanDir: deps.needsHumanDir,
    timeoutMs: generationTimeout,
    pollIntervalMs: deps.pollIntervalMs,
    label: "Gemini Notebook Audio Overview",
    signal: deps.signal,
    isReady: isAudioOverviewReady,
  });

  const downloaded = await waitForDownload(
    page,
    async () => {
      await clickByRoleOrLabel(
        page,
        [
          { role: "button", name: /download audio|download.*wav|download.*mp3|^download\b/i },
          { role: "link", name: /^download\b/i },
          { role: "menuitem", name: /^download\b/i },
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
    mode,
    audioFormat,
    immersive,
    sourcesAttached: input.sources.length,
    outputPath: downloaded.path,
    sizeBytes: downloaded.sizeBytes,
    suggestedFilename: downloaded.suggestedFilename,
    durationMs: Math.round(elapsedSince(startedAt)),
  };
}
