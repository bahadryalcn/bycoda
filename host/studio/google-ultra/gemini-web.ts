import { elapsedSince, isoTimestamp, monotonicNow } from "../../../src/shared/lib/time/timestamps";
import { withTimeout } from "../../../src/shared/lib/withTimeout";
import { writeFileAtomic } from "../../storage/atomic-write";
import {
  assertAuthenticatedGooglePage,
  clickByRoleOrLabel,
  fillPromptBox,
  selectOptionByLabel,
  uploadFilesToInput,
  waitForGenerationComplete,
  type StudioPage,
  type StudioSurfaceDeps,
} from "../browser/studio-browser";

export const GEMINI_WEB_URL = "https://gemini.google.com/app";
export const GEMINI_USAGE_URL = "https://gemini.google.com/usage";

const DEFAULT_NAV_TIMEOUT_MS = 30_000;
const DEFAULT_ACTION_TIMEOUT_MS = 10_000;
const DEFAULT_CHAT_TIMEOUT_MS = 180_000;
const DEFAULT_DEEP_TIMEOUT_MS = 600_000;

export type GeminiWebMode = "chat" | "deep_think" | "deep_research" | "canvas";
export type GeminiWebModel = "auto" | "carbon" | "neon" | "pro" | "flash";

export type GeminiWebInput = {
  prompt: string;
  mode?: GeminiWebMode;
  model?: GeminiWebModel;
  freshChat?: boolean;
  includeWorkspace?: boolean;
  attachments?: readonly string[];
  outputPath?: string;
};

export type GeminiCitation = {
  title: string;
  url: string;
};

export type GeminiWebResult = {
  mode: GeminiWebMode;
  model: GeminiWebModel;
  freshChat: boolean;
  responseText: string;
  citations: GeminiCitation[];
  outputPath?: string;
  durationMs: number;
};

export type GeminiUsageStatus = {
  url: string;
  rawText: string;
  refreshWindow?: string;
  throttled: boolean;
  checkedAt: string;
};

const MODEL_LABELS: Record<Exclude<GeminiWebModel, "auto">, readonly (string | RegExp)[]> = {
  carbon: [/gemini 4 carbon/i, /\bcarbon\b/i, /deep think/i],
  neon: [/gemini 4 neon/i, /\bneon\b/i],
  pro: [/gemini.*pro/i, /\bpro\b/i],
  flash: [/gemini.*flash/i, /\bflash\b/i],
};

const MODE_LABELS: Record<Exclude<GeminiWebMode, "chat">, readonly (string | RegExp)[]> = {
  deep_think: [/deep think/i],
  deep_research: [/deep research/i],
  canvas: [/^canvas$/i, /canvas/i],
};

/**
 * Pure helper enforcing Bycoda's Ultra compute rule: Deep Think and Deep Research
 * default to a fresh chat so prior conversation history is not reprocessed against
 * the rolling 5-hour quota.
 */
export function resolveGeminiFreshChat(input: Pick<GeminiWebInput, "mode" | "freshChat">): boolean {
  if (input.freshChat !== undefined) return input.freshChat;
  return input.mode === "deep_think" || input.mode === "deep_research";
}

/** Formats extracted Gemini response + deduplicated citations as clean Markdown. */
export function formatGeminiMarkdown(
  responseText: string,
  citations: readonly GeminiCitation[],
): string {
  const trimmed = responseText.trim();
  if (citations.length === 0) return `${trimmed}\n`;
  const sourceLines = citations.map((citation, index) => {
    const label = citation.title.trim() || citation.url;
    return `${index + 1}. [${label}](${citation.url})`;
  });
  return `${trimmed}\n\n## Sources\n\n${sourceLines.join("\n")}\n`;
}

const EXTRACT_RESPONSE_EXPR = String.raw`(() => {
  const containers = [
    ...document.querySelectorAll('[data-testid="model-response"], model-response, .model-response-text, [role="article"][data-author="model"], main article'),
  ];
  const latest = containers.length > 0 ? containers[containers.length - 1] : document.querySelector('main');
  if (!latest) return { text: '', citations: [] };
  const text = ((latest.innerText || latest.textContent) || '').trim();
  const seen = new Set();
  const citations = [];
  for (const anchor of latest.querySelectorAll('a[href]')) {
    const href = anchor.getAttribute('href') || '';
    let parsed;
    try {
      parsed = new URL(href, location.origin);
    } catch {
      continue;
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') continue;
    if (parsed.hostname === 'gemini.google.com') continue;
    if (seen.has(parsed.href)) continue;
    seen.add(parsed.href);
    const title = ((anchor.textContent || anchor.getAttribute('aria-label') || '')).replace(/\s+/g, ' ').trim() || parsed.hostname;
    citations.push({ title, url: parsed.href });
  }
  return { text, citations };
})()`;

type ExtractedGeminiResponse = {
  text: string;
  citations: GeminiCitation[];
};

async function isGeminiStreaming(page: StudioPage): Promise<boolean> {
  const stopIndicators = [
    page.getByRole("button", { name: /stop generating|stop response|stop research|stop/i }),
    page.getByRole("progressbar"),
    page.getByText(/researching sources|thinking\.\.\.|analyzing sources/i),
  ];
  for (const locator of stopIndicators) {
    const first = locator.first();
    if ((await first.count().catch(() => 0)) > 0 && (await first.isVisible().catch(() => false))) {
      return true;
    }
  }
  return false;
}

async function isStartResearchButtonVisible(page: StudioPage): Promise<boolean> {
  const button = page
    .getByRole("button", { name: /start research|begin research|confirm research plan/i })
    .first();
  return (await button.count().catch(() => 0)) > 0 && (await button.isVisible().catch(() => false));
}

async function extractGeminiResponse(page: StudioPage): Promise<ExtractedGeminiResponse> {
  const evaluated = await page
    .evaluate<ExtractedGeminiResponse | undefined>(EXTRACT_RESPONSE_EXPR)
    .catch(() => undefined);
  if (evaluated && evaluated.text.trim().length > 0) {
    return {
      text: evaluated.text.trim(),
      citations: Array.isArray(evaluated.citations) ? evaluated.citations : [],
    };
  }
  const fallback = page.locator('[data-testid="model-response"], main article, main').first();
  if ((await fallback.count().catch(() => 0)) > 0) {
    const text = (await fallback.textContent().catch(() => null))?.trim() ?? "";
    return { text, citations: [] };
  }
  return { text: "", citations: [] };
}

/**
 * Automates Gemini Web (Chat, Deep Think, Deep Research, and Canvas) in the background browser,
 * confirming Deep Research plans when prompted and extracting final text + citations.
 */
export async function runGeminiWeb(
  page: StudioPage,
  input: GeminiWebInput,
  deps: StudioSurfaceDeps = {},
): Promise<GeminiWebResult> {
  if (!input.prompt.trim()) {
    throw new Error("Gemini Web prompt must be non-empty.");
  }

  const startedAt = monotonicNow();
  const mode: GeminiWebMode = input.mode ?? "chat";
  const model: GeminiWebModel = input.model ?? "auto";
  const freshChat = resolveGeminiFreshChat({ mode, freshChat: input.freshChat });
  const navTimeout = deps.navigationTimeoutMs ?? DEFAULT_NAV_TIMEOUT_MS;
  const actionTimeout = deps.actionTimeoutMs ?? DEFAULT_ACTION_TIMEOUT_MS;
  const generationTimeout =
    deps.generationTimeoutMs ??
    (mode === "deep_research" || mode === "deep_think"
      ? DEFAULT_DEEP_TIMEOUT_MS
      : DEFAULT_CHAT_TIMEOUT_MS);

  const currentUrl = page.url();
  if (freshChat || !currentUrl.startsWith(GEMINI_WEB_URL)) {
    await withTimeout(
      page.goto(GEMINI_WEB_URL, { waitUntil: "domcontentloaded", timeout: navTimeout }),
      navTimeout,
      "Navigate to Gemini Web",
    );
  }
  await assertAuthenticatedGooglePage(page, GEMINI_WEB_URL, deps.needsHumanDir);

  if (freshChat) {
    await clickByRoleOrLabel(
      page,
      [
        { role: "button", name: /^new chat$/i },
        { role: "link", name: /^new chat$/i },
      ],
      { timeoutMs: Math.min(2_000, actionTimeout), optional: true, signal: deps.signal },
    );
  }

  if (model !== "auto") {
    await selectOptionByLabel(
      page,
      [
        { role: "button", name: /model|gemini|choose your model/i },
        { role: "combobox", name: /model/i },
      ],
      MODEL_LABELS[model],
      { timeoutMs: actionTimeout, optional: true, signal: deps.signal },
    );
  }

  if (mode !== "chat") {
    await selectOptionByLabel(
      page,
      [{ role: "button", name: /tools|modes|research|deep think|canvas/i }],
      MODE_LABELS[mode],
      { timeoutMs: actionTimeout, optional: true, signal: deps.signal },
    );
  }

  if (input.includeWorkspace) {
    await clickByRoleOrLabel(
      page,
      [
        { role: "switch", name: /workspace|google workspace/i },
        { role: "checkbox", name: /workspace|google workspace/i },
        { role: "button", name: /google workspace|workspace/i },
      ],
      { timeoutMs: Math.min(2_000, actionTimeout), optional: true, signal: deps.signal },
    );
  }

  if (input.attachments && input.attachments.length > 0) {
    await uploadFilesToInput(page, input.attachments, {
      triggerCandidates: [{ role: "button", name: /upload|add file|attach/i }],
      timeoutMs: actionTimeout,
      signal: deps.signal,
    });
  }

  await fillPromptBox(page, input.prompt.trim(), {
    labels: [/enter a prompt/i, /ask gemini/i, /prompt/i],
    placeholders: [/ask gemini/i, /enter a prompt/i, /message/i],
    timeoutMs: actionTimeout,
    signal: deps.signal,
  });

  await clickByRoleOrLabel(
    page,
    [
      { role: "button", name: /^send\b/i },
      { role: "button", name: /^submit\b/i },
      { role: "button", name: /send message/i },
    ],
    { timeoutMs: actionTimeout, signal: deps.signal },
  );

  let researchStarted = mode !== "deep_research";
  let lastObservedText = "";
  let stablePolls = 0;

  const extracted = await waitForGenerationComplete<ExtractedGeminiResponse>(page, {
    surfaceUrl: GEMINI_WEB_URL,
    needsHumanDir: deps.needsHumanDir,
    timeoutMs: generationTimeout,
    pollIntervalMs: deps.pollIntervalMs,
    label: `Gemini Web ${mode}`,
    signal: deps.signal,
    isReady: async (currentPage) => {
      if (!researchStarted && (await isStartResearchButtonVisible(currentPage))) {
        await clickByRoleOrLabel(
          currentPage,
          [{ role: "button", name: /start research|begin research|confirm research plan/i }],
          { timeoutMs: actionTimeout, signal: deps.signal },
        );
        researchStarted = true;
        lastObservedText = "";
        stablePolls = 0;
        return false;
      }

      if (await isGeminiStreaming(currentPage)) {
        stablePolls = 0;
        return false;
      }

      const current = await extractGeminiResponse(currentPage);
      if (!current.text) return false;

      if (current.text === lastObservedText) {
        stablePolls += 1;
      } else {
        lastObservedText = current.text;
        stablePolls = 1;
      }

      const copyButton = currentPage
        .getByRole("button", { name: /^copy\b|copy response|export/i })
        .first();
      const hasDoneCue =
        (await copyButton.count().catch(() => 0)) > 0 &&
        (await copyButton.isVisible().catch(() => false));

      if (hasDoneCue || stablePolls >= 2) {
        return current;
      }
      return false;
    },
  });

  let savedPath: string | undefined;
  if (input.outputPath?.trim()) {
    savedPath = input.outputPath.trim();
    const markdown = formatGeminiMarkdown(extracted.text, extracted.citations);
    await writeFileAtomic(savedPath, markdown, { mode: 0o644 });
  }

  return {
    mode,
    model,
    freshChat,
    responseText: extracted.text,
    citations: extracted.citations,
    ...(savedPath ? { outputPath: savedPath } : {}),
    durationMs: Math.round(elapsedSince(startedAt)),
  };
}

/**
 * Visits `https://gemini.google.com/usage` and extracts visible rolling compute quota
 * and refresh window status without interacting with any billing or plan controls.
 */
export async function readGeminiUsageStatus(
  page: StudioPage,
  deps: StudioSurfaceDeps = {},
): Promise<GeminiUsageStatus> {
  const navTimeout = deps.navigationTimeoutMs ?? DEFAULT_NAV_TIMEOUT_MS;
  await withTimeout(
    page.goto(GEMINI_USAGE_URL, { waitUntil: "domcontentloaded", timeout: navTimeout }),
    navTimeout,
    "Navigate to Gemini usage page",
  );
  await assertAuthenticatedGooglePage(page, GEMINI_USAGE_URL, deps.needsHumanDir);

  const rawText = await page
    .evaluate<string>(
      `(() => { const root = document.querySelector('main') || document.body; return ((root && (root.innerText || root.textContent)) || '').replace(/\\s+/g, ' ').trim(); })()`,
    )
    .catch(async () => {
      const main = page.locator("main").first();
      return ((await main.textContent().catch(() => null)) ?? "").replace(/\s+/g, " ").trim();
    });

  const refreshMatch = rawText.match(
    /(?:resets?|refreshes?)\s+(?:in|at)\s+[^.;\n]+|\b5-hour\b[^.;\n]*/i,
  );
  const throttled =
    /(usage limit reached|limit reached|temporarily limited|throttled|flash-lite fallback|out of compute)/i.test(
      rawText,
    );

  return {
    url: page.url() || GEMINI_USAGE_URL,
    rawText,
    ...(refreshMatch ? { refreshWindow: refreshMatch[0].trim() } : {}),
    throttled,
    checkedAt: isoTimestamp(new Date()) ?? "",
  };
}
