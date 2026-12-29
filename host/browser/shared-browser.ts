import { HostDomainRefusalError } from "../domains/context";
import type { BrowserProfiles, BrowserProfileStorage } from "./browser-profiles";
import { isBrowserDevelopmentAddress } from "../../src/shared/lib/browserProfile";
import {
  BROWSER_VIEWPORT_MAX_WIDTH,
  BROWSER_VIEWPORT_MAX_HEIGHT,
} from "../../src/shared/lib/browserViewport";
import { createHash, randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { elapsedSince, isoTimestamp, monotonicNow } from "../../src/shared/lib/time/timestamps";
import { inspectBrowserElement, type ElementInspection } from "./browser-annotation";
import {
  BrowserDownloads,
  type BrowserDownloadRecord,
  type PlaywrightDownload,
} from "./browser-downloads";
import type { BrowserAnnotationCapture } from "../../src/shared/lib/browserAnnotation";
import type { LeaseHolder } from "../../src/shared/model/host-contracts/native-devices";
import { applyBrowserInput } from "./browser-input";
import { readBrowserUploadFiles, type BrowserUploadFile } from "./browser-upload";
import {
  BROWSER_SCRIPT_TIMEOUT_MS,
  BROWSER_SCRIPTS_OFF,
  BROWSER_SCRIPTS_PROFILE,
  scriptSource,
  parseScriptParams,
  shapeScriptResult,
} from "./browser-agent-scripts";
import { TimeoutError, withTimeout } from "../../src/shared/lib/withTimeout";
import { truncateGraphemes } from "../../src/shared/lib/text/truncate";
import { browserDocument, type DocumentSession } from "./browser-document";
import { BrowserRefs } from "./browser-read";
import { BrowserScreencast, browserFrameCursor } from "./browser-screencast";
import { browserShadowMasks, type BrowserDomNode } from "./browser-shadow-masks";
import type { EmbeddedScope } from "./embedded/embedded-attach";
import type {
  EmbeddedCloseReason,
  EmbeddedEvent,
  EmbeddedHello,
  EmbeddedLink,
} from "./embedded/embedded-link";
import { seedEmbeddedPage } from "./embedded/embedded-seed";
import { EmbeddedTransport, type CdpTransport } from "./embedded/embedded-transport";
import type {
  RuntimeLogSource,
  RuntimeLogLevel,
} from "../../src/features/host-tools/runtimeLogTypes";
import {
  runtimeLogDetails,
  runtimeLogPreview,
  type RuntimeLogsService,
} from "../execution/runtime-logs";

type ConsoleMessage = {
  text(): string;
  type(): string;
  args?(): {
    jsonValue(): Promise<unknown>;
    evaluate?(callback: (value: unknown) => unknown): Promise<unknown>;
  }[];
  location?(): { url: string; lineNumber: number; columnNumber: number };
};
type BrowserRequest = {
  url(): string;
  method?(): string;
  resourceType?(): string;
  failure?(): { errorText: string } | null;
};
type BrowserResponse = { url(): string; status(): number; statusText?(): string };
/** A JavaScript dialog the page opened; the page stays blocked until it is accepted or dismissed. */
type PageDialog = {
  type(): string;
  message(): string;
  defaultValue(): string;
  accept(promptText?: string): Promise<void>;
  dismiss(): Promise<void>;
};
type BrowserDialogInfo = {
  id: string;
  type: "alert" | "confirm" | "prompt";
  message: string;
  defaultValue?: string;
};
type HeldDialog = BrowserDialogInfo & {
  handle: PageDialog;
  timer: ReturnType<typeof setTimeout>;
};
const DIALOG_HOLD_MS = 120_000;
const WAIT_DEFAULT_MS = 10_000;
const WAIT_MAX_MS = 30_000;
const WAIT_POLL_MS = 100;
/** How long a new native page waits for the running operation of its scope. */
const ATTACH_WAIT_MS = 16_000;
const CONNECT_TIMEOUT_MS = 10_000;
/** Methods that work without a page, or that open or end one themselves. */
const PAGELESS_METHODS = new Set([
  "browser.status",
  "browser.claim",
  "browser.release",
  "browser.open",
  "browser.close",
  "browser.dialog",
]);
/** Refusal text carries a stable code prefix so agents can match it. */
const refuse = (code: string, message: string) => new Error(`${code}: ${message}`);
type PageEvents = {
  dialog: PageDialog;
  download: PlaywrightDownload;
  framenavigated: { parentFrame(): unknown };
  console: ConsoleMessage;
  pageerror: Error;
  requestfailed: BrowserRequest;
  response: BrowserResponse;
  close: undefined;
  crash: undefined;
};

type BrowserCdpSession = {
  send(
    method: "DOM.getDocument",
    params: { depth: number; pierce: boolean },
  ): Promise<{ root: BrowserDomNode }>;
  send(
    method: "DOM.getNodeForLocation",
    params: {
      x: number;
      y: number;
      includeUserAgentShadowDOM: boolean;
      ignorePointerEventsNone: boolean;
    },
  ): Promise<{ backendNodeId: number }>;
  send(
    method: "DOM.resolveNode",
    params: { backendNodeId: number; objectGroup: string },
  ): Promise<{ object: { objectId?: string } }>;
  send(
    method: "Runtime.callFunctionOn",
    params: {
      objectId: string;
      functionDeclaration: string;
      arguments: { value: number }[];
      objectGroup: string;
      silent: boolean;
    },
  ): Promise<{ result: { objectId?: string }; exceptionDetails?: unknown }>;
  send(
    method: "Runtime.getProperties",
    params: { objectId: string; ownProperties: boolean; generatePreview: boolean },
  ): Promise<{ result: { name: string; value?: { objectId?: string; value?: unknown } }[] }>;
  send(
    method: "DOM.describeNode",
    params: { objectId: string; depth: number; pierce: boolean },
  ): Promise<{ node: BrowserDomNode & { backendNodeId?: number } }>;
  send(method: "Runtime.releaseObjectGroup", params: { objectGroup: string }): Promise<unknown>;
  send(method: "DOM.enable"): Promise<unknown>;
  on?(event: string, listener: (payload: any) => void): unknown;
  detach(): Promise<void>;
};

type Page = {
  goBack?(options: { waitUntil: "commit"; timeout: number }): Promise<unknown>;
  goForward?(options: { waitUntil: "commit"; timeout: number }): Promise<unknown>;
  goto(url: string, options: { timeout: number; waitUntil?: "commit" }): Promise<unknown>;
  setViewportSize?(viewport: { width: number; height: number }): Promise<void>;
  url(): string;
  title?(): Promise<string>;
  emulateMedia?(options: { colorScheme: "light" | "dark" | null }): Promise<void>;
  screenshot(options: {
    type: "jpeg";
    quality: number;
    timeout: number;
    mask?: unknown[];
    maskColor?: string;
    style?: string;
    scale?: "css";
  }): Promise<Buffer>;
  context?: () => {
    newCDPSession(page: Page): Promise<BrowserCdpSession>;
    storageState?(): Promise<BrowserProfileStorage>;
  };
  evaluate?: {
    <T, A>(callback: (arg: A) => T, arg: A): Promise<T>;
    /** Source text, run through the DevTools protocol (not subject to the page CSP). */
    (expression: string): Promise<unknown>;
  };
  locator?: (selector: string) => unknown;
  on?: <K extends keyof PageEvents>(event: K, callback: (value: PageEvents[K]) => void) => unknown;
  off?: <K extends keyof PageEvents>(event: K, callback: (value: PageEvents[K]) => void) => unknown;
  mouse: {
    click(x: number, y: number, options?: { button?: "right"; clickCount?: number }): Promise<void>;
    wheel(x: number, y: number): Promise<void>;
    move?(x: number, y: number): Promise<void>;
    down?(options: { button: "left" | "middle" | "right"; clickCount?: number }): Promise<void>;
    up?(options: { button: "left" | "middle" | "right"; clickCount?: number }): Promise<void>;
  };
  keyboard: {
    type(text: string): Promise<void>;
    insertText?(text: string): Promise<void>;
    press(key: string): Promise<void>;
    down?(key: string): Promise<void>;
    up?(key: string): Promise<void>;
  };
};
type Browser = {
  newContext(options: {
    viewport: { width: number; height: number };
    acceptDownloads: boolean;
    storageState?: BrowserProfileStorage;
  }): Promise<{ newPage(): Promise<Page>; close?(): Promise<void> }>;
  close(): Promise<void>;
  on?(event: "disconnected", listener: () => void): unknown;
};
/** What `connectOverCDP` returns: a browser that already has its context and page. */
type ConnectedBrowser = {
  contexts(): { pages(): Page[] }[];
  close(): Promise<void>;
};
export type BrowserLoader = () => Promise<{
  chromium: {
    launch(options: { headless: boolean }): Promise<Browser>;
    connectOverCDP?(
      transport: CdpTransport,
      options: { noDefaults: boolean; timeout: number },
    ): Promise<ConnectedBrowser>;
  };
}>;
export type SharedBrowserOptions = {
  runtimeLogs?: RuntimeLogsService;
  logLabel?: string;
  keepAlive?: boolean;
  onIdleClosed?: () => void;
  profiles?: BrowserProfiles;
  downloadsDir?: string;
  downloads?: BrowserDownloads;
};
const fingerprint = (credential: string) => createHash("sha256").update(credential).digest("hex");
const DEFAULT_VIEWPORT = { width: 1280, height: 720 };

/** Bound screenshot memory and coordinate work before touching Chromium. */
/** Optional JPEG quality (20..80) a client may request for one-shot frames; default 65. */
function sharedBrowserFrameQuality(value: unknown): number {
  if (value === undefined) return 65;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 20 || value > 80)
    throw new Error("Invalid browser frame quality");
  return value;
}

export function sharedBrowserViewport(width: unknown, height: unknown) {
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    Number(width) < 240 ||
    Number(width) > BROWSER_VIEWPORT_MAX_WIDTH ||
    Number(height) < 240 ||
    Number(height) > BROWSER_VIEWPORT_MAX_HEIGHT
  )
    throw new Error("Browser viewport must be integer dimensions between 240x240 and 3840x2160.");
  return { width: Number(width), height: Number(height) };
}

// This self-contained function executes on a console argument handle in Chromium.
// Bound the returned value before Playwright serializes/transfers it to the host.
const browserArgumentValue = runtimeLogPreview;

/** Thrown for an address the shared browser cannot open; clients match this exact message. */
export const SHARED_BROWSER_INVALID_URL = "Enter a web address such as example.com.";

/**
 * People type addresses the way a browser bar accepts them ("www.google.com",
 * "localhost:3000"). A missing scheme becomes https, or http for a local or IP host.
 * Invalid addresses are rejected before the browser is started or navigated.
 */
export function sharedBrowserUrl(input: unknown) {
  if (typeof input !== "string" || input.length > 4096)
    throw new HostDomainRefusalError(
      "BROWSER_ADDRESS_INVALID",
      "validation",
      false,
      "Invalid browser URL",
    );
  const trimmed = input.trim();
  if (!trimmed || /\s/.test(trimmed))
    throw new HostDomainRefusalError(
      "BROWSER_ADDRESS_INVALID",
      "validation",
      false,
      SHARED_BROWSER_INVALID_URL,
    );
  const local =
    /^(localhost|127\.\d+\.\d+\.\d+|\[::1\]|(\d{1,3}\.){3}\d{1,3})(:\d+)?([/?#]|$)/i.test(trimmed);
  const candidate = /^[a-z][a-z\d+.-]*:\/\//i.test(trimmed)
    ? trimmed
    : `${local ? "http" : "https"}://${trimmed}`;
  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    throw new HostDomainRefusalError(
      "BROWSER_ADDRESS_INVALID",
      "validation",
      false,
      SHARED_BROWSER_INVALID_URL,
    );
  }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password)
    throw new HostDomainRefusalError(
      "BROWSER_ADDRESS_INVALID",
      "validation",
      false,
      "Use an HTTP(S) URL without credentials",
    );
  return url.href;
}

/** How long a recorder's fast request keeps every screencast picture acknowledged. */
const FAST_ACK_MS = 1000;
/** How long detached runaway-script recovery waits for an in-flight operation before preempting it. */
const RUNAWAY_DRAIN_WAIT_MS = 1_000;

/** The native page of the desktop's Browser panel. Playwright connects to it only when needed. */
type EmbeddedPage = {
  link: EmbeddedLink;
  transport?: EmbeddedTransport;
  /** Hands saved local storage to the first document of each origin. */
  seeding?: (event: EmbeddedEvent) => void;
};

/** One browser page of one scope, optionally seeded from an owner-approved profile: the desktop's
 * native page while one is attached, otherwise a page in the Host's own Chromium.
 * Mutations require a short lease. */
export class SharedBrowser {
  private browser?: Pick<Browser, "close">;
  private page?: Page;
  private maskSession?: BrowserCdpSession;
  private maskCache?: string[];
  private maskRevision = 0;
  private documentRoots = new Set<number>();
  private maskEvents = false;
  private screenshotMutations?: {
    marker: string;
    nodes: Set<number>;
    styleParents: Set<number>;
    glass: boolean;
    glassExpected: boolean;
  };
  /** `sessionId` is set only when an agent conversation claimed it (never for a person's panel). */
  private lease?: {
    owner: string;
    id: string;
    expiresAt: number;
    sessionId?: string;
    /** Page dialogs wait for this holder's answer instead of being dismissed at once. */
    dialogs?: boolean;
  };
  private busyToken?: object;
  private activeRun?: {
    page?: Page;
    generation: number;
    preempting: boolean;
    preempt: (error: Error) => void;
    aborted: Promise<never>;
    done: Promise<void>;
    finish: () => void;
    assertActive: () => void;
  };
  private pendingRunaway?: { page: Page; generation: number };
  private runawayDrain?: Promise<void>;
  private wakeRunawayWait?: () => void;
  private get busy() {
    return this.busyToken !== undefined;
  }
  private dialog?: HeldDialog;
  private readonly dialogWaiters = new Set<() => void>();
  private colorScheme: "light" | "dark" | "system" = "system";
  private lastFrame?: { documentId: string; data: string; width: number; height: number };
  private readonly refs = new BrowserRefs();
  private readonly downloads: BrowserDownloads;
  private readonly inputReceipts = new Map<
    string,
    { payload: string; result: ReturnType<SharedBrowser["status"]> }
  >();
  private lastUse = 0;
  private readonly screencast = new BrowserScreencast(() => ({
    stamp: this.documentId,
    ...this.viewport,
  }));
  private idleTimer?: ReturnType<typeof setInterval>;
  private navigationId = randomUUID();
  private documentId = randomUUID();
  private hoverObjects?: { session: BrowserCdpSession; group: string };
  private pageGeneration = 0;
  private profileId?: string;
  private profileOverride = false;
  private captureGeneration = 0;
  private viewport = { ...DEFAULT_VIEWPORT };
  private viewportEmulated = false;
  private embedded?: EmbeddedPage;
  /** Address and profile of a native page that went away; an agent's next call reopens it here. */
  private resume?: { url: string; profileId?: string };
  private preparing?: Promise<void>;
  private readonly releasing = new Set<Promise<void>>();
  private lockTimer?: ReturnType<typeof setTimeout>;
  private logSource?: RuntimeLogSource;
  private detachPageListeners?: () => void;
  private detachLogListeners?: () => void;
  private pendingConsoleCaptures = 0;
  private annotation?: {
    id: string;
    owner: string;
    leaseId: string;
    projectId: string;
    sessionId: string;
    navigationId: string;
    selection?: BrowserAnnotationCapture;
    point?: { x: number; y: number };
    inspection?: ElementInspection;
    depth?: number;
    traversal?: ("parent" | "child" | "previousSibling" | "nextSibling")[];
    nodeId?: string;
    maskRevision?: number;
    captures: Map<
      string,
      {
        selection: BrowserAnnotationCapture;
        point: { x: number; y: number };
        depth: number;
        traversal?: ("parent" | "child" | "previousSibling" | "nextSibling")[];
        inspection: ElementInspection;
        revision?: number;
      }
    >;
  };
  constructor(
    private readonly loader: BrowserLoader = async () => {
      // Keep optional runtime dependency out of the host bundle. Explicit setup:
      // install playwright in the host runtime, then `playwright install chromium`.
      const moduleName = "playwright";
      try {
        return (await import(/* @vite-ignore */ moduleName)) as Awaited<ReturnType<BrowserLoader>>;
      } catch {
        throw new HostDomainRefusalError(
          "BROWSER_SETUP_REQUIRED",
          "validation",
          false,
          "Shared browser requires Playwright on this host. Install playwright in the host runtime and run playwright install chromium, then retry. No automatic download was attempted.",
        );
      }
    },
    private readonly now = Date.now,
    private readonly options: SharedBrowserOptions = {},
  ) {
    this.downloads = options.downloads ?? new BrowserDownloads(now);
  }

  /** Recent captured, blocked, or failed browser downloads (newest first). */
  recentDownloads(limit?: number): BrowserDownloadRecord[] {
    return this.downloads.recent(limit);
  }

  /** Alias for recentDownloads() for callers inspecting browser download history. */
  listDownloads(limit?: number): BrowserDownloadRecord[] {
    return this.downloads.recent(limit);
  }

  async dispatchForSession(
    method: string,
    params: Record<string, unknown>,
    credential: string,
    options: { takeover?: boolean; holderSessionId?: string; dialogs?: boolean } = {},
    ownerProfileAccess = false,
  ) {
    if (method === "browser.claim" && typeof params.sessionId === "string")
      options = { ...options, holderSessionId: params.sessionId };
    // The upload root is injected by the Host for a conversation's tool call; it is never a
    // caller choice and never part of the page-facing parameters or input receipts.
    const { uploadRoot, downloadAuthorized, ...scoped } = params;
    params = scoped;
    const matches =
      this.logSource?.projectId === params.projectId &&
      this.logSource?.sessionId === params.sessionId &&
      this.logSource?.assistantThreadId === params.threadId;
    if (
      [
        "browser.frame",
        "browser.input",
        "browser.close",
        "browser.resize",
        "browser.dialog",
        "browser.wait",
        "browser.appearance",
        "browser.evaluate",
        "browser.download",
      ].includes(method) ||
      method === "browser.read" ||
      method.startsWith("browser.annotation.")
    ) {
      if (!matches)
        throw new HostDomainRefusalError(
          "BROWSER_NO_PAGE",
          "conflict",
          false,
          "Open a browser for this session before using it.",
        );
      const observe =
        method === "browser.frame" || method === "browser.read" || method === "browser.wait";
      if (!observe && (!this.lease || this.lease.expiresAt <= this.now()))
        throw new HostDomainRefusalError(
          "BROWSER_CONTROL_REQUIRED",
          "conflict",
          false,
          "Claim browser control before using it.",
        );
      if (!observe) this.requireLease(fingerprint(credential), params);
    }
    if (this.options.profiles && !ownerProfileAccess && method !== "browser.open") {
      const sessionControl = [
        "browser.status",
        "browser.claim",
        "browser.release",
        "browser.close",
      ].includes(method);
      await this.options.profiles.resolve(
        undefined,
        false,
        sessionControl ? undefined : this.profileId,
      );
    }
    const value = await this.run(method, params, credential, options, ownerProfileAccess, {
      agent: true,
      uploadRoot: typeof uploadRoot === "string" ? uploadRoot : undefined,
      downloadAuthorized:
        typeof downloadAuthorized === "function"
          ? async () => (await downloadAuthorized()) === true
          : undefined,
    });
    if (method === "browser.status" || method === "browser.claim" || method === "browser.release") {
      const profiles = ownerProfileAccess
        ? undefined
        : await this.options.profiles?.agentProfiles();
      const status = method === "browser.status" && profiles ? { ...value, profiles } : value;
      const granted =
        !this.profileId || !profiles || profiles.some(({ id }) => id === this.profileId);
      return matches && granted
        ? status
        : {
            ...status,
            ...(!granted ? { open: false } : {}),
            profileId: undefined,
            surface: undefined,
            embeddedId: undefined,
            url: null,
            logSourceId: undefined,
            navigationId: undefined,
            documentId: undefined,
            annotationId: undefined,
            dialog: null,
            downloads: undefined,
          };
    }
    return value;
  }

  /** Owner-client entry point. Page scripts and file uploads are agent-conversation only. */
  async dispatch(
    method: string,
    params: Record<string, unknown>,
    credential: string,
    options: { takeover?: boolean; holderSessionId?: string; dialogs?: boolean } = {},
    ownerProfileAccess = true,
  ) {
    if (
      method === "browser.evaluate" ||
      method === "browser.download" ||
      params.uploadRoot !== undefined ||
      (method === "browser.input" && params.kind === "upload")
    )
      throw refuse(
        "BROWSER_AGENT_ONLY",
        "Page scripts and file uploads are available only to an agent conversation.",
      );
    return this.run(method, params, credential, options, ownerProfileAccess, { agent: false });
  }

  private async run(
    method: string,
    params: Record<string, unknown>,
    credential: string,
    options: { takeover?: boolean; holderSessionId?: string; dialogs?: boolean },
    ownerProfileAccess: boolean,
    context: { agent: boolean; uploadRoot?: string; downloadAuthorized?: () => Promise<boolean> },
  ) {
    const receiptOwner = fingerprint(credential);
    let receiptKey: string | undefined;
    let receiptPayload: string | undefined;
    if (method === "browser.input" && params.requestId !== undefined) {
      if (
        typeof params.requestId !== "string" ||
        !params.requestId ||
        params.requestId.length > 128
      )
        throw new Error("Invalid browser input request ID");
      receiptKey = JSON.stringify([receiptOwner, params.requestId]);
      receiptPayload = JSON.stringify(params);
      const receipt = this.inputReceipts.get(receiptKey);
      if (receipt) {
        if (!this.lease || this.lease.expiresAt <= this.now())
          throw new HostDomainRefusalError(
            "BROWSER_CONTROL_REQUIRED",
            "conflict",
            false,
            "Claim browser control before changing it",
          );
        this.requireLease(receiptOwner, params);
        if (receipt.payload !== receiptPayload)
          throw new Error("Browser input request ID was reused with different input");
        return receipt.result;
      }
    }
    if (!PAGELESS_METHODS.has(method)) await this.preparePage(context.agent);
    // Live viewing waits outside the operation gate so input is never held behind it.
    if (
      method === "browser.frame" &&
      params.after !== undefined &&
      this.screencast.available(this.page)
    )
      return this.liveFrame(params, receiptOwner);
    // Answering a dialog and waiting run outside the operation gate: the dialog is what blocks the
    // in-flight operation, and a wait must not hold input behind it.
    if (method === "browser.dialog") return this.answerDialog(params, receiptOwner);
    if (method === "browser.wait") return this.waitFor(params, receiptOwner);
    if (this.busy || this.hasActiveRunaway())
      throw new HostDomainRefusalError(
        "BROWSER_BUSY",
        "conflict",
        true,
        "Shared browser is busy; retry after the current request",
      );
    const token = {};
    this.busyToken = token;
    let preempt!: (error: Error) => void;
    let finish!: () => void;
    const aborted = new Promise<never>((_, reject) => {
      preempt = reject;
    });
    aborted.catch(() => {});
    const done = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const activeRun = {
      page: this.page,
      generation: this.pageGeneration,
      preempting: false,
      preempt,
      aborted,
      done,
      finish,
      assertActive() {
        if (this.preempting) throw new Error("Browser operation preempted by runaway recovery.");
      },
    };
    this.activeRun = activeRun;
    try {
      const at = this.now();
      this.lastUse = at;
      if (this.lease && this.lease.expiresAt <= at) {
        this.lease = undefined;
        this.annotation = undefined;
        // The holder is gone and cannot answer; do not keep the page blocked.
        await this.dismissUnanswerable();
      }
      const owner = fingerprint(credential);
      if (method === "browser.status") {
        const liveFps = await this.options.profiles?.liveFrameRate().catch(() => undefined);
        return { ...this.status(owner), ...(liveFps === undefined ? {} : { liveFps }) };
      }
      if (method === "browser.claim") {
        if (this.lease && this.lease.owner !== owner) {
          if (!options.takeover)
            throw new HostDomainRefusalError(
              "BROWSER_CONTROL_HELD",
              "conflict",
              false,
              "Another client controls this browser. Use Claim control to take over.",
            );
          this.lease = undefined;
          this.annotation = undefined;
        }
        this.lease = {
          owner,
          id: this.lease?.id ?? randomUUID(),
          expiresAt: at + 30_000,
          sessionId: options.holderSessionId,
          dialogs:
            options.holderSessionId !== undefined ||
            options.dialogs === true ||
            params.dialogs === true,
        };
        // A holder that cannot answer would leave the page blocked until the hold timer.
        if (!this.lease.dialogs) await this.dismissUnanswerable();
        return this.status(owner);
      }
      if (method === "browser.release") {
        this.requireLease(owner, params);
        this.lease = undefined;
        this.annotation = undefined;
        await this.dismissUnanswerable();
        return this.status(owner);
      }
      if (method === "browser.open") {
        this.requireLease(owner, params);
        this.assertNoDialog();
        const url = sharedBrowserUrl(params.url);
        const projectId = this.logContext(params.projectId);
        const sessionId = this.logContext(params.sessionId);
        const assistantThreadId = this.logContext(params.threadId);
        const sameScope =
          this.logSource?.projectId === projectId &&
          this.logSource?.sessionId === sessionId &&
          this.logSource?.assistantThreadId === assistantThreadId;
        const samePurpose =
          this.logSource?.url !== undefined &&
          isBrowserDevelopmentAddress(this.logSource.url) === isBrowserDevelopmentAddress(url);
        const keepOverride = !!this.page && sameScope && samePurpose && this.profileOverride;
        const profile = await this.options.profiles?.resolve(
          params.profile,
          ownerProfileAccess,
          keepOverride ? (this.profileId ?? "isolated") : undefined,
          url,
        );
        const profileOverride =
          params.profile !== undefined || (keepOverride && profile?.id === this.profileId);
        if (params.profile !== undefined && !this.options.profiles)
          throw new HostDomainRefusalError(
            "BROWSER_PROFILE_UNAVAILABLE",
            "validation",
            false,
            "Browser profiles are unavailable on this Host.",
          );
        if (
          this.page &&
          !this.embedded &&
          (!sameScope || this.profileId !== profile?.id || (!profile && !samePurpose))
        ) {
          // A new context prevents old-document state and logs from crossing a conversation or profile.
          const viewport = this.viewport;
          await this.disposePage();
          if (sameScope) this.viewport = viewport;
        }
        this.documentId = randomUUID();
        this.invalidateSelection();
        void this.screencast.stop().catch(() => {});
        const source: RuntimeLogSource = {
          id: `browser:${randomUUID()}`,
          kind: "browser",
          label: this.options.logLabel ?? "Shared browser",
          projectId,
          sessionId,
          ...(assistantThreadId ? { assistantThreadId } : {}),
          url,
          available: true,
        };
        this.resume = undefined;
        try {
          if (this.embedded) {
            if (this.profileId !== profile?.id || (!profile && !samePurpose))
              await this.openEmbedded(this.embedded, profile);
            if (!this.page) await this.connectEmbedded();
          } else await this.ensurePage(profile?.storage);
          activeRun.assertActive();
          this.profileId = profile?.id;
          this.profileOverride = profileOverride;
        } catch (error) {
          if (activeRun.preempting) throw error;
          this.options.runtimeLogs?.setSource({
            ...source,
            available: false,
            reason: error instanceof Error ? error.message : "Browser capture is unavailable.",
          });
          throw error;
        }
        this.captureLogs(this.page!, source);
        // A dialog on load blocks navigation; report it instead of waiting out the timeout.
        await this.raceDialog(
          this.page!.goto(url, {
            timeout: 15_000,
            ...(params.preview === true ? { waitUntil: "commit" as const } : {}),
          }),
          activeRun,
        );
        activeRun.assertActive();
        return this.status(owner);
      }
      if (method === "browser.frame") {
        if (!this.page)
          throw new HostDomainRefusalError(
            "BROWSER_NO_PAGE",
            "conflict",
            false,
            "Open a shared browser first",
          );
        const page = this.page,
          documentId = this.documentId,
          navigationId = this.navigationId;
        const viewport = { ...this.viewport };
        const quality = sharedBrowserFrameQuality(params.quality);
        // A blocked page cannot paint; answer with the last picture and the dialog.
        if (this.dialog) return this.dialogFrame(owner);
        let frame: Buffer;
        try {
          const shot = await this.raceDialog(
            page.screenshot({ type: "jpeg", quality, timeout: 5_000, ...this.cssScale() }),
            activeRun,
          );
          activeRun.assertActive();
          if (!("value" in shot)) return this.dialogFrame(owner);
          frame = shot.value;
        } catch (cause) {
          if (!(cause instanceof Error) || cause.name !== "TimeoutError") throw cause;
          throw new HostDomainRefusalError(
            "BROWSER_FRAME_PENDING",
            "conflict",
            true,
            "No page image yet",
            { cause },
          );
        }
        if (
          page !== this.page ||
          documentId !== this.documentId ||
          navigationId !== this.navigationId
        )
          throw new HostDomainRefusalError(
            "BROWSER_FRAME_PENDING",
            "conflict",
            true,
            "Browser document changed during capture. Refresh the frame.",
          );
        if (frame.byteLength > 2 * 1024 * 1024)
          throw new HostDomainRefusalError(
            "BROWSER_FRAME_TOO_LARGE",
            "conflict",
            false,
            "Browser frame exceeds transfer budget",
          );
        const data = frame.toString("base64");
        this.lastFrame = { documentId, data, width: viewport.width, height: viewport.height };
        return {
          ...this.status(owner),
          mimeType: "image/jpeg",
          data,
          width: viewport.width,
          height: viewport.height,
        };
      }
      if (method === "browser.read") {
        this.assertNoDialog();
        // A page that alerts while it is read never answers the read; report the dialog instead.
        const outcome = await this.raceDialog(
          this.refs.read(this.page, this.pageKey, params),
          activeRun,
        );
        return "value" in outcome
          ? { ...this.status(owner), ...outcome.value }
          : this.status(owner);
      }
      if (method === "browser.resize") {
        this.requireLease(owner, params);
        this.assertNoDialog();
        if (!this.page)
          throw new HostDomainRefusalError(
            "BROWSER_NO_PAGE",
            "conflict",
            false,
            "Open a shared browser first",
          );
        if (params.fit === true && this.embedded) {
          // The emulated size belongs to the connection; a new one shows the panel's own size.
          await this.dropConnection("The page size changed.");
          await this.connectEmbedded();
          return this.status(owner);
        }
        const viewport = sharedBrowserViewport(params.width, params.height);
        const page = this.page;
        if (!page.setViewportSize)
          throw new Error("Viewport resizing is unavailable on this host browser.");
        const resized = await this.raceDialog(page.setViewportSize(viewport), activeRun);
        activeRun.assertActive();
        if (!("value" in resized)) return this.status(owner);
        if (this.page !== page) throw new Error("Browser changed during viewport resize.");
        this.viewport = viewport;
        this.viewportEmulated = !!this.embedded;
        this.documentId = randomUUID();
        this.invalidateSelection();
        void this.screencast.stop().catch(() => {});
        return this.status(owner);
      }
      if (method === "browser.close") {
        this.requireLease(owner, params);
        await this.close();
        return this.status(owner);
      }
      if (method === "browser.download") {
        this.requireLease(owner, params);
        this.assertNoDialog();
        const page = this.page;
        if (
          !context.agent ||
          !context.uploadRoot ||
          !page?.context ||
          params.documentId !== this.documentId ||
          !params.documentId
        )
          throw new Error("A current document, link and conversation folder are required.");
        const key = this.pageKey();
        const link = await this.racePreempt(
          this.refs.linkSelector(page, this.pageKey, params.ref),
          activeRun,
        );
        const session = await this.racePreempt(page.context().newCDPSession(page), activeRun);
        try {
          const saved = await this.racePreempt(
            browserDocument(
              session as DocumentSession,
              new URL(page.url()).origin,
              async () => {
                if (activeRun.preempting) return false;
                if (context.downloadAuthorized && !(await context.downloadAuthorized()))
                  return false;
                await this.options.profiles?.resolve(undefined, false, this.profileId);
                if (
                  activeRun.preempting ||
                  !this.lease ||
                  this.lease.expiresAt <= this.now() ||
                  this.lease.owner !== owner ||
                  this.lease.id !== params.leaseId ||
                  this.pageKey() !== key
                )
                  return false;
                // Only the current holder can extend a live lease while pulling chunks.
                if (context.downloadAuthorized) this.requireLease(owner, params);
                return true;
              },
              { root: context.uploadRoot, ...link },
            ),
            activeRun,
          );
          return { ...this.status(owner), ...saved };
        } finally {
          await session.detach().catch(() => {});
        }
      }
      if (method === "browser.input") {
        this.requireLease(owner, params);
        if (this.annotation)
          throw new Error("Cancel element selection before interacting with the page");
        if (!this.page)
          throw new HostDomainRefusalError(
            "BROWSER_NO_PAGE",
            "conflict",
            false,
            "Open a shared browser first",
          );
        if (params.documentId !== undefined && params.documentId !== this.documentId)
          throw new HostDomainRefusalError(
            "BROWSER_PAGE_CHANGED",
            "conflict",
            false,
            "Browser document changed. Refresh before interacting.",
          );
        if (params.navigationId !== undefined && params.navigationId !== this.navigationId)
          throw new HostDomainRefusalError(
            "BROWSER_PAGE_CHANGED",
            "conflict",
            false,
            "Browser view changed. Refresh before interacting.",
          );
        this.assertNoDialog();
        let files: BrowserUploadFile[] | undefined;
        if (params.kind === "upload") {
          if (!context.agent)
            throw refuse("BROWSER_AGENT_ONLY", "File uploads are available only to an agent.");
          if (params.ref === undefined)
            throw new Error("upload needs a ref to an input[type=file] element.");
          files = await readBrowserUploadFiles(context.uploadRoot, params.paths);
        }
        let cursor: string | undefined;
        let selected: string[] | undefined;
        // A page dialog opened by the action blocks it; return the status that carries the dialog.
        const outcome = await this.raceDialog<string | { selected?: string[] } | undefined>(
          params.ref !== undefined
            ? this.refs.act(this.page, this.pageKey, params, files)
            : applyBrowserInput(this.page, params, this.viewport),
          activeRun,
        );
        activeRun.assertActive();
        if ("value" in outcome) {
          if (params.ref !== undefined)
            selected = (outcome.value as Awaited<ReturnType<BrowserRefs["act"]>>)?.selected;
          else cursor = outcome.value as string | undefined;
        }
        this.invalidateSelection();
        const result = {
          ...this.status(owner),
          ...(cursor ? { cursor } : {}),
          ...(selected ? { selected } : {}),
        };
        if (receiptKey && receiptPayload) {
          this.inputReceipts.set(receiptKey, { payload: receiptPayload, result });
          if (this.inputReceipts.size > 256)
            this.inputReceipts.delete(this.inputReceipts.keys().next().value!);
        }
        return result;
      }
      if (method === "browser.appearance") {
        this.requireLease(owner, params);
        const page = this.livePage();
        const { colorScheme } = params;
        if (colorScheme !== "light" && colorScheme !== "dark" && colorScheme !== "system")
          throw new Error("colorScheme must be light, dark or system.");
        if (!page.emulateMedia)
          throw new Error("Appearance emulation is unavailable on this host browser.");
        await this.racePreempt(
          page.emulateMedia({ colorScheme: colorScheme === "system" ? null : colorScheme }),
          activeRun,
        );
        activeRun.assertActive();
        this.colorScheme = colorScheme;
        return this.status(owner);
      }
      if (method === "browser.evaluate") {
        this.requireLease(owner, params);
        return await this.evaluate(params, owner, context.agent);
      }
      if (method.startsWith("browser.annotation.")) {
        this.assertNoDialog();
        // Annotation evaluates in the page; a dialog would leave those calls (and the gate) hanging.
        const outcome = await this.raceDialog(this.annotate(method, params, owner), activeRun);
        activeRun.assertActive();
        return "value" in outcome ? outcome.value : this.status(owner);
      }
      throw new Error("Unsupported browser method");
    } finally {
      activeRun.finish();
      if (this.activeRun === activeRun) this.activeRun = undefined;
      if (this.busyToken === token) {
        this.busyToken = undefined;
        this.syncControl();
        this.triggerRunawayRecovery();
      }
    }
  }

  /** The open page for an operation that must not run during element selection or a dialog. */
  private livePage() {
    if (this.annotation)
      throw new Error("Cancel element selection before interacting with the page");
    if (!this.page)
      throw new HostDomainRefusalError(
        "BROWSER_NO_PAGE",
        "conflict",
        false,
        "Open a shared browser first",
      );
    this.assertNoDialog();
    return this.page;
  }

  private assertNoDialog() {
    if (this.dialog)
      throw refuse(
        "BROWSER_DIALOG_PENDING",
        `The page shows a ${this.dialog.type} dialog. Answer it with browser.dialog before continuing.`,
      );
  }

  private dialogInfo(): BrowserDialogInfo | null {
    const held = this.dialog;
    if (!held) return null;
    return {
      id: held.id,
      type: held.type,
      message: held.message,
      ...(held.defaultValue === undefined ? {} : { defaultValue: held.defaultValue }),
    };
  }

  private dialogFrame(owner: string) {
    const frame = this.lastFrame?.documentId === this.documentId ? this.lastFrame : undefined;
    return {
      ...this.status(owner),
      ...(frame
        ? { mimeType: "image/jpeg", data: frame.data, width: frame.width, height: frame.height }
        : {}),
    };
  }

  private async racePreempt<T>(
    pending: Promise<T> | T,
    activeRun?: { preempting: boolean; aborted: Promise<never> },
  ): Promise<T> {
    const work = Promise.resolve(pending);
    if (!activeRun) return work;
    const guarded = work.then(
      (value) => (activeRun.preempting ? activeRun.aborted : value),
      (error) => (activeRun.preempting ? activeRun.aborted : Promise.reject(error)),
    );
    guarded.catch(() => {});
    return Promise.race([guarded, activeRun.aborted]);
  }

  /** Resolves with the work's value, or with `{ dialog: true }` as soon as the page opens a
   * dialog that is being held: such a dialog blocks the page, so the work would never finish. */
  private async raceDialog<T>(
    pending: Promise<T> | T,
    activeRun?: { preempting: boolean; aborted: Promise<never> },
  ): Promise<{ value: T } | { dialog: true }> {
    const work = Promise.resolve(pending);
    work.catch(() => {});
    let wake!: () => void;
    const arrived = new Promise<{ dialog: true }>((resolve) => {
      wake = () => resolve({ dialog: true });
      this.dialogWaiters.add(wake);
    });
    const racers: Promise<{ value: T } | { dialog: true }>[] = [
      work.then(
        (value) => (activeRun?.preempting ? activeRun.aborted : { value }),
        (error) => (activeRun?.preempting ? activeRun.aborted : Promise.reject(error)),
      ),
      arrived,
    ];
    if (activeRun) racers.push(activeRun.aborted);
    racers[0]!.catch(() => {});
    try {
      return await Promise.race(racers);
    } finally {
      this.dialogWaiters.delete(wake);
    }
  }

  /** Dismisses the held dialog from a timer or event handler that nobody awaits. */
  private dismissDialogInBackground() {
    this.settleDialog("dismiss").catch((error: unknown) => {
      console.error("Could not dismiss a browser page dialog:", error);
    });
  }

  /** Ends the held dialog (if any) and tells the page; a closed page is not an error. */
  private async settleDialog(action: "accept" | "dismiss", promptText?: string) {
    const held = this.dialog;
    if (!held) return;
    this.dialog = undefined;
    clearTimeout(held.timer);
    try {
      await withTimeout(
        action === "accept" ? held.handle.accept(promptText) : held.handle.dismiss(),
        5_000,
        "Answer page dialog",
      );
    } catch {
      // The page closed or crashed; nothing is waiting for the answer any more.
    }
  }

  /** Dismisses a dialog whose lease holder is gone, unless the person sees it on the native page. */
  private async dismissUnanswerable() {
    if (!this.shownNatively()) await this.settleDialog("dismiss");
  }

  private shownNatively() {
    return !!this.embedded && !this.embedded.link.closed && this.embedded.link.page.shown;
  }

  private requireLiveLease(owner: string, params: Record<string, unknown>) {
    if (!this.lease || this.lease.expiresAt <= this.now())
      throw new HostDomainRefusalError(
        "BROWSER_CONTROL_REQUIRED",
        "conflict",
        false,
        "Claim browser control before changing it",
      );
    this.requireLease(owner, params);
  }

  /** browser.dialog: answers the pending dialog. Runs outside the operation gate. */
  private async answerDialog(params: Record<string, unknown>, owner: string) {
    this.requireLiveLease(owner, params);
    if (this.annotation)
      throw new Error("Cancel element selection before interacting with the page");
    const { dialogId, accept, promptText } = params;
    if (typeof dialogId !== "string" || !dialogId || dialogId.length > 300)
      throw new Error("dialogId is required.");
    if (typeof accept !== "boolean") throw new Error("accept must be true or false.");
    if (promptText !== undefined && (typeof promptText !== "string" || promptText.length > 4096))
      throw new Error("promptText must be at most 4096 characters.");
    if (!this.dialog || this.dialog.id !== dialogId)
      throw refuse("BROWSER_DIALOG_GONE", "That dialog is no longer open. Read browser.status.");
    this.lastUse = this.now();
    await this.settleDialog(accept ? "accept" : "dismiss", accept ? promptText : undefined);
    return this.status(owner);
  }

  /** browser.wait: polls until every condition holds; never holds the operation gate. */
  private async waitFor(params: Record<string, unknown>, owner: string) {
    const { text, ref, urlIncludes, timeoutMs = WAIT_DEFAULT_MS } = params;
    if (text !== undefined && (typeof text !== "string" || !text || text.length > 500))
      throw new Error("text must be 1 to 500 characters.");
    if (ref !== undefined && (typeof ref !== "string" || !/^e[0-9]+$/.test(ref)))
      throw new Error("ref must be an element ref from browser.read.");
    if (
      urlIncludes !== undefined &&
      (typeof urlIncludes !== "string" || !urlIncludes || urlIncludes.length > 2000)
    )
      throw new Error("urlIncludes must be 1 to 2000 characters.");
    if (text === undefined && ref === undefined && urlIncludes === undefined)
      throw new Error("Give at least one of text, ref or urlIncludes to wait for.");
    if (
      !Number.isInteger(timeoutMs) ||
      (timeoutMs as number) < 1 ||
      (timeoutMs as number) > WAIT_MAX_MS
    )
      throw new Error(`timeoutMs must be an integer from 1 to ${WAIT_MAX_MS}.`);
    const page = this.livePage();
    const started = monotonicNow();
    for (;;) {
      this.lastUse = this.now();
      if (this.page !== page)
        throw new HostDomainRefusalError(
          "BROWSER_NO_PAGE",
          "conflict",
          false,
          "The browser closed while waiting.",
        );
      if (this.dialog) return { ...this.status(owner), matched: false };
      const check = async () => {
        const unmet: string[] = [];
        if (urlIncludes !== undefined && !page.url().includes(urlIncludes))
          unmet.push(`urlIncludes ${JSON.stringify(truncateGraphemes(urlIncludes, 80))}`);
        if (text !== undefined) {
          const found = await page
            .evaluate?.((needle: string) => (document.body?.innerText ?? "").includes(needle), text)
            // The document may be replaced mid-check; the next poll reads the new one.
            .catch(() => false);
          if (!found) unmet.push(`text ${JSON.stringify(truncateGraphemes(text, 80))}`);
        }
        if (ref !== undefined && !(await this.refs.present(page, this.pageKey, ref)))
          unmet.push(`ref ${ref}`);
        return unmet;
      };
      const outcome = await this.raceDialog(check());
      if (!("value" in outcome)) return { ...this.status(owner), matched: false };
      if (!outcome.value.length) {
        const titled = await this.raceDialog(page.title?.().catch(() => "") ?? "");
        if (!("value" in titled)) return { ...this.status(owner), matched: false };
        return { ...this.status(owner), matched: true, url: page.url(), title: titled.value };
      }
      const elapsed = elapsedSince(started);
      if (elapsed >= (timeoutMs as number))
        throw refuse(
          "BROWSER_WAIT_TIMEOUT",
          `Not met after ${timeoutMs}ms: ${outcome.value.join(", ")}.`,
        );
      await new Promise((resolve) =>
        setTimeout(resolve, Math.min(WAIT_POLL_MS, (timeoutMs as number) - elapsed)).unref?.(),
      );
    }
  }

  /** browser.evaluate: owner switch on, isolated profile, 15 s limit. Agent conversations only. */
  private async evaluate(params: Record<string, unknown>, owner: string, agent: boolean) {
    if (!agent) throw refuse("BROWSER_AGENT_ONLY", "Page scripts are available only to an agent.");
    if (!(await this.options.profiles?.agentScriptsEnabled().catch(() => false)))
      throw new Error(BROWSER_SCRIPTS_OFF);
    const page = this.livePage();
    // Any profile with imported sign-ins or cookies is out of reach, whatever the address.
    if (this.profileId !== undefined) throw new Error(BROWSER_SCRIPTS_PROFILE);
    const { expression, awaitPromise } = parseScriptParams(params);
    if (!page.evaluate) throw new Error("Page scripts are unavailable on this host browser.");
    const work = page.evaluate(scriptSource(expression, awaitPromise, 64 * 1024));
    const bounded = withTimeout(work, BROWSER_SCRIPT_TIMEOUT_MS, "Page script");
    const generation = this.pageGeneration;
    try {
      const outcome = await this.raceDialog(bounded);
      if (!("value" in outcome)) {
        // The dialog answers the caller now, but the script may still run away: keep the limit.
        bounded
          .catch((error: unknown) => {
            if (error instanceof TimeoutError) this.scheduleRunawayRecovery(page, generation);
          })
          .catch((error: unknown) => {
            console.error("Could not recreate the browser page after a runaway script:", error);
          });
        return { ...this.status(owner) };
      }
      return { ...this.status(owner), ...shapeScriptResult(outcome.value) };
    } catch (error) {
      if (!(error instanceof TimeoutError)) throw error;
      const recreated = await this.recreatePageAfterRunawayScript();
      throw refuse(
        "BROWSER_SCRIPT_TIMEOUT",
        `The script ran longer than ${BROWSER_SCRIPT_TIMEOUT_MS / 1000} s. The page was disposed${
          recreated ? " and a blank page was recreated" : ""
        }; open the address again.`,
      );
    }
  }

  private hasActiveRunaway() {
    if (!this.pendingRunaway) return false;
    if (
      this.page === this.pendingRunaway.page &&
      this.pageGeneration === this.pendingRunaway.generation
    )
      return true;
    this.pendingRunaway = undefined;
    return false;
  }

  private scheduleRunawayRecovery(page: Page, generation: number) {
    if (this.page !== page || this.pageGeneration !== generation) return;
    this.pendingRunaway = { page, generation };
    this.triggerRunawayRecovery();
  }

  private triggerRunawayRecovery() {
    if (!this.pendingRunaway || this.runawayDrain) return;
    const drain = this.drainRunawayRecovery()
      .catch((error: unknown) => {
        console.error("Could not recreate the browser page after a runaway script:", error);
      })
      .finally(() => {
        if (this.runawayDrain === drain) this.runawayDrain = undefined;
        if (this.hasActiveRunaway()) this.triggerRunawayRecovery();
      });
    this.runawayDrain = drain;
  }

  private async drainRunawayRecovery() {
    while (this.hasActiveRunaway()) {
      const lifecycle = this.preparing ?? this.releasing.values().next().value;
      if (lifecycle) {
        await lifecycle.catch(() => undefined);
        continue;
      }
      const pending = this.pendingRunaway!;
      if (this.busy) {
        const active = this.activeRun;
        if (!active || active.page !== pending.page || active.generation !== pending.generation)
          return;
        let timer: ReturnType<typeof setTimeout> | undefined;
        let wake!: () => void;
        const waited = await Promise.race([
          active.done.then(() => "settled" as const),
          new Promise<"cancelled">((resolve) => {
            wake = () => resolve("cancelled");
            this.wakeRunawayWait = wake;
          }),
          new Promise<"timed_out">((resolve) => {
            timer = setTimeout(() => resolve("timed_out"), RUNAWAY_DRAIN_WAIT_MS);
            timer.unref?.();
          }),
        ]);
        if (timer) clearTimeout(timer);
        if (this.wakeRunawayWait === wake) this.wakeRunawayWait = undefined;
        if (waited !== "timed_out") continue;
        if (
          !this.hasActiveRunaway() ||
          this.activeRun !== active ||
          this.page !== pending.page ||
          this.pageGeneration !== pending.generation
        )
          continue;
        this.pendingRunaway = undefined;
        active.preempting = true;
        this.activeRun = undefined;
        const token = {};
        this.busyToken = token;
        let recreated = false;
        try {
          if (this.page === pending.page && this.pageGeneration === pending.generation)
            recreated = await this.recreatePageAfterRunawayScript();
        } catch (error) {
          console.error("Could not recreate the browser page after a runaway script:", error);
        } finally {
          if (this.busyToken === token) this.busyToken = undefined;
          this.syncControl();
          active.preempt(
            refuse(
              "BROWSER_SCRIPT_TIMEOUT",
              `A previous page script ran longer than ${BROWSER_SCRIPT_TIMEOUT_MS / 1000} s. The page was disposed${
                recreated ? " and a blank page was recreated" : ""
              }; open the address again.`,
            ),
          );
        }
        continue;
      }
      this.pendingRunaway = undefined;
      if (this.page !== pending.page || this.pageGeneration !== pending.generation) continue;
      const token = {};
      this.busyToken = token;
      try {
        if (this.page === pending.page && this.pageGeneration === pending.generation)
          await this.recreatePageAfterRunawayScript();
      } catch (error) {
        console.error("Could not recreate the browser page after a runaway script:", error);
      } finally {
        if (this.busyToken === token) this.busyToken = undefined;
        this.syncControl();
      }
    }
  }

  /** A runaway script cannot be cancelled; drop the page so nothing keeps running in it. */
  private async recreatePageAfterRunawayScript() {
    if (this.embedded) {
      try {
        // Replacing the native page ends its renderer, which stops the script.
        const profile = await this.options.profiles?.resolve(this.profileId ?? "isolated", true);
        await this.openEmbedded(this.embedded, profile);
        return true;
      } catch {
        return false;
      }
    }
    const source = this.logSource;
    const viewport = this.viewport;
    await this.disposePage();
    this.viewport = viewport;
    try {
      await this.ensurePage();
      if (source && this.page) this.captureLogs(this.page, source);
      return true;
    } catch {
      // The next browser.open starts a fresh page.
      return false;
    }
  }

  private async liveFrame(params: Record<string, unknown>, owner: string) {
    const { after, waitMs } = browserFrameCursor(params.after, params.waitMs);
    if (!this.page)
      throw new HostDomainRefusalError(
        "BROWSER_NO_PAGE",
        "conflict",
        false,
        "Open a shared browser first",
      );
    this.lastUse = this.now();
    // A recorder asks for every picture; viewers keep the paced acks.
    if (params.fast === true) this.screencast.boostAck(FAST_ACK_MS);
    const frame = await this.screencast.next(this.page, after, waitMs);
    if (!frame || !this.page) return { ...this.status(owner), frameSequence: after };
    return {
      ...this.status(owner),
      mimeType: "image/jpeg",
      data: frame.data,
      width: frame.width,
      height: frame.height,
      frameSequence: frame.sequence,
    };
  }

  openFrameStream() {
    if (!this.screencast.available(this.page))
      throw new Error("Browser frame streaming is unavailable");
    const release = this.screencast.retainFastReader();
    const pace = () =>
      void this.options.profiles
        ?.liveFrameRate()
        .then((liveFps) => this.screencast.setLiveFps(liveFps))
        .catch(() => {});
    pace();
    return {
      release,
      next: async (after: number) => {
        const page = this.page;
        if (!page) throw new Error("Browser page closed");
        this.lastUse = this.now();
        // Picks up a changed live frame rate without reopening the stream.
        pace();
        const frame = await this.screencast.next(page, after, 1000);
        if (page !== this.page) throw new Error("Browser page changed");
        if (!frame || frame.stamp !== this.documentId) return undefined;
        return { ...frame, documentId: this.documentId, navigationId: this.navigationId };
      },
    };
  }
  /** Passive composer discovery must not renew a page's idle timeout or expose a lease. */
  activity() {
    return { open: this.isOpen(), url: this.address(), heldBy: this.holder() };
  }
  private isOpen() {
    return !!this.page || !!this.embedded;
  }
  private address() {
    return this.page?.url() ?? this.embedded?.link.page.url ?? null;
  }
  private pageKey = () => `${this.documentId}|${this.page?.url()}`;
  private status(owner: string) {
    const downloads = this.downloads.recent(10);
    const surface: "embedded" | "stream" | undefined = this.embedded
      ? "embedded"
      : this.page && "stream";
    return {
      open: this.isOpen(),
      surface,
      embeddedId: this.embedded?.link.id,
      logSourceId: this.logSource?.id,
      url: this.address(),
      controlling: this.lease?.owner === owner,
      leaseId: this.lease?.owner === owner ? this.lease.id : undefined,
      leaseExpiresAt: this.lease?.expiresAt,
      // Remaining lifetime on the Host clock; clients turn it into a local deadline on receipt.
      leaseTtlMs: this.lease ? Math.max(0, this.lease.expiresAt - this.now()) : undefined,
      heldBy: this.holder(),
      viewport: { ...this.viewport },
      ...(this.viewportEmulated ? { viewportEmulated: true } : {}),
      ...(this.profileId ? { profileId: this.profileId } : {}),
      navigationId: this.navigationId,
      documentId: this.documentId,
      annotationId: this.annotation?.owner === owner ? this.annotation.id : undefined,
      dialog: this.dialogInfo(),
      colorScheme: this.colorScheme,
      ...(downloads.length ? { downloads } : {}),
    };
  }
  /** Public holder of a live lease; no owner fingerprint or lease id of another client. */
  private holder(): LeaseHolder | undefined {
    const lease = this.lease;
    if (!lease || lease.expiresAt <= this.now()) return undefined;
    return lease.sessionId
      ? { kind: "session", sessionId: lease.sessionId }
      : { kind: "controller" };
  }
  private requireLease(owner: string, params: Record<string, unknown>) {
    if (!this.lease || this.lease.owner !== owner || this.lease.id !== params.leaseId)
      throw new HostDomainRefusalError(
        "BROWSER_CONTROL_REQUIRED",
        "conflict",
        false,
        "Claim browser control before changing it",
      );
    this.lease.expiresAt = this.now() + 30_000;
  }
  private invalidateSelection() {
    this.navigationId = randomUUID();
    this.annotation = undefined;
  }
  private annotationScope(params: Record<string, unknown>, owner: string) {
    const annotation = this.annotation;
    if (
      !annotation ||
      annotation.owner !== owner ||
      annotation.id !== params.annotationId ||
      annotation.projectId !== params.projectId ||
      annotation.sessionId !== params.sessionId ||
      annotation.navigationId !== this.navigationId ||
      params.navigationId !== this.navigationId ||
      this.lease?.id !== annotation.leaseId ||
      this.lease.owner !== owner ||
      this.lease.expiresAt <= this.now()
    )
      throw new Error("Element selection expired. Select the element again.");
    return annotation;
  }
  private async ensureMaskSession(page: Page) {
    if (!page.context)
      throw new Error("Safe shadow DOM inspection is unavailable on this host browser");
    if (!this.maskSession) {
      const session = await page.context().newCDPSession(page);
      if (page !== this.page) {
        await session.detach();
        throw new Error("Browser changed during inspection.");
      }
      this.maskSession = session;
      if (session.on) {
        const events = [
          "DOM.documentUpdated",
          "DOM.childNodeInserted",
          "DOM.childNodeRemoved",
          "DOM.attributeModified",
          "DOM.attributeRemoved",
          "DOM.shadowRootPushed",
          "DOM.shadowRootPopped",
          "DOM.characterDataModified",
        ];
        for (const event of events)
          session.on(event, (payload: any) => {
            const capture = this.screenshotMutations;
            let own = false;
            if (
              capture &&
              event === "DOM.childNodeInserted" &&
              payload?.node &&
              Number.isInteger(payload.parentNodeId)
            ) {
              const node = payload.node;
              const text = node.children?.map((child: any) => child.nodeValue ?? "").join("") ?? "";
              if (
                node.localName === "style" &&
                text.includes(capture.marker) &&
                this.documentRoots.has(payload.parentNodeId) &&
                !capture.styleParents.has(payload.parentNodeId)
              ) {
                capture.styleParents.add(payload.parentNodeId);
                capture.nodes.add(node.nodeId);
                own = true;
              } else if (
                node.localName === "x-pw-glass" &&
                capture.glassExpected &&
                node.attributes?.includes("popover") &&
                node.attributes?.includes("manual") &&
                node.shadowRoots?.some((root: any) => root.shadowRootType === "closed") &&
                !capture.glass &&
                capture.styleParents.has(payload.parentNodeId)
              ) {
                capture.glass = true;
                capture.nodes.add(node.nodeId);
                own = true;
              }
            } else if (
              capture &&
              event === "DOM.childNodeRemoved" &&
              capture.nodes.has(payload?.nodeId)
            ) {
              capture.nodes.delete(payload.nodeId);
              own = true;
            }
            if (!own) this.maskRevision++;
            this.maskCache = undefined;
          });
        try {
          await session.send("DOM.enable");
          this.maskEvents = true;
        } catch {
          this.maskEvents = false;
        }
      }
    }
    return this.maskSession;
  }
  private async shadowMasks(page: Page, fresh = false) {
    const session = await this.ensureMaskSession(page);
    if (!fresh && this.maskEvents && this.maskCache) return this.maskCache;
    for (let attempt = 0; attempt < 2; attempt++) {
      const revision = this.maskRevision;
      const document = await session.send("DOM.getDocument", { depth: -1, pierce: true });
      const roots = new Set<number>();
      const collectRoots = (node: BrowserDomNode) => {
        if (node.nodeType === 9)
          for (const child of node.children ?? [])
            if (child.localName === "html" && Number.isInteger(child.nodeId))
              roots.add(child.nodeId!);
        for (const child of node.children ?? []) collectRoots(child);
        if (node.contentDocument) collectRoots(node.contentDocument);
      };
      collectRoots(document.root);
      const masks = browserShadowMasks(document.root);
      if (page !== this.page) throw new Error("Browser changed during inspection.");
      if (revision !== this.maskRevision) continue;
      this.documentRoots = roots;
      if (this.maskEvents) this.maskCache = masks;
      return masks;
    }
    throw new Error("Page changed during inspection. Try again.");
  }
  /** Inspect a bounded hit ancestry only; never enumerate the document for hover. */
  private async hoverBoundary(page: Page, x: number, y: number): Promise<string | undefined> {
    const session = await this.ensureMaskSession(page);
    if (this.hoverObjects) {
      const held = this.hoverObjects;
      await held.session.send("Runtime.releaseObjectGroup", { objectGroup: held.group });
      if (this.hoverObjects === held) this.hoverObjects = undefined;
    }
    const held = { session, group: `bycoda-hover-${randomUUID()}` };
    this.hoverObjects = held;
    try {
      const hit = await session.send("DOM.getNodeForLocation", {
        x: Math.floor(x),
        y: Math.floor(y),
        includeUserAgentShadowDOM: false,
        ignorePointerEventsNone: false,
      });
      const object = await session.send("DOM.resolveNode", {
        backendNodeId: hit.backendNodeId,
        objectGroup: held.group,
      });
      if (!object.object.objectId) return;
      const ancestry = await session.send("Runtime.callFunctionOn", {
        objectId: object.object.objectId,
        objectGroup: held.group,
        silent: true,
        arguments: [{ value: x }, { value: y }],
        functionDeclaration: `function(x,y) {
          if (window !== window.top || this !== document.elementFromPoint(x,y)) return null;
          const nodes = [];
          for (let node = this; node; node = node.parentElement) {
            if (nodes.length >= 64) return null;
            nodes[nodes.length] = node;
          }
          return nodes;
        }`,
      });
      if (ancestry.exceptionDetails || !ancestry.result.objectId) return;
      const properties = await session.send("Runtime.getProperties", {
        objectId: ancestry.result.objectId,
        ownProperties: true,
        generatePreview: false,
      });
      const count = properties.result.find((item) => item.name === "length")?.value?.value;
      if (typeof count !== "number" || !Number.isInteger(count) || count < 1 || count > 64) return;
      const nodes: number[] = [];
      for (let index = 0; index < count; index++) {
        const objectId = properties.result.find((item) => item.name === String(index))?.value
          ?.objectId;
        if (!objectId) return;
        const { node } = await session.send("DOM.describeNode", {
          objectId,
          depth: 0,
          pierce: false,
        });
        if (
          !Number.isSafeInteger(node.backendNodeId) ||
          node.nodeType !== 1 ||
          node.shadowRoots?.some((root) => root.shadowRootType !== "user-agent")
        )
          return;
        nodes.push(node.backendNodeId!);
      }
      if (page !== this.page || session !== this.maskSession)
        throw new Error("Browser changed during inspection.");
      return JSON.stringify(nodes);
    } finally {
      // A failed release retains one exact group; retry it before allocating more.
      await session.send("Runtime.releaseObjectGroup", { objectGroup: held.group });
      if (this.hoverObjects === held) this.hoverObjects = undefined;
    }
  }
  private async annotate(method: string, params: Record<string, unknown>, owner: string) {
    if (method === "browser.annotation.cancel") {
      if (
        this.annotation?.owner === owner &&
        this.annotation.id === params.annotationId &&
        this.annotation.projectId === params.projectId &&
        this.annotation.sessionId === params.sessionId
      )
        this.annotation = undefined;
      return this.status(owner);
    }
    this.requireLease(owner, params);
    const page = this.page;
    if (!page?.evaluate || !page.locator)
      throw new Error("Element inspection is unavailable on this host browser");
    if (method === "browser.annotation.start") {
      if (
        typeof params.projectId !== "string" ||
        !params.projectId ||
        typeof params.sessionId !== "string" ||
        !params.sessionId
      )
        throw new Error("Choose a project and conversation before selecting an element");
      if (params.navigationId !== this.navigationId)
        throw new Error("Page changed. Refresh the frame before selecting.");
      this.annotation = {
        id: randomUUID(),
        owner,
        leaseId: this.lease!.id,
        projectId: params.projectId,
        sessionId: params.sessionId,
        navigationId: this.navigationId,
        captures: new Map(),
      };
      return this.status(owner);
    }
    const annotation = this.annotationScope(params, owner);
    if (method === "browser.annotation.clear") {
      if (params.captureId !== undefined) {
        if (typeof params.captureId !== "string" || !annotation.captures.has(params.captureId))
          throw new Error("Browser capture was not found in this annotation scope.");
        annotation.captures.delete(params.captureId);
        if (annotation.selection?.id !== params.captureId) return this.status(owner);
      }
      annotation.selection = undefined;
      annotation.inspection = undefined;
      annotation.point = undefined;
      return this.status(owner);
    }
    if (method === "browser.annotation.read") {
      const captureId =
        params.captureId === undefined ? annotation.selection?.id : params.captureId;
      if (typeof captureId !== "string") throw new Error("Select an element first");
      const capture = annotation.captures.get(captureId);
      if (!capture) throw new Error("Browser capture was not found in this annotation scope.");
      if (capture.revision !== undefined && capture.revision !== this.maskRevision)
        throw new Error("Page changed. Select the element again.");
      const revision = this.maskRevision;
      const current = await page.evaluate(inspectBrowserElement, {
        ...capture.point,
        ancestorDepth: capture.depth,
        traversal: capture.traversal,
        full: true,
        opaqueHosts: await this.shadowMasks(page, true),
      });
      this.annotationScope(params, owner);
      if (
        (this.maskEvents && revision !== this.maskRevision) ||
        JSON.stringify(current) !== JSON.stringify(capture.inspection)
      ) {
        annotation.captures.delete(captureId);
        throw new Error("Page changed. Select the element again.");
      }
      return { ...this.status(owner), selection: capture.selection };
    }
    const traverse =
      method === "browser.annotation.parent" || method === "browser.annotation.traverse";
    if (
      traverse &&
      (!this.maskEvents ||
        !annotation.point ||
        !annotation.selection ||
        !annotation.nodeId ||
        params.nodeId !== annotation.nodeId ||
        annotation.maskRevision !== this.maskRevision)
    )
      throw new Error("Element identity is stale or traversal is unavailable. Select again.");
    if (
      ![
        "browser.annotation.hover",
        "browser.annotation.select",
        "browser.annotation.parent",
        "browser.annotation.traverse",
      ].includes(method)
    )
      throw new Error("Unsupported annotation method");
    const x = traverse ? annotation.point!.x : Number(params.x),
      y = traverse ? annotation.point!.y : Number(params.y);
    if (
      !Number.isFinite(x) ||
      !Number.isFinite(y) ||
      x < 0 ||
      x >= this.viewport.width ||
      y < 0 ||
      y >= this.viewport.height
    )
      throw new Error("Invalid selection position");
    const full = method !== "browser.annotation.hover";
    const depth = 0;
    const traversal = traverse ? [...(annotation.traversal ?? [])] : [];
    if (traverse) {
      const direction = method === "browser.annotation.parent" ? "parent" : params.direction;
      if (direction === "ancestor") {
        if (
          !Number.isInteger(params.ancestorIndex) ||
          Number(params.ancestorIndex) < 0 ||
          Number(params.ancestorIndex) > 63
        )
          throw new Error("Invalid ancestor index");
        traversal.push(...(Array(Number(params.ancestorIndex) + 1).fill("parent") as "parent"[]));
      } else if (
        direction === "parent" ||
        direction === "child" ||
        direction === "previousSibling" ||
        direction === "nextSibling"
      )
        traversal.push(direction);
      else throw new Error("Invalid browser traversal direction");
      if (traversal.length > 64) throw new Error("Element traversal exceeds inspection budget");
    }
    const replaceCaptureId = full ? params.replaceCaptureId : undefined;
    if (
      replaceCaptureId !== undefined &&
      (typeof replaceCaptureId !== "string" ||
        replaceCaptureId !== annotation.selection?.id ||
        !annotation.captures.has(replaceCaptureId))
    )
      throw new Error("Browser capture to replace is stale.");
    if (full && annotation.captures.size >= 8 && replaceCaptureId === undefined)
      throw new Error(
        "Browser annotation capture limit reached. Start a new selection to continue.",
      );
    if (full && !traverse && replaceCaptureId === undefined) annotation.selection = undefined;
    const boundary = full ? undefined : await this.hoverBoundary(page, x, y);
    this.annotationScope(params, owner);
    if (!full && !boundary)
      return {
        ...this.status(owner),
        hover: undefined,
        limitation:
          "Hover target is opaque or cannot be safely verified. Select an accessible main-page element.",
      };
    const inspection = await page.evaluate(inspectBrowserElement, {
      x,
      y,
      ancestorDepth: depth,
      traversal,
      full,
      opaqueHosts: full ? await this.shadowMasks(page, true) : [],
    });
    this.annotationScope(params, owner);
    if (!full && boundary !== (await this.hoverBoundary(page, x, y)))
      throw new Error("Hover target changed during inspection. Try again.");
    this.annotationScope(params, owner);
    if (!inspection.element || !full)
      return {
        ...this.status(owner),
        hover: inspection.element,
        limitation: inspection.limitation,
      };
    if (!this.maskEvents)
      throw new Error("Safe capture requires browser DOM mutation observation.");
    const inspectedRevision = this.maskRevision;
    const frameQuality = sharedBrowserFrameQuality(params.quality);
    const marker = `bycoda-capture-${randomUUID()}`;
    this.screenshotMutations = {
      marker,
      nodes: new Set(),
      styleParents: new Set(),
      glass: false,
      glassExpected: inspection.masks.length > 0,
    };
    let frame: Buffer;
    try {
      frame = await page.screenshot({
        type: "jpeg",
        quality: frameQuality,
        timeout: 5_000,
        ...this.cssScale(),
        mask: inspection.masks.map((selector) => page.locator!(selector)),
        maskColor: "#333333",
        // Also hide content overflowing private/closed shadow hosts. Playwright
        // restores this screenshot-only stylesheet after capture.
        style: `/* ${marker} */ ${inspection.masks.length ? `${inspection.masks.join(",")} { opacity: 0 !important; }` : ""}`,
      });
      // Drain CDP events before judging Playwright screenshot cleanup.
      await this.maskSession!.send("DOM.getDocument", { depth: 0, pierce: true });
      const observed = this.screenshotMutations;
      if (
        !observed ||
        observed.styleParents.size === 0 ||
        observed.nodes.size !== 0 ||
        (observed.glassExpected && !observed.glass)
      )
        this.maskRevision++;
    } finally {
      this.screenshotMutations = undefined;
      this.maskCache = undefined;
    }
    this.annotationScope(params, owner);
    if (frame.byteLength > 2 * 1024 * 1024)
      throw new Error("Browser frame exceeds transfer budget");
    const current = await page.evaluate(inspectBrowserElement, {
      x,
      y,
      ancestorDepth: depth,
      traversal,
      full: true,
      opaqueHosts: await this.shadowMasks(page, true),
    });
    this.annotationScope(params, owner);
    if (
      (this.maskEvents && inspectedRevision !== this.maskRevision) ||
      JSON.stringify(current) !== JSON.stringify(inspection)
    )
      throw new Error("Page changed. Select the element again.");
    annotation.point = { x, y };
    annotation.depth = depth;
    annotation.traversal = traversal;
    annotation.nodeId = randomUUID();
    annotation.maskRevision = this.maskRevision;
    inspection.element.nodeId = annotation.nodeId;
    if (inspection.element.parentSelector && this.maskEvents)
      inspection.element.parentNodeId = annotation.nodeId;
    annotation.inspection = {
      ...inspection,
      element: { ...inspection.element, nodeId: undefined, parentNodeId: undefined },
    };
    annotation.selection = {
      id: randomUUID(),
      projectId: annotation.projectId,
      sessionId: annotation.sessionId,
      navigationId: this.navigationId,
      capturedAt: isoTimestamp(this.now()) ?? "",
      pageUrl: inspection.pageUrl,
      viewport: inspection.viewport,
      devicePixelRatio: inspection.devicePixelRatio,
      element: inspection.element,
      trust: "untrusted-page-data",
      limitations: [
        "Form values and sensitive content are omitted; iframes and shadow DOM are masked.",
      ],
      screenshot: {
        mimeType: "image/jpeg",
        data: frame.toString("base64"),
        width: this.viewport.width,
        height: this.viewport.height,
      },
    };
    if (typeof replaceCaptureId === "string") annotation.captures.delete(replaceCaptureId);
    annotation.captures.set(annotation.selection.id, {
      selection: annotation.selection,
      point: { x, y },
      depth,
      traversal,
      inspection: annotation.inspection,
      revision: this.maskEvents ? this.maskRevision : undefined,
    });
    return { ...this.status(owner), selection: annotation.selection };
  }
  private resolveDownloadsDir(): string {
    if (this.options.downloadsDir) return this.options.downloadsDir;
    const fromProfiles = this.options.profiles?.downloadsDir;
    if (typeof fromProfiles === "function") return fromProfiles.call(this.options.profiles);
    return join(tmpdir(), "bycoda-browser-downloads");
  }

  private async browserDownloadsEnabled(): Promise<boolean> {
    const check = this.options.profiles?.browserDownloadsEnabled;
    if (typeof check !== "function") return true;
    return check.call(this.options.profiles).catch(() => true);
  }

  private async handlePageDownload(handle: PlaywrightDownload): Promise<void> {
    const enabled = await this.browserDownloadsEnabled();
    if (!enabled) {
      if (typeof handle.cancel === "function") {
        await withTimeout(handle.cancel(), 5_000, "Cancel disabled browser download").catch(
          () => undefined,
        );
      }
      this.downloads.recordBlocked({
        filename: handle.suggestedFilename(),
        url: handle.url(),
        error: "Browser downloads are disabled in Settings.",
      });
      return;
    }
    await this.downloads.capturePlaywrightDownload(handle, this.resolveDownloadsDir());
  }

  private async ensurePage(storageState?: BrowserProfileStorage) {
    if (this.page) return;
    const generation = this.pageGeneration;
    const acceptDownloads = await this.browserDownloadsEnabled();
    if (generation !== this.pageGeneration) throw new Error("Browser was closed during startup");
    const { chromium } = await this.loader();
    if (generation !== this.pageGeneration) throw new Error("Browser was closed during startup");
    const browser = await chromium.launch({ headless: true });
    try {
      const context = await browser.newContext({
        viewport: { ...this.viewport },
        acceptDownloads,
        ...(storageState ? { storageState } : {}),
      });
      const page = await context.newPage();
      if (generation !== this.pageGeneration) throw new Error("Browser was closed during startup");
      this.adoptPage(page, browser);
    } catch (error) {
      await browser.close();
      throw error;
    }
  }

  /** Follows one page's documents, dialogs and downloads until it is disposed. */
  private adoptPage(page: Page, browser: Pick<Browser, "close">) {
    const generation = this.pageGeneration;
    this.page = page;
    const navigated = (frame: PageEvents["framenavigated"]) => {
      if (this.page === page && generation === this.pageGeneration && !frame.parentFrame()) {
        this.documentId = randomUUID();
        this.invalidateSelection();
        void this.screencast.stop().catch(() => {});
      }
    };
    page.on?.("framenavigated", navigated);
    // A held dialog is the one case where the page waits for a person or agent; every other
    // dialog is dismissed at once, as the browser would without a listener.
    const dialog = (handle: PageDialog) => {
      const type = handle.type();
      const lease = this.lease;
      const answerable = !!lease?.dialogs && lease.expiresAt > this.now();
      // On a visible native page the person sees the dialog itself and can answer it there.
      const native = this.page === page && this.shownNatively();
      const held =
        this.page === page &&
        (type === "alert" || type === "confirm" || type === "prompt") &&
        (answerable || native);
      if (!held) {
        if (native && !answerable) return;
        // A page that is leaving accepts so navigation is never blocked.
        void (type === "beforeunload" ? handle.accept() : handle.dismiss()).catch(() => {});
        return;
      }
      this.dismissDialogInBackground();
      const id = randomUUID();
      const timer = setTimeout(() => {
        if (this.dialog?.id !== id) return;
        this.dismissUnanswerable().catch((error: unknown) => {
          console.error("Could not dismiss a browser page dialog:", error);
        });
      }, DIALOG_HOLD_MS);
      timer.unref?.();
      this.dialog = {
        id,
        type: type as BrowserDialogInfo["type"],
        message: truncateGraphemes(handle.message(), 2000),
        ...(type === "prompt"
          ? { defaultValue: truncateGraphemes(handle.defaultValue(), 2000) }
          : {}),
        handle,
        timer,
      };
      for (const wake of this.dialogWaiters) wake();
    };
    page.on?.("dialog", dialog);
    const download = (handle: PlaywrightDownload) => {
      if (this.page !== page || generation !== this.pageGeneration) return;
      void this.handlePageDownload(handle).catch((error: unknown) => {
        console.error("Could not handle browser download:", error);
      });
    };
    page.on?.("download", download);
    this.detachPageListeners = () => {
      page.off?.("framenavigated", navigated);
      page.off?.("dialog", dialog);
      page.off?.("download", download);
    };
    this.browser = browser;
    this.watchIdle();
  }

  private watchIdle() {
    if (this.idleTimer) clearInterval(this.idleTimer);
    this.idleTimer = setInterval(() => {
      if (
        !this.options.keepAlive &&
        !this.busy &&
        !this.annotation &&
        !this.shownNatively() &&
        (!this.lease || this.lease.expiresAt <= this.now()) &&
        this.now() - this.lastUse > 5 * 60_000
      ) {
        const token = {};
        this.busyToken = token;
        void this.close("idle")
          .then(() => this.options.onIdleClosed?.())
          .catch(() => {})
          .finally(() => {
            if (this.busyToken === token) this.busyToken = undefined;
          });
      }
    }, 30_000);
    this.idleTimer.unref();
  }

  /** An image of a native page has the screen's pixel density; clients expect CSS pixels. */
  private cssScale() {
    return this.embedded ? { scale: "css" as const } : {};
  }

  /**
   * Shows this scope's page in the desktop's native view. An open Host page moves there with its
   * address, cookies and local storage; a native page that outlived its connection is kept.
   */
  async attachEmbedded(link: EmbeddedLink, hello: EmbeddedHello, scope: EmbeddedScope) {
    const started = monotonicNow();
    while (this.busy || this.preparing || this.hasActiveRunaway()) {
      if (elapsedSince(started) > ATTACH_WAIT_MS) throw new Error("The browser stayed busy.");
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    if (link.closed) return;
    const token = {};
    this.busyToken = token;
    try {
      this.lastUse = this.now();
      const previous = this.embedded;
      if (previous) {
        await this.dropConnection("Another window shows this page.");
        this.embedded = undefined;
        previous.link.listeners = {};
        previous.link.close("replaced");
      }
      const profiles = this.options.profiles;
      const host = this.page;
      const hostUrl = host?.url();
      const adopted = !hello.page && host && /^https?:/.test(hostUrl ?? "") ? hostUrl! : undefined;
      const url = hello.page?.url ?? adopted ?? sharedBrowserUrl(hello.address);
      const selector = hello.page
        ? (hello.page.profileId ?? "isolated")
        : adopted
          ? (this.profileId ?? "isolated")
          : hello.profile;
      const profile = await profiles?.resolve(selector, true, undefined, url);
      const override = adopted ? this.profileOverride : !hello.page && hello.profile !== undefined;
      const storage = adopted
        ? await host?.context?.().storageState?.()
        : profile?.kind === "persistent"
          ? undefined
          : profile?.storage;
      const source = this.logSource;
      if (host) await this.disposePage();
      const entry: EmbeddedPage = { link };
      this.embedded = entry;
      this.resume = undefined;
      this.followEmbedded(entry);
      try {
        if (!hello.page) await this.openEmbedded(entry, profile, { url, storage });
        else if (link.closed) throw new Error("The embedded page closed.");
      } catch (error) {
        if (this.embedded === entry) this.embedded = undefined;
        // The desktop could not show it; an agent still finds its page on the Host.
        if (adopted || hello.page) this.resume = { url, profileId: profile?.id };
        this.logSource = adopted || hello.page ? source : undefined;
        throw error;
      }
      this.profileId = profile?.id;
      this.profileOverride = override;
      this.viewport = { ...link.page.viewport };
      this.documentId = randomUUID();
      this.invalidateSelection();
      this.logSource = {
        id: `browser:${randomUUID()}`,
        kind: "browser",
        label: this.options.logLabel ?? "Shared browser",
        projectId: scope.projectId,
        sessionId: scope.sessionId,
        url,
        available: true,
      };
      this.watchIdle();
    } finally {
      if (this.busyToken === token) this.busyToken = undefined;
      this.syncControl();
      this.triggerRunawayRecovery();
    }
    // Logs of a page under development start with its first load. Other pages stay free of
    // DevTools until an agent or a viewer needs them.
    if (isBrowserDevelopmentAddress(link.page.url))
      await this.preparePage(false).catch(() => undefined);
  }

  /** Opens an empty native page for a profile, or one at `url` with its saved sign-ins. */
  private async openEmbedded(
    entry: EmbeddedPage,
    profile: Awaited<ReturnType<BrowserProfiles["resolve"]>>,
    first?: { url: string; storage?: BrowserProfileStorage },
  ) {
    await this.dropConnection("The browser profile changed.");
    entry.seeding = undefined;
    const storage = first ? first.storage : profile?.storage;
    const persistent = profile?.kind === "persistent";
    const seed =
      !(persistent && !first?.storage) &&
      !!storage &&
      storage.cookies.length + storage.origins.length > 0;
    const known = await this.options.profiles?.list();
    await entry.link.open({
      profile: persistent ? { kind: "persistent", id: profile.id } : { kind: "private" },
      profileId: profile?.id,
      ...(first && !seed ? { url: first.url } : {}),
      ...(first ? { address: first.url } : {}),
      persistentIds: (known?.profiles ?? [])
        .filter(({ kind }) => kind === "persistent")
        .map(({ id }) => id),
    });
    if (seed) entry.seeding = await seedEmbeddedPage(entry.link, storage);
    if (first && seed) entry.link.navigate(first.url);
    this.viewport = { ...entry.link.page.viewport };
  }

  private followEmbedded(entry: EmbeddedPage) {
    const { link } = entry;
    const current = () => this.embedded === entry;
    link.listeners = {
      location: () => {
        // Playwright reports documents while it is connected.
        if (!current() || this.page) return;
        this.documentId = randomUUID();
        this.invalidateSelection();
      },
      viewport: () => {
        if (!current() || this.viewportEmulated) return;
        this.viewport = { ...link.page.viewport };
        this.invalidateSelection();
        void this.screencast.stop().catch(() => {});
      },
      shown: () => {
        // The person used the page until now, which no request told the Host.
        this.lastUse = this.now();
        if (link.page.shown || !this.dialog || this.holder()) return;
        this.dismissDialogInBackground();
      },
      crashed: () => {
        if (!current()) return;
        // Restarting on its own would hide the crash; the next use or a reload does it.
        this.dropConnection("The page crashed.").catch((error: unknown) => {
          console.error("Could not release a crashed browser page:", error);
        });
      },
      download: (download) => {
        this.handlePageDownload(download).catch((error: unknown) => {
          console.error("Could not handle browser download:", error);
        });
      },
      event: (event) => {
        entry.seeding?.(event);
        entry.transport?.event(event);
        // The person can answer the native dialog; nothing is left to hold then.
        if (
          event.method === "Page.javascriptDialogClosed" &&
          event.sessionId === entry.transport?.pageSessionId &&
          this.dialog
        ) {
          clearTimeout(this.dialog.timer);
          this.dialog = undefined;
        }
      },
      ended: () => {
        if (!current()) return;
        this.embedded = undefined;
        const { url } = link.page;
        if (/^https?:/.test(url)) this.resume = { url, profileId: this.profileId };
        this.viewport = { ...DEFAULT_VIEWPORT };
        this.dropConnection("The native page closed.").catch((error: unknown) => {
          console.error("Could not release a closed browser page:", error);
        });
      },
    };
  }

  /** Connects to the native page, or reopens on the Host the page a closed panel left behind. */
  async preparePage(agent: boolean) {
    // Work under way may be about a page that is gone by now. Its error is not this call's, and a
    // release that still runs would take the new page with it.
    for (let work; (work = this.preparing ?? this.releasing.values().next().value);)
      await work.catch(() => undefined);
    if (this.page || this.busy || this.hasActiveRunaway()) return;
    if (!this.embedded && !(agent && this.resume)) return;
    this.preparing = (this.embedded ? this.connectEmbedded() : this.reopenOnHost()).finally(() => {
      this.preparing = undefined;
      this.triggerRunawayRecovery();
    });
    await this.preparing;
  }

  private async connectEmbedded() {
    const entry = this.embedded;
    if (!entry) throw new Error("The native browser page closed.");
    const generation = this.pageGeneration;
    const { chromium } = await this.loader();
    if (!chromium.connectOverCDP) throw new Error("This Host browser cannot use a native page.");
    // DevTools cannot reach a page whose process ended; a native navigation starts a new one.
    if (entry.link.crashed) entry.link.navigate(entry.link.page.url);
    const transport = new EmbeddedTransport(entry.link);
    entry.transport?.close();
    entry.transport = transport;
    try {
      const browser = await chromium.connectOverCDP(transport, {
        // The person's page keeps its own color scheme, downloads and focus.
        noDefaults: true,
        timeout: CONNECT_TIMEOUT_MS,
      });
      const page = browser.contexts()[0]?.pages()[0];
      if (!page || generation !== this.pageGeneration || this.embedded !== entry) {
        await browser.close();
        throw new Error("The native browser page changed while connecting.");
      }
      // An agent types into the page while the person's keyboard focus is somewhere else.
      await entry.link.call(
        "Emulation.setFocusEmulationEnabled",
        { enabled: true },
        transport.pageSessionId,
      );
      this.adoptPage(page, browser);
    } catch (error) {
      transport.close();
      if (entry.transport === transport) entry.transport = undefined;
      throw error;
    }
    if (this.logSource && this.page) this.captureLogs(this.page, this.logSource);
  }

  private async reopenOnHost() {
    const resume = this.resume;
    if (!resume) return;
    const profile = await this.options.profiles?.resolve(resume.profileId ?? "isolated", false);
    await this.ensurePage(profile?.storage);
    if (this.resume !== resume || !this.page) return;
    this.resume = undefined;
    this.profileId = profile?.id;
    if (this.logSource) this.captureLogs(this.page, this.logSource);
    await this.raceDialog(this.page.goto(resume.url, { timeout: 15_000, waitUntil: "commit" }));
  }

  /** The native page takes the person's input except while an agent conversation controls it. */
  private syncControl() {
    if (this.lockTimer) clearTimeout(this.lockTimer);
    this.lockTimer = undefined;
    if (!this.embedded) return;
    const locked = this.holder()?.kind === "session";
    this.embedded.link.lock(locked);
    if (!locked) return;
    this.lockTimer = setTimeout(() => this.syncControl(), this.lease!.expiresAt - this.now() + 10);
    this.lockTimer.unref?.();
  }
  reclaimable(at: number) {
    return (
      !this.busy &&
      !this.isOpen() &&
      !this.annotation &&
      (!this.lease || this.lease.expiresAt <= at) &&
      at - this.lastUse > 5 * 60_000
    );
  }
  revoke(credential: string) {
    if (this.lease?.owner === fingerprint(credential)) {
      this.lease = undefined;
      this.annotation = undefined;
      if (!this.shownNatively()) this.dismissDialogInBackground();
      this.syncControl();
    }
  }

  private logContext(value: unknown) {
    if (value === undefined) return undefined;
    if (typeof value !== "string" || !value || value.length > 256 || value.includes("\0"))
      throw new Error("Invalid browser log context");
    return value;
  }

  private captureLogs(page: Page, source: RuntimeLogSource) {
    this.stopCapture("Capture moved to another navigation.");
    this.logSource = source;
    const logs = this.options.runtimeLogs;
    if (!logs) return;
    logs.setSource(source);
    const generation = this.captureGeneration;
    const active = () => this.page === page && this.captureGeneration === generation;
    const currentSource = () => ({ ...source, url: page.url() || source.url });
    const console = (message: ConsoleMessage) => {
      if (!active()) return;
      const timestamp = this.now();
      const text = message.text();
      const type = message.type();
      const location = message.location?.();
      const level: RuntimeLogLevel =
        type === "error" || type === "assert"
          ? "error"
          : type === "warning" || type === "warn"
            ? "warn"
            : type === "debug" || type === "trace"
              ? "debug"
              : "info";
      const emit = (values?: unknown[]) => {
        if (!active()) return;
        const details = values?.length ? runtimeLogDetails(values) : undefined;
        const stack = values?.find(
          (value): value is { stack: string } =>
            !!value &&
            typeof value === "object" &&
            "stack" in value &&
            typeof value.stack === "string",
        )?.stack;
        logs.add(currentSource(), {
          timestamp,
          level,
          message: text,
          ...(details !== undefined ? { details } : {}),
          ...(stack ? { stack } : {}),
          ...(location?.url
            ? {
                location: {
                  file: location.url,
                  line: location.lineNumber + 1,
                  column: location.columnNumber + 1,
                },
              }
            : {}),
        });
      };
      const args = message.args?.().slice(0, 8) ?? [];
      if (!args.length || this.pendingConsoleCaptures >= 16) {
        emit();
        return;
      }
      this.pendingConsoleCaptures++;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const values = Promise.all(
        args.map(async (arg) => {
          try {
            return arg.evaluate
              ? await arg.evaluate(browserArgumentValue)
              : "[bounded capture unavailable]";
          } catch {
            return "[unavailable]";
          }
        }),
      );
      // Keep the actual argument requests bounded even if they outlive the display
      // timeout. Further console events still retain their text immediately.
      void values
        .finally(() => {
          this.pendingConsoleCaptures--;
        })
        .catch(() => {});
      void Promise.race([
        values,
        new Promise<unknown[]>((resolve) => {
          timer = setTimeout(() => resolve(["[argument capture timed out]"]), 750);
          timer.unref?.();
        }),
      ])
        .then(emit)
        .catch(() => {})
        .finally(() => {
          if (timer) clearTimeout(timer);
        });
    };
    const pageerror = (error: Error) => {
      if (!active()) return;
      const frame =
        /(?:\(|\s)((?:[A-Za-z]:[\\/]|\/|file:\/\/|https?:\/\/)[^\s()]+):(\d+):(\d+)\)?/.exec(
          error.stack ?? "",
        );
      logs.add(currentSource(), {
        timestamp: this.now(),
        level: "error",
        message: error.message,
        stack: error.stack,
        ...(frame
          ? { location: { file: frame[1], line: Number(frame[2]), column: Number(frame[3]) } }
          : {}),
        details: { event: "pageerror", name: error.name },
      });
    };
    const requestfailed = (request: BrowserRequest) => {
      if (!active()) return;
      const failure = request.failure?.()?.errorText ?? "Request failed";
      // Aborted navigation requests are informational, rather than application errors.
      logs.add(currentSource(), {
        timestamp: this.now(),
        level: /(?:ERR_ABORTED|NS_BINDING_ABORTED|cancell?ed)/i.test(failure) ? "info" : "error",
        message: `${request.method?.() ?? "GET"} ${request.url()} — ${failure}`,
        details: {
          event: "requestfailed",
          method: request.method?.(),
          resourceType: request.resourceType?.(),
          failure,
        },
        location: { file: request.url() },
      });
    };
    const response = (result: BrowserResponse) => {
      if (!active() || result.status() < 400) return;
      logs.add(currentSource(), {
        timestamp: this.now(),
        level: "error",
        message: `HTTP ${result.status()} ${result.statusText?.() ?? ""} ${result.url()}`.trim(),
        details: { event: "response", status: result.status() },
        location: { file: result.url() },
      });
    };
    const close = () => {
      if (!active()) return;
      const released = this.embedded
        ? this.dropConnection("The browser connection ended.")
        : this.disposePage();
      void released.catch(() => {});
    };
    page.on?.("console", console);
    page.on?.("pageerror", pageerror);
    page.on?.("requestfailed", requestfailed);
    page.on?.("response", response);
    page.on?.("close", close);
    // A crashed renderer leaves a dead page; drop it so the next call opens a fresh one.
    page.on?.("crash", close);
    this.detachLogListeners = () => {
      page.off?.("console", console);
      page.off?.("pageerror", pageerror);
      page.off?.("requestfailed", requestfailed);
      page.off?.("response", response);
      page.off?.("close", close);
      page.off?.("crash", close);
    };
  }

  private stopCapture(reason: string) {
    this.captureGeneration++;
    this.detachLogListeners?.();
    this.detachLogListeners = undefined;
    if (this.logSource)
      this.options.runtimeLogs?.setSource({ ...this.logSource, available: false, reason });
  }

  /** Ends Playwright's hold on the page. A native page itself, its profile and its log source stay. */
  private async dropConnection(reason: string) {
    const release = this.releasePage(reason);
    this.releasing.add(release);
    try {
      await release;
    } finally {
      this.releasing.delete(release);
      this.triggerRunawayRecovery();
    }
    if (this.embedded && !this.embedded.link.closed)
      this.viewport = { ...this.embedded.link.page.viewport };
  }

  /** `forget` also ends the conversation's claim on the page, which its next calls check. */
  private async releasePage(reason: string, forget = false) {
    this.pageGeneration++;
    this.wakeRunawayWait?.();
    if (this.dialog && this.shownNatively()) {
      clearTimeout(this.dialog.timer);
      this.dialog = undefined;
    } else await this.settleDialog("dismiss");
    this.colorScheme = "system";
    this.lastFrame = undefined;
    const maskSession = this.maskSession;
    this.maskSession = undefined;
    this.maskCache = undefined;
    this.documentRoots.clear();
    this.maskEvents = false;
    this.maskRevision++;
    try {
      await maskSession?.detach();
    } catch {
      /* page already closed */
    }
    await this.screencast.stop();
    this.stopCapture(reason);
    if (forget) this.logSource = undefined;
    this.detachPageListeners?.();
    this.detachPageListeners = undefined;
    const browser = this.browser;
    this.page = undefined;
    this.browser = undefined;
    this.viewportEmulated = false;
    if (this.embedded) this.embedded.transport = undefined;
    this.documentId = randomUUID();
    this.invalidateSelection();
    if (browser) {
      await browser.close();
      this.hoverObjects = undefined;
    }
  }

  private async disposePage() {
    if (this.idleTimer) clearInterval(this.idleTimer);
    this.idleTimer = undefined;
    this.profileId = undefined;
    this.profileOverride = false;
    this.viewport = { ...DEFAULT_VIEWPORT };
    await this.releasePage("The browser has closed. Retained logs remain available.", true);
  }

  async close(reason: EmbeddedCloseReason = "agent") {
    this.lease = undefined;
    this.resume = undefined;
    const link = this.embedded?.link;
    this.embedded = undefined;
    if (link) link.listeners = {};
    await this.disposePage();
    link?.close(reason);
    this.syncControl();
  }
}

const BROWSER_PROCESS_IDLE_MS = 2 * 60_000;
/** The shared Chromium process and the number of owned contexts currently using it. */
type BrowserPool = {
  process: Promise<Browser>;
  leases: number;
  idleTimer?: ReturnType<typeof setTimeout>;
};

/** Isolated per-conversation browser state; legacy owner-wide mode remains separate. */
export class SessionBrowserRegistry {
  private readonly browsers = new Map<string, SharedBrowser>();
  private readonly shared: SharedBrowser;
  private readonly downloads: BrowserDownloads;
  private pool?: BrowserPool;
  private readonly pooledLoader: BrowserLoader;
  get profiles() {
    return this.options.profiles;
  }
  recentDownloads(limit?: number): BrowserDownloadRecord[] {
    return this.downloads.recent(limit);
  }
  listDownloads(limit?: number): BrowserDownloadRecord[] {
    return this.downloads.recent(limit);
  }
  constructor(
    private readonly loader: BrowserLoader,
    private readonly now = Date.now,
    private readonly options: SharedBrowserOptions = {},
  ) {
    this.downloads = options.downloads ?? new BrowserDownloads(now);
    this.pooledLoader = async () => ({
      chromium: {
        launch: async () => {
          const pool = this.acquirePool();
          let released = false;
          const release = () => {
            if (released) return;
            released = true;
            pool.leases--;
            this.scheduleIdleClose(pool);
          };
          let process: Browser;
          try {
            process = await pool.process;
          } catch (error) {
            release();
            throw error;
          }
          let context: Awaited<ReturnType<Browser["newContext"]>> | undefined;
          return {
            newContext: async (options) => {
              context = await process.newContext(options);
              return context;
            },
            close: async () => {
              try {
                await context?.close?.();
              } finally {
                // A crashed process makes context.close() throw; the lease still ends.
                release();
              }
            },
          };
        },
        connectOverCDP: async (transport, options) => {
          const { chromium } = await this.loader();
          if (!chromium.connectOverCDP)
            throw new Error("This Host browser cannot use a native page.");
          return chromium.connectOverCDP(transport, options);
        },
      },
    });
    this.shared = new SharedBrowser(this.pooledLoader, now, {
      ...options,
      downloads: this.downloads,
    });
  }
  /** Returns the live shared Chromium, launching it when absent, and takes a lease on it. */
  private acquirePool() {
    let pool = this.pool;
    if (!pool) {
      const created: BrowserPool = { leases: 0, process: undefined as unknown as Promise<Browser> };
      created.process = this.loader()
        .then((runtime) => runtime.chromium.launch({ headless: true }))
        .then((browser) => {
          // A crashed or killed Chromium must not stay cached; the next launch starts a new one.
          browser.on?.("disconnected", () => this.discardPool(created));
          return browser;
        })
        .catch((error) => {
          this.discardPool(created);
          throw error;
        });
      // Launch failures reach every lease through `process`; this only avoids an unhandled rejection.
      created.process.catch(() => {});
      this.pool = pool = created;
    }
    if (pool.idleTimer) clearTimeout(pool.idleTimer);
    pool.idleTimer = undefined;
    pool.leases++;
    return pool;
  }
  private discardPool(pool: BrowserPool) {
    if (pool.idleTimer) clearTimeout(pool.idleTimer);
    pool.idleTimer = undefined;
    if (this.pool === pool) this.pool = undefined;
  }
  /** Closes Chromium after a bounded idle period once no owned context remains. */
  private scheduleIdleClose(pool: BrowserPool) {
    if (this.pool !== pool || pool.leases > 0 || pool.idleTimer) return;
    pool.idleTimer = setTimeout(() => {
      pool.idleTimer = undefined;
      if (this.pool !== pool || pool.leases > 0) return;
      this.discardPool(pool);
      void pool.process.then((browser) => browser.close()).catch(() => {});
    }, BROWSER_PROCESS_IDLE_MS);
    pool.idleTimer.unref?.();
  }
  /** Never allocate one of the limited browser slots for an activity indicator. */
  sessionActivity(projectId: string, sessionId: string) {
    const key = JSON.stringify(["session", projectId, sessionId]);
    return this.browsers.get(key)?.activity() ?? { open: false, url: null };
  }
  private browser(params: Record<string, unknown>, credential: string) {
    if (params.threadId !== undefined) {
      if (
        params.sessionId !== undefined ||
        params.ownerPresentationScope !== undefined ||
        [params.environmentId, params.projectId, params.threadId].some(
          (value) =>
            typeof value !== "string" || !value || value.length > 256 || value.includes("\0"),
        ) ||
        typeof params.roomProjectCwd !== "string" ||
        !params.roomProjectCwd ||
        params.roomProjectCwd.length > 4096 ||
        params.roomProjectCwd.includes("\0")
      )
        throw new Error("A real Room, Host and project are required for scoped browser access.");
      return this.browserForKey(
        JSON.stringify([
          "assistant-thread",
          params.environmentId,
          params.projectId,
          params.roomProjectCwd,
          params.threadId,
        ]),
      );
    }
    if (params.ownerPresentationScope !== undefined) {
      if (
        typeof params.ownerPresentationScope !== "string" ||
        !params.ownerPresentationScope ||
        params.ownerPresentationScope.length > 512 ||
        params.ownerPresentationScope.includes("\0")
      )
        throw new Error("Invalid owner browser presentation scope");
      return this.browserForKey(
        JSON.stringify(["owner", fingerprint(credential), params.ownerPresentationScope]),
      );
    }
    if (params.sessionId === undefined) return this.shared;
    if (
      typeof params.sessionId !== "string" ||
      !params.sessionId ||
      typeof params.projectId !== "string" ||
      !params.projectId
    )
      throw new Error(
        "A validated project and conversation are required for scoped browser access.",
      );
    return this.browserForKey(JSON.stringify(["session", params.projectId, params.sessionId]));
  }
  private browserForKey(key: string) {
    let browser = this.browsers.get(key);
    if (!browser) {
      if (this.browsers.size >= 16) {
        for (const [candidateKey, candidate] of this.browsers)
          if (candidate.reclaimable(this.now())) this.browsers.delete(candidateKey);
      }
      if (this.browsers.size >= 16)
        throw new Error(
          "Browser session capacity reached. Close a browser before opening another.",
        );
      browser = new SharedBrowser(this.pooledLoader, this.now, {
        ...this.options,
        downloads: this.downloads,
        onIdleClosed: () => {
          if (this.browsers.get(key) === browser) this.browsers.delete(key);
        },
      });
      this.browsers.set(key, browser);
    }
    return browser;
  }
  async dispatch(
    method: string,
    params: Record<string, unknown>,
    credential: string,
    options: { takeover?: boolean } = {},
  ) {
    const browser = this.browser(params, credential);
    const result = await browser.dispatch(method, params, credential, options);
    if (
      method === "browser.close" &&
      (params.ownerPresentationScope !== undefined || params.sessionId !== undefined)
    ) {
      const key =
        params.ownerPresentationScope !== undefined
          ? JSON.stringify(["owner", fingerprint(credential), params.ownerPresentationScope])
          : JSON.stringify(["session", params.projectId, params.sessionId]);
      if (this.browsers.get(key) === browser) this.browsers.delete(key);
    }
    return result;
  }
  /** Connects to a native page first; the stream then films that page. */
  async preparePage(params: Record<string, unknown>, credential: string) {
    await this.browser(params, credential).preparePage(false);
  }
  openFrameStream(params: Record<string, unknown>, credential: string) {
    return this.browser(params, credential).openFrameStream();
  }
  async attachEmbedded(
    scope: EmbeddedScope,
    credential: string,
    link: EmbeddedLink,
    hello: EmbeddedHello,
  ) {
    await this.browser(scope, credential).attachEmbedded(link, hello, scope);
  }
  async dispatchForSession(method: string, params: Record<string, unknown>, credential: string) {
    if (params.ownerPresentationScope !== undefined || params.threadId !== undefined)
      throw new Error("Owner browser presentation scopes are unavailable to agents.");
    return this.browser(params, credential).dispatchForSession(method, params, credential);
  }
  async dispatchForRoom(
    method: string,
    params: Record<string, unknown>,
    credential: string,
    options?: { takeover?: boolean },
  ) {
    if (
      !params.threadId ||
      params.sessionId !== undefined ||
      params.ownerPresentationScope !== undefined ||
      method.startsWith("browser.annotation.")
    )
      throw new Error(
        "A real Room browser source is required; session annotations have a separate owner.",
      );
    // Room assistants never run page scripts or upload files; those are conversation-only.
    if (
      method === "browser.evaluate" ||
      method === "browser.download" ||
      params.uploadRoot !== undefined ||
      (method === "browser.input" && params.kind === "upload")
    )
      throw new Error("Page scripts and file uploads are unavailable in a Room.");
    const browser = this.browser(params, credential);
    // The assistant (no owner options) answers page dialogs itself; the owner's panel stays as before.
    const result = await browser.dispatchForSession(
      method,
      params,
      credential,
      options ?? { dialogs: true },
      options !== undefined,
    );
    if (method === "browser.close")
      this.browsers.delete(
        JSON.stringify([
          "assistant-thread",
          params.environmentId,
          params.projectId,
          params.roomProjectCwd,
          params.threadId,
        ]),
      );
    return result;
  }
  revoke(credential: string) {
    this.shared.revoke(credential);
    for (const browser of this.browsers.values()) browser.revoke(credential);
  }
  async close() {
    await Promise.all([
      this.shared.close(),
      ...Array.from(this.browsers.values(), (browser) => browser.close()),
    ]);
    this.browsers.clear();
    const pool = this.pool;
    if (!pool) return;
    this.discardPool(pool);
    await (await pool.process).close();
  }
}
