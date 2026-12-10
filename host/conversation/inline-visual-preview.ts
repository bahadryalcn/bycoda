import { setTimeout as delay } from "node:timers/promises";
import type { Browser, BrowserType } from "@playwright/test";
import type { BrowserLoader } from "../browser/shared-browser";
import {
  MAX_INLINE_VISUAL_HEIGHT,
  MIN_INLINE_VISUAL_HEIGHT,
  sandboxedInlineVisual,
  type InlineVisualSource,
} from "../../src/features/sessions/model/inlineVisual";

let active = false;
/** Whole-preview bound: a script that keeps the page busy after load never answers `evaluate`. */
const PREVIEW_DEADLINE_MS = 30_000;
const INSTALL_POLL_INTERVAL_MS = 500;

export type PreviewInlineVisualOptions = {
  /** Optional host runtime setup hook; awaited within the preview deadline when cold. */
  setup?: () => Promise<unknown>;
  /** Poll interval while waiting for a cold/in-progress browser runtime install. */
  pollIntervalMs?: number;
  /** Maximum time to wait for a cold/in-progress browser install before refusing. */
  installWaitMs?: number;
};

function isBrowserInstallingError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: unknown }).code === "BROWSER_INSTALLING"
  );
}

async function loadBrowserWithBoundedSetup(
  load: BrowserLoader,
  authorized: () => boolean | Promise<boolean>,
  signal: AbortSignal,
  installDeadlineAt: number,
  options?: PreviewInlineVisualOptions,
): Promise<BrowserType> {
  const pollIntervalMs = Math.max(5, options?.pollIntervalMs ?? INSTALL_POLL_INTERVAL_MS);
  let setupAttempted = false;
  for (;;) {
    try {
      return (await load()).chromium as unknown as BrowserType;
    } catch (error) {
      if (!isBrowserInstallingError(error)) throw error;
      if (!(await authorized())) throw new Error("Session authority revoked.");
      const remaining = installDeadlineAt - Date.now();
      if (signal.aborted || remaining <= 0) throw error;
      if (options?.setup && !setupAttempted) {
        setupAttempted = true;
        const setupTimeout = AbortSignal.any([signal, AbortSignal.timeout(remaining)]);
        const waitAbort = new Promise<never>((_, reject) => {
          if (setupTimeout.aborted) {
            reject(error);
            return;
          }
          setupTimeout.addEventListener("abort", () => reject(error), { once: true });
        });
        try {
          await Promise.race([options.setup(), waitAbort]);
        } catch (setupError) {
          if (setupError === error || setupTimeout.aborted) throw error;
          throw setupError;
        }
        if (!(await authorized())) throw new Error("Session authority revoked.");
        continue;
      }
      const stepMs = Math.min(pollIntervalMs, Math.max(1, installDeadlineAt - Date.now()));
      try {
        await delay(stepMs, undefined, { signal });
      } catch {
        throw error;
      }
      if (!(await authorized())) throw new Error("Session authority revoked.");
    }
  }
}

/** Separate ephemeral browser: never touches a shared browser lease, profile or app bridge. */
export async function previewInlineVisual(
  visual: InlineVisualSource,
  view: { width: number; dark: boolean },
  authorized: () => boolean | Promise<boolean>,
  load: BrowserLoader,
  deadlineMs = PREVIEW_DEADLINE_MS,
  options?: PreviewInlineVisualOptions,
) {
  if (active)
    throw new Error("A visual preview is already running on this Host. Retry after it completes.");
  active = true;
  let browser: Browser | undefined;
  let timedOut = false;
  const deadlineController = new AbortController();
  const startedAt = Date.now();
  const installWaitMs = Math.min(deadlineMs, options?.installWaitMs ?? deadlineMs);
  // Closing the browser ends every pending call, including a stuck `evaluate`, so the `finally`
  // below runs and releases the Host-wide flag.
  const deadline = setTimeout(() => {
    timedOut = true;
    deadlineController.abort();
    void browser?.close().catch(() => undefined);
  }, deadlineMs);
  try {
    // BrowserRuntime exposes a narrow shared-browser facade over the same
    // Playwright module. Only this dedicated renderer uses its context API.
    const chromium = await loadBrowserWithBoundedSetup(
      load,
      authorized,
      deadlineController.signal,
      startedAt + installWaitMs,
      options,
    );
    if (!(await authorized())) throw new Error("Session authority revoked.");
    browser = await chromium.launch({ headless: true, timeout: 10000 });
    if (timedOut) throw new Error("The visual preview timed out.");
    const context = await browser.newContext({
      viewport: { width: view.width, height: MAX_INLINE_VISUAL_HEIGHT },
      acceptDownloads: false,
      serviceWorkers: "block",
      offline: true,
      permissions: [],
    });
    // Defense beyond document CSP: this also denies script-driven navigation and WebSockets.
    await context.route("**/*", (route) => route.abort("blockedbyclient"));
    await context.routeWebSocket("**/*", (socket) => socket.close());
    const page = await context.newPage();
    const consoleLines: string[] = [];
    page.on("console", (message) => {
      if (consoleLines.length < 20)
        consoleLines.push(`${message.type()}: ${message.text().slice(0, 300)}`);
    });
    page.on("pageerror", (error) => {
      if (consoleLines.length < 20) consoleLines.push(`error: ${error.message.slice(0, 300)}`);
    });
    await page.setContent(
      `<!doctype html><meta name="color-scheme" content="${view.dark ? "dark" : "light"}"><style>html,body{margin:0;width:100%;height:100%;overflow:hidden}iframe{border:0;width:100%;height:100%}</style>`,
      { timeout: 5000 },
    );
    await page.evaluate(
      (source) => {
        const frame = document.createElement("iframe");
        frame.sandbox.add("allow-scripts");
        frame.referrerPolicy = "no-referrer";
        frame.srcdoc = source;
        document.body.append(frame);
      },
      sandboxedInlineVisual(visual.html, view.dark),
    );
    const frame = page.frames().find((frame) => frame.parentFrame());
    if (!frame) throw new Error("Visual sandbox did not mount.");
    await frame.waitForLoadState("load", { timeout: 5000 });
    // Let first-frame animations and layout scripts settle before measuring.
    await page.waitForTimeout(150);
    const measured = await frame.evaluate(() =>
      Math.ceil(
        Math.max(
          document.documentElement.getBoundingClientRect().height,
          document.body.scrollHeight,
        ),
      ),
    );
    const contentHeight = Math.min(
      MAX_INLINE_VISUAL_HEIGHT,
      Math.max(MIN_INLINE_VISUAL_HEIGHT, measured),
    );
    await page.setViewportSize({ width: view.width, height: contentHeight });
    const text = (await frame.locator("body").innerText({ timeout: 1000 })).slice(0, 1200);
    const data = await page.screenshot({
      type: "jpeg",
      quality: 65,
      timeout: 5000,
    });
    if (!(await authorized())) throw new Error("Session authority revoked.");
    return {
      title: visual.title,
      width: view.width,
      contentHeight,
      ...(measured > MAX_INLINE_VISUAL_HEIGHT ? { clipped: true } : {}),
      console: consoleLines,
      text,
      frame: { mime: "image/jpeg", data: data.toString("base64") },
      next: `Call visuals.render with the same source and height ${contentHeight} to show the visual in this conversation.`,
    };
  } catch (error) {
    if (isBrowserInstallingError(error)) throw error;
    if (timedOut) throw new Error("The visual preview timed out.");
    throw error;
  } finally {
    clearTimeout(deadline);
    deadlineController.abort();
    try {
      await browser?.close();
    } finally {
      active = false;
    }
  }
}
