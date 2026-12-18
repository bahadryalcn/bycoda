import { randomUUID } from "node:crypto";
import { access, mkdir, realpath, stat, unlink } from "node:fs/promises";
import { dirname, extname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { elapsedSince, monotonicNow } from "../../../src/shared/lib/time/timestamps";
import { TimeoutError, withTimeout } from "../../../src/shared/lib/withTimeout";
import type {
  StudioBrowserVisibility,
  StudioSettings,
} from "../../../src/shared/model/host-contracts/studio";
import type { BrowserProfileStorage } from "../../browser/browser-profiles";
import { attachExistingChrome } from "../../social/browser/existing-chrome-session";
import { Cdp, type BrowserPage, type BrowserSession } from "../../social/social-browser";
import { launchArgs } from "../../social/social-browser-launch";
import { writeFileAtomic } from "../../storage/atomic-write";
import { renameWithRetry } from "../../storage/rename-retry";
import { GOOGLE_ULTRA_ALLOWED_HOSTS } from "../catalog/google-ultra-catalog";

export type StudioNeedsHumanKind =
  | "login"
  | "challenge"
  | "verification"
  | "quota"
  | "unexpected_screen";

export type StudioNeedsHumanErrorInput = {
  kind: StudioNeedsHumanKind;
  reason: string;
  url: string;
  screenshotPath?: string;
  message?: string;
};

/**
 * Thrown whenever a Google AI Ultra web surface presents an owner-only gate
 * (sign-in, 2FA/Passkey, CAPTCHA/bot check, quota wall, or unexpected page).
 * Drivers never attempt to click through or solve these gates.
 */
export class StudioNeedsHumanError extends Error {
  readonly code = "STUDIO_NEEDS_HUMAN" as const;
  readonly kind: StudioNeedsHumanKind;
  readonly reason: string;
  readonly url: string;
  readonly screenshotPath?: string;

  constructor(input: StudioNeedsHumanErrorInput) {
    super(input.message ?? input.reason);
    this.name = "StudioNeedsHumanError";
    this.kind = input.kind;
    this.reason = input.reason;
    this.url = input.url;
    this.screenshotPath = input.screenshotPath;
  }
}

export function isStudioNeedsHumanError(error: unknown): error is StudioNeedsHumanError {
  return (
    error instanceof StudioNeedsHumanError ||
    (typeof error === "object" &&
      error !== null &&
      "code" in error &&
      (error as { code?: unknown }).code === "STUDIO_NEEDS_HUMAN")
  );
}

export type StudioAriaRole =
  | "alert"
  | "article"
  | "button"
  | "checkbox"
  | "combobox"
  | "dialog"
  | "heading"
  | "img"
  | "link"
  | "listbox"
  | "main"
  | "menuitem"
  | "menuitemcheckbox"
  | "menuitemradio"
  | "option"
  | "progressbar"
  | "radio"
  | "region"
  | "slider"
  | "spinbutton"
  | "status"
  | "switch"
  | "tab"
  | "textbox";

/** Minimal Playwright-compatible locator surface; directly satisfied by Playwright `Locator`. */
export interface StudioLocator {
  first(): StudioLocator;
  last?(): StudioLocator;
  nth?(index: number): StudioLocator;
  count(): Promise<number>;
  isVisible(options?: { timeout?: number }): Promise<boolean>;
  isEnabled?(options?: { timeout?: number }): Promise<boolean>;
  click(options?: { timeout?: number; force?: boolean }): Promise<void>;
  fill(value: string, options?: { timeout?: number }): Promise<void>;
  press?(key: string, options?: { timeout?: number }): Promise<void>;
  setInputFiles(files: string | string[], options?: { timeout?: number }): Promise<void>;
  textContent(options?: { timeout?: number }): Promise<string | null>;
  innerText?(options?: { timeout?: number }): Promise<string>;
  getAttribute?(name: string, options?: { timeout?: number }): Promise<string | null>;
  waitFor?(options?: {
    state?: "attached" | "detached" | "visible" | "hidden";
    timeout?: number;
  }): Promise<void>;
}

/** Minimal Playwright-compatible download handle; directly satisfied by Playwright `Download`. */
export interface StudioDownload {
  suggestedFilename(): string;
  path(): Promise<string | null>;
  saveAs(path: string): Promise<void>;
  failure?(): Promise<string | null>;
  url?(): string;
  cancel?(): Promise<void>;
}

/** Minimal Playwright-compatible page abstraction; directly satisfied by Playwright `Page`. */
export interface StudioPage {
  url(): string;
  goto(
    url: string,
    options?: {
      waitUntil?: "load" | "domcontentloaded" | "networkidle" | "commit";
      timeout?: number;
    },
  ): Promise<unknown>;
  title?(): Promise<string>;
  evaluate<T>(expression: string): Promise<T>;
  locator(selector: string): StudioLocator;
  getByRole(
    role: StudioAriaRole,
    options?: { name?: string | RegExp; exact?: boolean },
  ): StudioLocator;
  getByLabel(text: string | RegExp, options?: { exact?: boolean }): StudioLocator;
  getByPlaceholder(text: string | RegExp, options?: { exact?: boolean }): StudioLocator;
  getByText(text: string | RegExp, options?: { exact?: boolean }): StudioLocator;
  waitForEvent(event: "download", options?: { timeout?: number }): Promise<StudioDownload>;
  screenshot?(options?: {
    path?: string;
    fullPage?: boolean;
    type?: "png" | "jpeg";
  }): Promise<Uint8Array>;
  keyboard?: {
    type(text: string): Promise<void>;
    press(key: string): Promise<void>;
  };
  waitForTimeout?(timeout: number): Promise<void>;
  close?(): Promise<void>;
  isClosed?(): boolean;
}

export type StudioPlaywrightContext = {
  newPage(): Promise<StudioPage>;
  pages?(): StudioPage[];
  close(): Promise<void>;
  on?(event: "close", listener: () => void): unknown;
};

export type StudioPlaywrightBrowser = {
  newContext(options: {
    viewport?: { width: number; height: number };
    acceptDownloads?: boolean;
    storageState?: BrowserProfileStorage;
  }): Promise<StudioPlaywrightContext>;
  close(): Promise<void>;
  on?(event: "disconnected", listener: () => void): unknown;
};

export type StudioPlaywrightRuntime = {
  chromium: {
    launch(options: {
      headless: boolean;
      args?: string[];
      executablePath?: string;
    }): Promise<StudioPlaywrightBrowser>;
    launchPersistentContext(
      userDataDir: string,
      options: {
        headless: boolean;
        args?: string[];
        viewport?: { width: number; height: number };
        acceptDownloads?: boolean;
        executablePath?: string;
      },
    ): Promise<StudioPlaywrightContext>;
  };
};

export type StudioResolvedProfile =
  | {
      kind: "persistent";
      id: string;
      name?: string;
      userDataDir: string;
    }
  | {
      kind: "snapshot";
      id: string;
      name?: string;
      storageState: BrowserProfileStorage;
    }
  | {
      kind: "existing-chrome";
      selectedTarget: string;
      cdpUrl?: string;
      cdp?: Cdp;
    };

export type StudioOpenSessionOptions = {
  settings: StudioSettings;
  profile: StudioResolvedProfile;
  browserDownloadsEnabled?: boolean;
  needsHumanDir?: string;
  executablePath?: string;
};

export type StudioDownloadOptions = {
  destinationPath: string;
  allowedExtensions?: readonly string[];
  timeoutMs?: number;
  maxBytes?: number;
  overwrite?: boolean;
  browserDownloadsEnabled?: boolean;
};

export type StudioDownloadResult = {
  path: string;
  sizeBytes: number;
  suggestedFilename: string;
};

/** Shared dependency bag accepted by all Google AI Ultra surface drivers. */
export type StudioSurfaceDeps = {
  needsHumanDir?: string;
  browserDownloadsEnabled?: boolean;
  overwriteOutput?: boolean;
  pollIntervalMs?: number;
  navigationTimeoutMs?: number;
  actionTimeoutMs?: number;
  generationTimeoutMs?: number;
  downloadTimeoutMs?: number;
  signal?: AbortSignal;
};

export type StudioUiTarget =
  | string
  | RegExp
  | {
      role?: StudioAriaRole;
      name: string | RegExp;
      exact?: boolean;
    };

export const DEFAULT_STUDIO_VIEWPORT = { width: 1440, height: 900 } as const;
const DEFAULT_LAUNCH_TIMEOUT_MS = 30_000;
const DEFAULT_ACTION_TIMEOUT_MS = 10_000;
const DEFAULT_DOWNLOAD_TIMEOUT_MS = 60_000;
const DEFAULT_MAX_DOWNLOAD_BYTES = 2 * 1024 * 1024 * 1024;
const SCREENSHOT_TIMEOUT_MS = 10_000;
const POLL_STEP_MS = 100;

const GOOGLE_AUTH_HOSTS = new Set([
  "accounts.google.com",
  "myaccount.google.com",
  "gds.google.com",
  "consent.google.com",
]);

/**
 * Read-only DOM probe for Google sign-in, 2FA/Passkey, CAPTCHA/bot verification,
 * and quota/access walls. Never clicks, fills, or modifies page state.
 */
const GOOGLE_AUTH_PROBE = String.raw`(() => {
  const visible = (el) => {
    if (!el || el.hidden || el.getAttribute('aria-hidden') === 'true' || !el.getClientRects().length) {
      return false;
    }
    const style = getComputedStyle(el);
    return style.visibility !== 'hidden' && style.visibility !== 'collapse' && style.display !== 'none';
  };
  const norm = (el) => ((el && el.textContent) || '').replace(/\s+/g, ' ').trim();
  const captchaFrame = [...document.querySelectorAll('iframe')].some((el) =>
    visible(el) && /captcha|recaptcha|hcaptcha|turnstile|arkoselabs/i.test(el.getAttribute('src') || ''));
  const headings = [...document.querySelectorAll('h1,h2,h3,[role="heading"],[role="dialog"],[role="alert"]')]
    .filter(visible)
    .map(norm)
    .filter(Boolean);
  const bodySnippet = ((document.body && document.body.innerText) || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 4000);
  const challengeText = headings.some((t) =>
    /(verify (?:you are|you're) human|verify it'?s you|unusual traffic|complete the security check|security verification|are you a robot|i'?m not a robot)/i.test(t)
  ) || /(unusual traffic from your computer network|our systems have detected unusual traffic)/i.test(bodySnippet);
  const verificationField = [...document.querySelectorAll('input')].some((el) =>
    visible(el) && (
      el.autocomplete === 'one-time-code' ||
      /^(totpPin|idvPin|verificationCode|verification-code|security_code|otp|otp-code)$/i.test(el.name || '') ||
      /(verification code|2-step|security code|passkey|authenticator)/i.test(el.getAttribute('aria-label') || '')
    )
  ) || headings.some((t) => /(2-step verification|confirm it'?s you|use your passkey|tap yes on your phone)/i.test(t));
  const loginGate = headings.some((t) =>
    /^(sign in|sign in with google|choose an account|use another account|sign in to continue)$/i.test(t)
  );
  const quotaWall = headings.some((t) =>
    /(out of credits|no credits remaining|upgrade to google ai ultra|subscribe to google ai|usage limit reached|daily limit reached|you'?ve reached your limit)/i.test(t)
  ) || /(you have run out of (?:flow )?credits|you'?ve reached your (?:daily |5-hour )?(?:usage |compute )?limit)/i.test(bodySnippet);
  const accessWall = headings.some((t) =>
    /(not available in your country|not supported in your region|join the waitlist|access denied|you don'?t have access)/i.test(t)
  );
  return {
    href: location.href,
    origin: location.origin,
    hostname: location.hostname,
    path: location.pathname,
    captchaFrame,
    challengeText,
    verificationField,
    loginGate,
    quotaWall,
    accessWall,
  };
})()`;

type GoogleAuthProbeResult = {
  href?: string;
  origin?: string;
  hostname?: string;
  path?: string;
  captchaFrame?: boolean;
  challengeText?: boolean;
  verificationField?: boolean;
  loginGate?: boolean;
  quotaWall?: boolean;
  accessWall?: boolean;
};

function parseUrlSafe(raw: string): URL | undefined {
  try {
    return new URL(raw);
  } catch {
    return undefined;
  }
}

function normalizeExtension(ext: string): string {
  const cleaned = ext.trim().toLowerCase();
  if (!cleaned) return "";
  return cleaned.startsWith(".") ? cleaned : `.${cleaned}`;
}

function normalizeProfileKey(userDataDir: string): string {
  return process.platform === "win32" ? userDataDir.toLowerCase() : userDataDir;
}

async function fileExists(targetPath: string): Promise<boolean> {
  try {
    await access(targetPath);
    return true;
  } catch {
    return false;
  }
}

function checkAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    const reason = signal.reason;
    throw reason instanceof Error ? reason : new Error("Studio operation was cancelled.");
  }
}

async function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  checkAborted(signal);
  if (ms <= 0) return;
  await sleep(ms, undefined, signal ? { signal } : undefined);
}

/**
 * Saves a diagnostic screenshot to `<needsHumanDir>/needs-human-<kind>-<id>.png`
 * using atomic writes so the owner can see the exact gate that blocked automation.
 */
export async function captureStudioNeedsHumanScreenshot(
  page: StudioPage,
  needsHumanDir: string | undefined,
  kind: StudioNeedsHumanKind,
): Promise<string | undefined> {
  if (!needsHumanDir || !page.screenshot) return undefined;
  const bytes = await withTimeout(
    page.screenshot({ type: "png", fullPage: false }),
    SCREENSHOT_TIMEOUT_MS,
    "Capture needs-human screenshot",
  ).catch(() => undefined);
  if (!bytes || bytes.length === 0) return undefined;
  const destination = join(needsHumanDir, `needs-human-${kind}-${randomUUID()}.png`);
  try {
    await writeFileAtomic(destination, bytes, { mode: 0o600 });
    return destination;
  } catch {
    return undefined;
  }
}

function classifyGoogleGate(
  currentUrl: string,
  surfaceUrl: string,
  probe: GoogleAuthProbeResult | undefined,
  allowedHosts: readonly string[],
): { kind: StudioNeedsHumanKind; reason: string; url: string } | null {
  const effectiveUrl = probe?.href || currentUrl || surfaceUrl;
  const parsed = parseUrlSafe(effectiveUrl);
  const surfaceParsed = parseUrlSafe(surfaceUrl);
  const hostname = (probe?.hostname || parsed?.hostname || "").toLowerCase();
  const pathname = probe?.path || parsed?.pathname || "";

  if (probe?.captchaFrame || probe?.challengeText || /\/sorry(?:\/|$)/i.test(pathname)) {
    return {
      kind: "challenge",
      reason:
        "Google presented a CAPTCHA or security verification challenge. Complete it in the visible Bycoda browser profile.",
      url: effectiveUrl,
    };
  }

  if (
    probe?.verificationField ||
    /\/challenge\/(?:totp|dp|sk|webauthn|ipp|iap|az|ootp)(?:\/|$)/i.test(pathname)
  ) {
    return {
      kind: "verification",
      reason:
        "Google requested 2-Step Verification or Passkey confirmation. Complete verification in the visible Bycoda browser profile.",
      url: effectiveUrl,
    };
  }

  if (
    GOOGLE_AUTH_HOSTS.has(hostname) ||
    /\/(?:servicelogin|signin|v3\/signin|accountchooser|interactivelogin|login|authwall)(?:\/|$)/i.test(
      pathname,
    ) ||
    probe?.loginGate
  ) {
    return {
      kind: "login",
      reason:
        "Google sign-in is required for this Studio profile. Sign in using the visible Bycoda browser profile and retry.",
      url: effectiveUrl,
    };
  }

  if (probe?.quotaWall) {
    return {
      kind: "quota",
      reason:
        "Google AI Ultra quota or Flow credit limit was reached on this surface. Inspect usage in the visible profile before retrying.",
      url: effectiveUrl,
    };
  }

  if (probe?.accessWall) {
    return {
      kind: "unexpected_screen",
      reason:
        "This Google AI Ultra surface reported an access or regional availability wall. Review the visible browser profile.",
      url: effectiveUrl,
    };
  }

  if (hostname) {
    const permitted = new Set(allowedHosts.map((host) => host.toLowerCase()));
    if (surfaceParsed?.hostname) permitted.add(surfaceParsed.hostname.toLowerCase());
    if (!permitted.has(hostname)) {
      return {
        kind: "unexpected_screen",
        reason: `Browser navigated to unexpected host "${hostname}" instead of the requested Google surface.`,
        url: effectiveUrl,
      };
    }
  }

  return null;
}

/**
 * Verifies that the page is authenticated on an allowed Google AI Ultra host and
 * free of login redirects, 2FA/Passkey prompts, CAPTCHA challenges, or quota/access walls.
 * Throws `StudioNeedsHumanError` (with screenshot when `needsHumanDir` is set) if blocked.
 */
export async function assertAuthenticatedGooglePage(
  page: StudioPage,
  surfaceUrl: string,
  needsHumanDir?: string,
  options?: {
    allowedHosts?: readonly string[];
    timeoutMs?: number;
  },
): Promise<void> {
  const allowedHosts = options?.allowedHosts ?? GOOGLE_ULTRA_ALLOWED_HOSTS;
  const currentUrl = page.url();
  const probe = await withTimeout(
    page.evaluate<GoogleAuthProbeResult | undefined>(GOOGLE_AUTH_PROBE),
    options?.timeoutMs ?? DEFAULT_ACTION_TIMEOUT_MS,
    "Inspect Google authentication state",
  ).catch(() => undefined);

  const hit = classifyGoogleGate(currentUrl, surfaceUrl, probe, allowedHosts);
  if (!hit) return;

  const screenshotPath = await captureStudioNeedsHumanScreenshot(page, needsHumanDir, hit.kind);
  throw new StudioNeedsHumanError({
    kind: hit.kind,
    reason: hit.reason,
    url: hit.url,
    screenshotPath,
  });
}

/**
 * Captures a browser download triggered by `trigger`, enforces `browserDownloadsEnabled`,
 * validates extension and non-empty file size, and atomically publishes to `destinationPath`.
 */
export async function waitForDownload(
  page: StudioPage,
  trigger: () => Promise<void>,
  options: StudioDownloadOptions,
): Promise<StudioDownloadResult> {
  if (options.browserDownloadsEnabled === false) {
    throw new Error(
      "STUDIO_DOWNLOADS_DISABLED: Browser downloads are disabled in Bycoda settings. Enable browser downloads to capture Studio media.",
    );
  }
  const destinationPath = options.destinationPath.trim();
  if (!destinationPath) {
    throw new Error("Download destinationPath must be a non-empty path.");
  }

  const overwrite = options.overwrite ?? false;
  if (!overwrite && (await fileExists(destinationPath))) {
    throw new Error(
      `Refusing to overwrite existing file at "${destinationPath}". Pass overwrite: true to replace it.`,
    );
  }

  const timeoutMs = options.timeoutMs ?? DEFAULT_DOWNLOAD_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_DOWNLOAD_BYTES;
  const allowedExts = options.allowedExtensions?.map(normalizeExtension).filter(Boolean);

  const downloadPromise = page.waitForEvent("download", { timeout: timeoutMs });
  // Attach rejection handler immediately so a failure in `trigger()` never leaves an unhandled rejection.
  void downloadPromise.catch(() => undefined);

  await withTimeout(trigger(), timeoutMs, "Trigger Studio download");
  const download = await withTimeout(downloadPromise, timeoutMs, "Wait for Studio download");

  const failureReason = download.failure ? await download.failure() : null;
  if (failureReason) {
    throw new Error(`Browser download failed: ${failureReason}`);
  }

  const suggestedFilename = download.suggestedFilename() || "download";
  const suggestedExt = normalizeExtension(extname(suggestedFilename));
  const destExt = normalizeExtension(extname(destinationPath));

  if (allowedExts && allowedExts.length > 0) {
    const matched =
      (suggestedExt && allowedExts.includes(suggestedExt)) ||
      (!suggestedExt && destExt && allowedExts.includes(destExt));
    if (!matched) {
      await download.cancel?.().catch(() => undefined);
      throw new Error(
        `Unexpected download file type "${suggestedFilename}". Allowed extensions: ${allowedExts.join(", ")}.`,
      );
    }
  }

  const destinationDir = dirname(destinationPath);
  await mkdir(destinationDir, { recursive: true });
  const tempPath = join(destinationDir, `.studio-dl-${process.pid}-${randomUUID()}.tmp`);

  try {
    await withTimeout(download.saveAs(tempPath), timeoutMs, "Save Studio download");
    const info = await stat(tempPath);
    if (!info.isFile() || info.size <= 0) {
      throw new Error(`Downloaded file "${suggestedFilename}" is empty.`);
    }
    if (info.size > maxBytes) {
      throw new Error(
        `Downloaded file "${suggestedFilename}" (${info.size} bytes) exceeds maximum allowed size (${maxBytes} bytes).`,
      );
    }
    if (!overwrite && (await fileExists(destinationPath))) {
      throw new Error(
        `Refusing to overwrite existing file at "${destinationPath}". Pass overwrite: true to replace it.`,
      );
    }
    await renameWithRetry(tempPath, destinationPath);
    return {
      path: destinationPath,
      sizeBytes: info.size,
      suggestedFilename,
    };
  } catch (error) {
    await unlink(tempPath).catch(() => undefined);
    throw error;
  }
}

function locatorsForTarget(page: StudioPage, target: StudioUiTarget): StudioLocator[] {
  if (typeof target === "string" || target instanceof RegExp) {
    return [
      page.getByRole("button", { name: target }),
      page.getByRole("tab", { name: target }),
      page.getByRole("menuitem", { name: target }),
      page.getByRole("option", { name: target }),
      page.getByRole("radio", { name: target }),
      page.getByRole("switch", { name: target }),
      page.getByRole("checkbox", { name: target }),
      page.getByLabel(target),
      page.getByText(target),
    ];
  }
  const exact = target.exact;
  if (target.role) {
    return [
      page.getByRole(target.role, { name: target.name, ...(exact !== undefined ? { exact } : {}) }),
      page.getByLabel(target.name, exact !== undefined ? { exact } : undefined),
    ];
  }
  return [
    page.getByLabel(target.name, exact !== undefined ? { exact } : undefined),
    page.getByText(target.name, exact !== undefined ? { exact } : undefined),
  ];
}

async function findFirstVisibleLocator(
  locators: readonly StudioLocator[],
): Promise<StudioLocator | undefined> {
  for (const locator of locators) {
    const first = locator.first();
    try {
      const count = await first.count();
      if (count <= 0) continue;
      if (await first.isVisible()) return first;
    } catch {
      /* Candidate selector absent on this DOM version; continue to next fallback. */
    }
  }
  return undefined;
}

function describeTargets(targets: readonly StudioUiTarget[]): string {
  return targets
    .map((target) => {
      if (typeof target === "string") return `"${target}"`;
      if (target instanceof RegExp) return target.toString();
      const name = typeof target.name === "string" ? `"${target.name}"` : target.name.toString();
      return target.role ? `${target.role}:${name}` : name;
    })
    .join(", ");
}

/**
 * Finds the first visible control matching accessibility-first targets (ARIA role, label, or text)
 * and clicks it within an explicit deadline.
 */
export async function clickByRoleOrLabel(
  page: StudioPage,
  candidates: readonly StudioUiTarget[],
  options?: {
    timeoutMs?: number;
    optional?: boolean;
    signal?: AbortSignal;
  },
): Promise<boolean> {
  const timeoutMs = options?.timeoutMs ?? DEFAULT_ACTION_TIMEOUT_MS;
  const startedAt = monotonicNow();
  const locators = candidates.flatMap((candidate) => locatorsForTarget(page, candidate));

  while (true) {
    checkAborted(options?.signal);
    const hit = await findFirstVisibleLocator(locators);
    if (hit) {
      const remaining = Math.max(500, timeoutMs - elapsedSince(startedAt));
      await withTimeout(hit.click({ timeout: remaining }), remaining, "Click UI control");
      return true;
    }
    if (elapsedSince(startedAt) >= timeoutMs) {
      if (options?.optional) return false;
      throw new TimeoutError(`Find clickable control (${describeTargets(candidates)})`, timeoutMs);
    }
    await sleepAbortable(
      Math.min(POLL_STEP_MS, timeoutMs - elapsedSince(startedAt)),
      options?.signal,
    );
  }
}

/**
 * Locates a prompt input via ARIA textbox role, label, placeholder, or contenteditable fallback
 * and populates it reliably within an explicit deadline.
 */
export async function fillPromptBox(
  page: StudioPage,
  text: string,
  options?: {
    labels?: readonly (string | RegExp)[];
    placeholders?: readonly (string | RegExp)[];
    timeoutMs?: number;
    signal?: AbortSignal;
  },
): Promise<void> {
  const timeoutMs = options?.timeoutMs ?? DEFAULT_ACTION_TIMEOUT_MS;
  const startedAt = monotonicNow();
  const labels = options?.labels ?? [/prompt/i, /describe/i, /ask/i, /enter/i];
  const placeholders = options?.placeholders ?? [/prompt/i, /describe/i, /ask/i, /type/i];

  const locators: StudioLocator[] = [
    ...labels.map((name) => page.getByRole("textbox", { name })),
    ...labels.map((name) => page.getByLabel(name)),
    ...placeholders.map((name) => page.getByPlaceholder(name)),
    page.getByRole("textbox"),
    page.locator('textarea, [contenteditable="true"][role="textbox"], [contenteditable="true"]'),
  ];

  while (true) {
    checkAborted(options?.signal);
    const hit = await findFirstVisibleLocator(locators);
    if (hit) {
      const remaining = Math.max(500, timeoutMs - elapsedSince(startedAt));
      await withTimeout(hit.fill(text, { timeout: remaining }), remaining, "Fill prompt box");
      return;
    }
    if (elapsedSince(startedAt) >= timeoutMs) {
      throw new TimeoutError("Find prompt input box", timeoutMs);
    }
    await sleepAbortable(
      Math.min(POLL_STEP_MS, timeoutMs - elapsedSince(startedAt)),
      options?.signal,
    );
  }
}

/**
 * Selects an option from a combobox/dropdown/segmented control using ARIA roles and visible labels.
 * Supports both direct visible options (tabs/radios/chips) and menu-backed dropdowns.
 */
export async function selectOptionByLabel(
  page: StudioPage,
  controlCandidates: readonly StudioUiTarget[],
  optionCandidates: readonly StudioUiTarget[],
  options?: {
    timeoutMs?: number;
    optional?: boolean;
    signal?: AbortSignal;
  },
): Promise<boolean> {
  const timeoutMs = options?.timeoutMs ?? DEFAULT_ACTION_TIMEOUT_MS;
  const optionTargets: StudioUiTarget[] = optionCandidates.flatMap<StudioUiTarget>((candidate) =>
    typeof candidate === "string" || candidate instanceof RegExp
      ? [
          { role: "option", name: candidate },
          { role: "menuitemradio", name: candidate },
          { role: "menuitem", name: candidate },
          { role: "radio", name: candidate },
          { role: "tab", name: candidate },
          { role: "button", name: candidate },
          candidate,
        ]
      : [candidate],
  );

  // If the option is already directly visible (e.g. radio chip or tab), select it without reopening.
  const directLocators = optionTargets.flatMap((target) => locatorsForTarget(page, target));
  const alreadyVisible = await findFirstVisibleLocator(directLocators);
  if (alreadyVisible) {
    await withTimeout(
      alreadyVisible.click({ timeout: timeoutMs }),
      timeoutMs,
      "Select visible option",
    );
    return true;
  }

  if (controlCandidates.length > 0) {
    const opened = await clickByRoleOrLabel(page, controlCandidates, {
      timeoutMs,
      optional: options?.optional,
      signal: options?.signal,
    });
    if (!opened) return false;
  }

  return clickByRoleOrLabel(page, optionTargets, {
    timeoutMs,
    optional: options?.optional,
    signal: options?.signal,
  });
}

/**
 * Uploads one or more local workspace files to a file input (clicking an optional accessible
 * trigger button first when the input is revealed lazily).
 */
export async function uploadFilesToInput(
  page: StudioPage,
  files: readonly string[],
  options?: {
    inputSelector?: string;
    triggerCandidates?: readonly StudioUiTarget[];
    timeoutMs?: number;
    signal?: AbortSignal;
  },
): Promise<void> {
  const cleaned = files.map((file) => file.trim()).filter(Boolean);
  if (cleaned.length === 0) {
    throw new Error("uploadFilesToInput requires at least one non-empty file path.");
  }
  const timeoutMs = options?.timeoutMs ?? DEFAULT_ACTION_TIMEOUT_MS;
  const startedAt = monotonicNow();
  const selector = options?.inputSelector ?? 'input[type="file"]';

  let input = page.locator(selector).first();
  let count = await input.count().catch(() => 0);

  if (count <= 0 && options?.triggerCandidates && options.triggerCandidates.length > 0) {
    await clickByRoleOrLabel(page, options.triggerCandidates, {
      timeoutMs,
      optional: true,
      signal: options.signal,
    });
  }

  while (true) {
    checkAborted(options?.signal);
    input = page.locator(selector).first();
    count = await input.count().catch(() => 0);
    if (count > 0) {
      const remaining = Math.max(500, timeoutMs - elapsedSince(startedAt));
      await withTimeout(
        input.setInputFiles(cleaned.length === 1 ? cleaned[0] : cleaned, { timeout: remaining }),
        remaining,
        "Upload files to input",
      );
      return;
    }
    if (elapsedSince(startedAt) >= timeoutMs) {
      throw new TimeoutError(`Find file input (${selector})`, timeoutMs);
    }
    await sleepAbortable(
      Math.min(POLL_STEP_MS, timeoutMs - elapsedSince(startedAt)),
      options?.signal,
    );
  }
}

export type WaitForGenerationOptions<T> = {
  surfaceUrl: string;
  needsHumanDir?: string;
  timeoutMs: number;
  pollIntervalMs?: number;
  label?: string;
  signal?: AbortSignal;
  /** Returns a truthy value once generation is complete; undefined/false keeps polling. */
  isReady: (page: StudioPage) => Promise<T | false | undefined | null>;
  /** Optional surface-specific failure check returning an error message. */
  detectFailure?: (page: StudioPage) => Promise<string | undefined>;
};

const GENERIC_GENERATION_FAILURE_PROBE = String.raw`(() => {
  const visible = (el) => {
    if (!el || el.hidden || el.getAttribute('aria-hidden') === 'true' || !el.getClientRects().length) {
      return false;
    }
    const style = getComputedStyle(el);
    return style.visibility !== 'hidden' && style.visibility !== 'collapse' && style.display !== 'none';
  };
  const alerts = [...document.querySelectorAll('[role="alert"],[aria-live="assertive"],[data-error="true"]')]
    .filter(visible)
    .map((el) => (el.textContent || '').replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  for (const text of alerts) {
    if (/(generation failed|failed to generate|something went wrong|unable to generate|policy violation|violates our policies|content policy)/i.test(text)) {
      return text.slice(0, 300);
    }
  }
  return '';
})()`;

/**
 * Polls a Google AI Ultra surface until `isReady` succeeds, aborting immediately on
 * authentication/CAPTCHA/quota walls (`StudioNeedsHumanError`), explicit surface errors,
 * cancellation, or deadline expiration.
 */
export async function waitForGenerationComplete<T>(
  page: StudioPage,
  options: WaitForGenerationOptions<T>,
): Promise<T> {
  const startedAt = monotonicNow();
  const pollIntervalMs = options.pollIntervalMs ?? 1_000;
  const label = options.label ?? "Studio generation";

  while (true) {
    checkAborted(options.signal);
    await assertAuthenticatedGooglePage(page, options.surfaceUrl, options.needsHumanDir);

    const surfaceFailure = options.detectFailure
      ? await options.detectFailure(page)
      : await page.evaluate<string>(GENERIC_GENERATION_FAILURE_PROBE).catch(() => "");
    if (surfaceFailure) {
      throw new Error(`${label} failed: ${surfaceFailure}`);
    }

    const ready = await options.isReady(page);
    if (ready !== false && ready !== undefined && ready !== null) {
      return ready;
    }

    const elapsed = elapsedSince(startedAt);
    if (elapsed >= options.timeoutMs) {
      throw new TimeoutError(label, options.timeoutMs);
    }
    const waitMs = Math.min(pollIntervalMs, Math.max(1, options.timeoutMs - elapsed));
    await sleepAbortable(waitMs, options.signal);
  }
}

/**
 * Adapts Bycoda's CDP `BrowserPage` (from `attachExistingChrome`) into a `StudioPage`
 * so `existing-chrome` sessions run through the exact same surface drivers.
 */
function cdpStudioLocator(page: BrowserPage, resolverExpression: string): StudioLocator {
  const make = (indexExpr: string): StudioLocator => ({
    first: () => make("0"),
    last: () => make("matches.length - 1"),
    nth: (index: number) => make(String(index)),
    count: async () =>
      page.evaluate<number>(
        `(() => { const matches = ${resolverExpression}; return matches.length; })()`,
      ),
    isVisible: async () =>
      page.evaluate<boolean>(
        `(() => { const matches = ${resolverExpression}; const el = matches[${indexExpr}]; return Boolean(el && !el.hidden && el.getClientRects && el.getClientRects().length); })()`,
      ),
    click: async () => {
      const ok = await page.evaluate<boolean>(
        `(() => { const matches = ${resolverExpression}; const el = matches[${indexExpr}]; if (!el) return false; el.click(); return true; })()`,
      );
      if (!ok) throw new Error("Target element not found in existing Chrome tab.");
    },
    fill: async (value: string) => {
      const ok = await page.evaluate<boolean>(
        `(() => { const matches = ${resolverExpression}; const el = matches[${indexExpr}]; if (!el) return false; el.focus(); if ('value' in el) { el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); } else { el.textContent = ${JSON.stringify(value)}; el.dispatchEvent(new Event('input', { bubbles: true })); } return true; })()`,
      );
      if (!ok) throw new Error("Target input not found in existing Chrome tab.");
    },
    setInputFiles: async (files: string | string[]) => {
      const list = Array.isArray(files) ? files : [files];
      await page.setFiles('input[type="file"]', list);
    },
    textContent: async () =>
      page.evaluate<string | null>(
        `(() => { const matches = ${resolverExpression}; const el = matches[${indexExpr}]; return el ? el.textContent : null; })()`,
      ),
  });
  return make("0");
}

function matcherExpr(matcher?: string | RegExp, exact?: boolean): string {
  if (matcher === undefined) return "() => true";
  if (matcher instanceof RegExp) {
    return `(v) => new RegExp(${JSON.stringify(matcher.source)}, ${JSON.stringify(matcher.flags)}).test(v)`;
  }
  return exact
    ? `(v) => v.trim() === ${JSON.stringify(matcher.trim())}`
    : `(v) => v.toLowerCase().includes(${JSON.stringify(matcher.toLowerCase())})`;
}

function adaptCdpSessionToStudioPage(session: BrowserSession): StudioPage {
  let lastUrl = "about:blank";
  let closed = false;
  const page = session.page;
  const queryByAccessibleName = (selector: string, name?: string | RegExp, exact?: boolean) =>
    `[...document.querySelectorAll(${JSON.stringify(selector)})].filter((el) => { const label = (el.getAttribute('aria-label') || el.textContent || el.getAttribute('placeholder') || '').replace(/\\s+/g, ' ').trim(); return (${matcherExpr(name, exact)})(label); })`;

  return {
    url: () => lastUrl,
    goto: async (url: string) => {
      await page.goto(url);
      lastUrl = (await page.evaluate<string>("location.href").catch(() => url)) || url;
    },
    evaluate: <T>(expression: string) => page.evaluate<T>(expression),
    locator: (selector: string) =>
      cdpStudioLocator(page, `[...document.querySelectorAll(${JSON.stringify(selector)})]`),
    getByRole: (role, options) => {
      const roleSelector =
        role === "button"
          ? 'button, [role="button"]'
          : role === "textbox"
            ? 'textarea, input[type="text"], [role="textbox"], [contenteditable="true"]'
            : role === "link"
              ? 'a, [role="link"]'
              : `[role="${role}"]`;
      return cdpStudioLocator(
        page,
        queryByAccessibleName(roleSelector, options?.name, options?.exact),
      );
    },
    getByLabel: (text, options) =>
      cdpStudioLocator(
        page,
        queryByAccessibleName(
          "input, textarea, select, button, [aria-label]",
          text,
          options?.exact,
        ),
      ),
    getByPlaceholder: (text, options) =>
      cdpStudioLocator(
        page,
        `[...document.querySelectorAll('[placeholder]')].filter((el) => (${matcherExpr(text, options?.exact)})(el.getAttribute('placeholder') || ''))`,
      ),
    getByText: (text, options) =>
      cdpStudioLocator(
        page,
        `[...document.querySelectorAll('button, a, span, div, p, li, label, [role]')].filter((el) => (${matcherExpr(text, options?.exact)})((el.textContent || '').replace(/\\s+/g, ' ').trim()))`,
      ),
    waitForEvent: async () => {
      throw new Error(
        "Direct Playwright download events are unavailable on existing-chrome CDP tabs. Use a persistent or snapshot Studio browser profile for media downloads.",
      );
    },
    screenshot: page.screenshot ? () => page.screenshot!() : undefined,
    close: async () => {
      if (closed) return;
      closed = true;
      await session.close();
    },
    isClosed: () => closed,
  };
}

/** Active background browser tab/session bound to one Studio job. */
export class StudioBrowserSession {
  private closed = false;

  constructor(
    readonly page: StudioPage,
    readonly options: {
      mode: StudioResolvedProfile["kind"];
      visibility: StudioBrowserVisibility;
      allowDesktop: boolean;
      browserDownloadsEnabled: boolean;
      needsHumanDir?: string;
    },
    private readonly release: () => Promise<void>,
  ) {}

  get visibility(): StudioBrowserVisibility {
    return this.options.visibility;
  }

  get allowDesktop(): boolean {
    return this.options.allowDesktop;
  }

  get browserDownloadsEnabled(): boolean {
    return this.options.browserDownloadsEnabled;
  }

  isClosed(): boolean {
    return this.closed;
  }

  async assertAuthenticated(surfaceUrl: string): Promise<void> {
    await assertAuthenticatedGooglePage(this.page, surfaceUrl, this.options.needsHumanDir);
  }

  async waitForDownload(
    trigger: () => Promise<void>,
    options: Omit<StudioDownloadOptions, "browserDownloadsEnabled">,
  ): Promise<StudioDownloadResult> {
    return waitForDownload(this.page, trigger, {
      ...options,
      browserDownloadsEnabled: this.options.browserDownloadsEnabled,
    });
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.release();
  }
}

type PersistentPoolEntry = {
  key: string;
  context?: StudioPlaywrightContext;
  visibility?: StudioBrowserVisibility;
  acceptDownloads?: boolean;
  activeTabs: number;
  /** Serializes context launch and final teardown per canonical userDataDir. */
  queue: Promise<void>;
};

export type StudioBrowserManagerOptions = {
  loadPlaywright?: () => Promise<StudioPlaywrightRuntime>;
  connectCdp?: (url: string) => Promise<Cdp>;
  attachChrome?: typeof attachExistingChrome;
  allowedHosts?: readonly string[];
  viewport?: { width: number; height: number };
  launchTimeoutMs?: number;
};

/**
 * Manages background integrated Chromium instances for Studio surfaces.
 * - Uses `--headless=new` when `visibility === "hidden"` (default).
 * - Never enables desktop/computer-use takeover unless explicitly configured.
 * - Serializes persistent profile lifecycle while allowing multiple concurrent tabs per profile.
 */
export class StudioBrowserManager {
  private readonly persistentPool = new Map<string, PersistentPoolEntry>();
  private readonly activeSessions = new Set<StudioBrowserSession>();
  private readonly allowedHosts: readonly string[];
  private readonly viewport: { width: number; height: number };
  private readonly launchTimeoutMs: number;

  constructor(private readonly options: StudioBrowserManagerOptions = {}) {
    this.allowedHosts = options.allowedHosts ?? GOOGLE_ULTRA_ALLOWED_HOSTS;
    this.viewport = options.viewport ?? DEFAULT_STUDIO_VIEWPORT;
    this.launchTimeoutMs = options.launchTimeoutMs ?? DEFAULT_LAUNCH_TIMEOUT_MS;
  }

  private async getPlaywright(): Promise<StudioPlaywrightRuntime> {
    if (!this.options.loadPlaywright) {
      throw new Error(
        "StudioBrowserManager requires a Playwright runtime loader (loadPlaywright) for persistent and snapshot profiles.",
      );
    }
    return withTimeout(
      this.options.loadPlaywright(),
      this.launchTimeoutMs,
      "Load Studio Playwright runtime",
    );
  }

  private enqueuePersistent<T>(
    key: string,
    task: (entry: PersistentPoolEntry) => Promise<T>,
  ): Promise<T> {
    let entry = this.persistentPool.get(key);
    if (!entry) {
      entry = { key, activeTabs: 0, queue: Promise.resolve() };
      this.persistentPool.set(key, entry);
    }
    const targetEntry = entry;
    const run = targetEntry.queue.then(() => task(targetEntry));
    // Keep the profile lock chain alive even if one operation rejects.
    targetEntry.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async openSession(options: StudioOpenSessionOptions): Promise<StudioBrowserSession> {
    const visibility: StudioBrowserVisibility = options.settings.visibility ?? "hidden";
    const allowDesktop = Boolean(options.settings.allowDesktop);
    const browserDownloadsEnabled = options.browserDownloadsEnabled ?? true;
    const headless = visibility === "hidden";
    const args = launchArgs(visibility);

    if (options.profile.kind === "existing-chrome") {
      const cdp =
        options.profile.cdp ??
        (options.profile.cdpUrl
          ? await withTimeout(
              (this.options.connectCdp ?? Cdp.connect)(options.profile.cdpUrl),
              this.launchTimeoutMs,
              "Connect to existing Chrome CDP",
            )
          : undefined);
      if (!cdp) {
        throw new Error("Existing Chrome mode requires a CDP connection or cdpUrl.");
      }
      const attach = this.options.attachChrome ?? attachExistingChrome;
      const attached = await withTimeout(
        attach(cdp, options.profile.selectedTarget, this.allowedHosts),
        this.launchTimeoutMs,
        "Attach existing Chrome tab",
      );
      const page = adaptCdpSessionToStudioPage(attached);
      let session!: StudioBrowserSession;
      session = new StudioBrowserSession(
        page,
        {
          mode: "existing-chrome",
          visibility,
          allowDesktop,
          browserDownloadsEnabled,
          needsHumanDir: options.needsHumanDir,
        },
        async () => {
          this.activeSessions.delete(session);
          await attached.close().catch(() => undefined);
        },
      );
      this.activeSessions.add(session);
      return session;
    }

    if (options.profile.kind === "snapshot") {
      const playwright = await this.getPlaywright();
      const browser = await withTimeout(
        playwright.chromium.launch({
          headless,
          args,
          ...(options.executablePath ? { executablePath: options.executablePath } : {}),
        }),
        this.launchTimeoutMs,
        "Launch Studio snapshot browser",
      );
      try {
        const context = await withTimeout(
          browser.newContext({
            viewport: this.viewport,
            acceptDownloads: browserDownloadsEnabled,
            storageState: options.profile.storageState,
          }),
          this.launchTimeoutMs,
          "Create Studio snapshot context",
        );
        const page = await withTimeout(
          context.newPage(),
          this.launchTimeoutMs,
          "Open Studio snapshot page",
        );
        let session!: StudioBrowserSession;
        session = new StudioBrowserSession(
          page,
          {
            mode: "snapshot",
            visibility,
            allowDesktop,
            browserDownloadsEnabled,
            needsHumanDir: options.needsHumanDir,
          },
          async () => {
            this.activeSessions.delete(session);
            await page.close?.().catch(() => undefined);
            await context.close().catch(() => undefined);
            await browser.close().catch(() => undefined);
          },
        );
        this.activeSessions.add(session);
        return session;
      } catch (error) {
        await browser.close().catch(() => undefined);
        throw error;
      }
    }

    // Persistent profile: serialize launch/teardown per canonical directory, allow multiple tabs.
    const userDataDir = options.profile.userDataDir;
    await mkdir(userDataDir, { recursive: true });
    const canonical = await realpath(userDataDir).catch(() => userDataDir);
    const key = normalizeProfileKey(canonical);

    const page = await this.enqueuePersistent(key, async (entry) => {
      if (
        entry.context &&
        (entry.visibility !== visibility || entry.acceptDownloads !== browserDownloadsEnabled)
      ) {
        if (entry.activeTabs > 0) {
          throw new Error(
            "The persistent Studio browser profile is already open with different visibility or download settings.",
          );
        }
        await entry.context.close().catch(() => undefined);
        entry.context = undefined;
      }

      if (!entry.context) {
        const playwright = await this.getPlaywright();
        const context = await withTimeout(
          playwright.chromium.launchPersistentContext(canonical, {
            headless,
            args,
            viewport: this.viewport,
            acceptDownloads: browserDownloadsEnabled,
            ...(options.executablePath ? { executablePath: options.executablePath } : {}),
          }),
          this.launchTimeoutMs,
          "Launch Studio persistent browser",
        );
        entry.context = context;
        entry.visibility = visibility;
        entry.acceptDownloads = browserDownloadsEnabled;
        context.on?.("close", () => {
          if (entry.context === context) {
            entry.context = undefined;
            entry.activeTabs = 0;
          }
        });
      }

      const tab = await withTimeout(
        entry.context.newPage(),
        this.launchTimeoutMs,
        "Open Studio persistent tab",
      );
      entry.activeTabs += 1;
      return tab;
    });

    let session!: StudioBrowserSession;
    session = new StudioBrowserSession(
      page,
      {
        mode: "persistent",
        visibility,
        allowDesktop,
        browserDownloadsEnabled,
        needsHumanDir: options.needsHumanDir,
      },
      async () => {
        this.activeSessions.delete(session);
        await page.close?.().catch(() => undefined);
        await this.enqueuePersistent(key, async (entry) => {
          entry.activeTabs = Math.max(0, entry.activeTabs - 1);
          if (entry.activeTabs === 0 && entry.context) {
            const closing = entry.context;
            entry.context = undefined;
            await closing.close().catch(() => undefined);
            this.persistentPool.delete(key);
          }
        });
      },
    );
    this.activeSessions.add(session);
    return session;
  }

  /** Cleanly closes all active tabs and persistent browser contexts managed by this instance. */
  async close(): Promise<void> {
    const sessions = Array.from(this.activeSessions);
    await Promise.allSettled(sessions.map((session) => session.close()));
    const keys = Array.from(this.persistentPool.keys());
    await Promise.allSettled(
      keys.map((key) =>
        this.enqueuePersistent(key, async (entry) => {
          if (entry.context) {
            const closing = entry.context;
            entry.context = undefined;
            entry.activeTabs = 0;
            await closing.close().catch(() => undefined);
          }
          this.persistentPool.delete(key);
        }),
      ),
    );
  }
}
