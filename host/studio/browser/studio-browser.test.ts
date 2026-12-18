import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_STUDIO_SETTINGS } from "../../../src/shared/model/host-contracts/studio";
import { writeFileAtomic } from "../../storage/atomic-write";
import {
  StudioBrowserManager,
  StudioNeedsHumanError,
  assertAuthenticatedGooglePage,
  clickByRoleOrLabel,
  fillPromptBox,
  isStudioNeedsHumanError,
  selectOptionByLabel,
  uploadFilesToInput,
  waitForDownload,
  waitForGenerationComplete,
  type StudioDownload,
  type StudioLocator,
  type StudioPage,
  type StudioPlaywrightContext,
  type StudioPlaywrightRuntime,
} from "./studio-browser";

type MockNode = {
  role?: string;
  name?: string;
  label?: string;
  placeholder?: string;
  text?: string;
  selector?: string;
  visible?: boolean;
  value?: string;
  files?: string[];
  onClick?: () => void;
};

function matchesName(
  actual: string | undefined,
  matcher?: string | RegExp,
  exact?: boolean,
): boolean {
  if (matcher === undefined) return true;
  if (!actual) return false;
  if (matcher instanceof RegExp) return matcher.test(actual);
  return exact
    ? actual.trim() === matcher.trim()
    : actual.toLowerCase().includes(matcher.toLowerCase());
}

function createMockLocator(getMatches: () => MockNode[]): StudioLocator {
  const build = (pick: (nodes: MockNode[]) => MockNode | undefined): StudioLocator => ({
    first: () => build((nodes) => nodes[0]),
    last: () => build((nodes) => nodes[nodes.length - 1]),
    nth: (index: number) => build((nodes) => nodes[index]),
    count: async () => getMatches().length,
    isVisible: async () => Boolean(pick(getMatches())?.visible),
    click: async () => {
      const target = pick(getMatches());
      if (!target || !target.visible) throw new Error("Mock element not visible");
      target.onClick?.();
    },
    fill: async (value: string) => {
      const target = pick(getMatches());
      if (!target || !target.visible) throw new Error("Mock input not visible");
      target.value = value;
    },
    setInputFiles: async (files: string | string[]) => {
      const target = pick(getMatches());
      if (!target) throw new Error("Mock file input missing");
      target.files = Array.isArray(files) ? files : [files];
    },
    textContent: async () => pick(getMatches())?.text ?? null,
  });
  return build((nodes) => nodes[0]);
}

function createMockPage(
  options: {
    url?: string;
    probe?: Record<string, unknown>;
    nodes?: MockNode[];
    download?: StudioDownload;
    screenshotBytes?: Uint8Array;
  } = {},
) {
  let currentUrl = options.url ?? "https://flow.google.com";
  const nodes = options.nodes ?? [];
  let pendingDownloadResolve: ((dl: StudioDownload) => void) | undefined;
  let closed = false;

  const page: StudioPage = {
    url: () => currentUrl,
    goto: async (url: string) => {
      currentUrl = url;
    },
    evaluate: async <T>(expression: string) => {
      if (expression.includes("captchaFrame")) {
        return {
          href: currentUrl,
          origin: new URL(currentUrl).origin,
          hostname: new URL(currentUrl).hostname,
          path: new URL(currentUrl).pathname,
          captchaFrame: false,
          challengeText: false,
          verificationField: false,
          loginGate: false,
          quotaWall: false,
          accessWall: false,
          ...options.probe,
        } as T;
      }
      return "" as T;
    },
    locator: (selector: string) =>
      createMockLocator(() =>
        nodes.filter(
          (node) =>
            node.selector === selector ||
            (selector.includes('input[type="file"]') && node.selector === 'input[type="file"]'),
        ),
      ),
    getByRole: (role, opts) =>
      createMockLocator(() =>
        nodes.filter(
          (node) => node.role === role && matchesName(node.name, opts?.name, opts?.exact),
        ),
      ),
    getByLabel: (text, opts) =>
      createMockLocator(() =>
        nodes.filter((node) => matchesName(node.label ?? node.name, text, opts?.exact)),
      ),
    getByPlaceholder: (text, opts) =>
      createMockLocator(() =>
        nodes.filter((node) => matchesName(node.placeholder, text, opts?.exact)),
      ),
    getByText: (text, opts) =>
      createMockLocator(() =>
        nodes.filter((node) => matchesName(node.text ?? node.name, text, opts?.exact)),
      ),
    waitForEvent: async () => {
      if (options.download) return options.download;
      return new Promise<StudioDownload>((resolve) => {
        pendingDownloadResolve = resolve;
      });
    },
    screenshot: async () => options.screenshotBytes ?? new Uint8Array([137, 80, 78, 71]),
    close: async () => {
      closed = true;
    },
    isClosed: () => closed,
  };

  return {
    page,
    nodes,
    setUrl: (nextUrl: string) => {
      currentUrl = nextUrl;
    },
    emitDownload: (download: StudioDownload) => {
      pendingDownloadResolve?.(download);
    },
  };
}

function createFakeDownload(filename: string, bytes: Uint8Array, failure: string | null = null) {
  const cancel = vi.fn(async () => undefined);
  const download: StudioDownload = {
    suggestedFilename: () => filename,
    path: async () => null,
    saveAs: async (targetPath: string) => {
      await writeFileAtomic(targetPath, bytes);
    },
    failure: async () => failure,
    cancel,
  };
  return { download, cancel };
}

const tempDirs: string[] = [];
async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "bycoda-studio-browser-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe("studio-browser", () => {
  it("passes assertAuthenticatedGooglePage on an authenticated Google Ultra surface", async () => {
    const { page } = createMockPage({ url: "https://flow.google.com/project/123" });
    await expect(
      assertAuthenticatedGooglePage(page, "https://flow.google.com"),
    ).resolves.toBeUndefined();
  });

  it("captures a screenshot and throws StudioNeedsHumanError on Google sign-in redirect", async () => {
    const needsHumanDir = await makeTempDir();
    const { page } = createMockPage({
      url: "https://accounts.google.com/v3/signin/identifier?continue=https://flow.google.com",
    });

    let caught: unknown;
    try {
      await assertAuthenticatedGooglePage(page, "https://flow.google.com", needsHumanDir);
    } catch (error) {
      caught = error;
    }

    expect(isStudioNeedsHumanError(caught)).toBe(true);
    const err = caught as StudioNeedsHumanError;
    expect(err.code).toBe("STUDIO_NEEDS_HUMAN");
    expect(err.kind).toBe("login");
    expect(err.url).toContain("accounts.google.com");
    expect(err.screenshotPath).toBeTruthy();
    const info = await stat(err.screenshotPath!);
    expect(info.size).toBeGreaterThan(0);
  });

  it("detects CAPTCHA, 2FA verification, quota walls, and unexpected hosts without interacting", async () => {
    const needsHumanDir = await makeTempDir();

    const captchaMock = createMockPage({
      url: "https://flow.google.com",
      probe: { captchaFrame: true },
    });
    await expect(
      assertAuthenticatedGooglePage(captchaMock.page, "https://flow.google.com", needsHumanDir),
    ).rejects.toMatchObject({ code: "STUDIO_NEEDS_HUMAN", kind: "challenge" });

    const verifyMock = createMockPage({
      url: "https://accounts.google.com/signin/v2/challenge/totp",
      probe: { verificationField: true },
    });
    await expect(
      assertAuthenticatedGooglePage(verifyMock.page, "https://flow.google.com", needsHumanDir),
    ).rejects.toMatchObject({ code: "STUDIO_NEEDS_HUMAN", kind: "verification" });

    const quotaMock = createMockPage({
      url: "https://flow.google.com",
      probe: { quotaWall: true },
    });
    await expect(
      assertAuthenticatedGooglePage(quotaMock.page, "https://flow.google.com", needsHumanDir),
    ).rejects.toMatchObject({ code: "STUDIO_NEEDS_HUMAN", kind: "quota" });

    const unexpectedMock = createMockPage({
      url: "https://example.org/phishing",
    });
    await expect(
      assertAuthenticatedGooglePage(unexpectedMock.page, "https://flow.google.com", needsHumanDir),
    ).rejects.toMatchObject({ code: "STUDIO_NEEDS_HUMAN", kind: "unexpected_screen" });
  });

  it("enforces browserDownloadsEnabled, extension checks, no-overwrite default, and atomic save in waitForDownload", async () => {
    const dir = await makeTempDir();
    const trigger = vi.fn(async () => undefined);
    const { page } = createMockPage();

    await expect(
      waitForDownload(page, trigger, {
        destinationPath: join(dir, "clip.mp4"),
        allowedExtensions: [".mp4"],
        browserDownloadsEnabled: false,
      }),
    ).rejects.toThrow("STUDIO_DOWNLOADS_DISABLED");
    expect(trigger).not.toHaveBeenCalled();

    // Disallowed extension cancels the download.
    const badDownload = createFakeDownload("malware.exe", new Uint8Array([1, 2, 3]));
    const badMock = createMockPage({ download: badDownload.download });
    await expect(
      waitForDownload(badMock.page, async () => undefined, {
        destinationPath: join(dir, "clip.mp4"),
        allowedExtensions: [".mp4"],
      }),
    ).rejects.toThrow("Unexpected download file type");
    expect(badDownload.cancel).toHaveBeenCalledTimes(1);

    // Happy path saves atomically and refuses overwrite unless explicitly allowed.
    const dest = join(dir, "clip.mp4");
    const goodDownload = createFakeDownload(
      "flow-render.mp4",
      new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]),
    );
    const goodMock = createMockPage({ download: goodDownload.download });
    const result = await waitForDownload(goodMock.page, async () => undefined, {
      destinationPath: dest,
      allowedExtensions: [".mp4"],
    });
    expect(result).toEqual({
      path: dest,
      sizeBytes: 8,
      suggestedFilename: "flow-render.mp4",
    });
    expect((await readFile(dest)).length).toBe(8);

    await expect(
      waitForDownload(goodMock.page, async () => undefined, {
        destinationPath: dest,
        allowedExtensions: [".mp4"],
      }),
    ).rejects.toThrow("Refusing to overwrite");
  });

  it("launches hidden persistent browsers with --headless=new, shares tabs per profile, and closes cleanly", async () => {
    const profileDir = await makeTempDir();
    const closedPages: number[] = [];
    const contextClose = vi.fn(async () => undefined);
    let pageSeq = 0;

    const launchPersistentContext = vi.fn(async (_dir: string, _opts: unknown) => {
      const ctx: StudioPlaywrightContext = {
        newPage: async () => {
          const id = ++pageSeq;
          const { page } = createMockPage();
          const origClose = page.close!;
          page.close = async () => {
            closedPages.push(id);
            await origClose();
          };
          return page;
        },
        close: contextClose,
      };
      return ctx;
    });

    const runtime: StudioPlaywrightRuntime = {
      chromium: {
        launch: vi.fn(),
        launchPersistentContext,
      },
    };

    const manager = new StudioBrowserManager({
      loadPlaywright: async () => runtime,
    });

    // Open two concurrent sessions on the same persistent profile; launch must run only once.
    const [sessionA, sessionB] = await Promise.all([
      manager.openSession({
        settings: DEFAULT_STUDIO_SETTINGS,
        profile: { kind: "persistent", id: "p1", userDataDir: profileDir },
        browserDownloadsEnabled: true,
      }),
      manager.openSession({
        settings: DEFAULT_STUDIO_SETTINGS,
        profile: { kind: "persistent", id: "p1", userDataDir: profileDir },
        browserDownloadsEnabled: true,
      }),
    ]);

    expect(launchPersistentContext).toHaveBeenCalledTimes(1);
    const launchOpts = launchPersistentContext.mock.calls[0]?.[1] as {
      headless: boolean;
      args: string[];
      acceptDownloads: boolean;
    };
    expect(launchOpts.headless).toBe(true);
    expect(launchOpts.args).toContain("--headless=new");
    expect(launchOpts.acceptDownloads).toBe(true);
    expect(sessionA.allowDesktop).toBe(false);
    expect(sessionA.visibility).toBe("hidden");

    await sessionA.close();
    expect(contextClose).not.toHaveBeenCalled();

    await sessionB.close();
    expect(closedPages).toHaveLength(2);
    expect(contextClose).toHaveBeenCalledTimes(1);
  });

  it("supports snapshot profiles and enforces GOOGLE_ULTRA_ALLOWED_HOSTS for existing-chrome", async () => {
    const browserClose = vi.fn(async () => undefined);
    const contextClose = vi.fn(async () => undefined);
    const newContext = vi.fn(async () => ({
      newPage: async () => createMockPage().page,
      close: contextClose,
    }));
    const launch = vi.fn(async () => ({
      newContext,
      close: browserClose,
    }));
    const attachChrome = vi.fn(async (_cdp, _target, allowedHosts: readonly string[]) => {
      if (!allowedHosts.includes("flow.google.com")) throw new Error("missing allowed host");
      return {
        page: {
          goto: async () => undefined,
          evaluate: async <T>() => "https://flow.google.com" as T,
          click: async () => undefined,
          insertText: async () => undefined,
          fill: async () => undefined,
          setFiles: async () => undefined,
          watchResponse: () => ({ body: async () => undefined, stop: () => undefined }),
          cookies: async () => [],
        },
        closed: new Promise<void>(() => undefined),
        close: vi.fn(async () => undefined),
      };
    });

    const manager = new StudioBrowserManager({
      loadPlaywright: async () => ({
        chromium: { launch, launchPersistentContext: vi.fn() },
      }),
      attachChrome:
        attachChrome as unknown as typeof import("../../social/browser/existing-chrome-session").attachExistingChrome,
    });

    const snapshotSession = await manager.openSession({
      settings: DEFAULT_STUDIO_SETTINGS,
      profile: {
        kind: "snapshot",
        id: "snap-1",
        storageState: { cookies: [], origins: [] },
      },
      browserDownloadsEnabled: false,
    });
    expect(newContext).toHaveBeenCalledWith(expect.objectContaining({ acceptDownloads: false }));
    await snapshotSession.close();
    expect(contextClose).toHaveBeenCalledTimes(1);
    expect(browserClose).toHaveBeenCalledTimes(1);

    const existingSession = await manager.openSession({
      settings: DEFAULT_STUDIO_SETTINGS,
      profile: {
        kind: "existing-chrome",
        selectedTarget: "target-1",
        cdp: {} as never,
      },
    });
    expect(attachChrome).toHaveBeenCalledWith(
      expect.anything(),
      "target-1",
      expect.arrayContaining([
        "flow.google.com",
        "gemini.google.com",
        "notebook.google.com",
        "labs.google",
      ]),
    );
    await existingSession.close();
  });

  it("provides resilient accessibility-first UI helpers and generation polling", async () => {
    const clicked: string[] = [];
    const { page, nodes } = createMockPage({
      url: "https://flow.google.com",
      nodes: [
        { role: "textbox", name: "Describe your video", visible: true },
        {
          role: "combobox",
          name: "Aspect ratio",
          visible: true,
          onClick: () => {
            clicked.push("open-ratio");
            nodes.push({
              role: "option",
              name: "9:16",
              visible: true,
              onClick: () => clicked.push("pick-9:16"),
            });
          },
        },
        { selector: 'input[type="file"]', visible: false },
        {
          role: "button",
          name: "Generate",
          visible: true,
          onClick: () => clicked.push("generate"),
        },
      ],
    });

    await fillPromptBox(page, "Cinematic sunset over Istanbul");
    expect(nodes[0]?.value).toBe("Cinematic sunset over Istanbul");

    await selectOptionByLabel(page, [{ role: "combobox", name: /aspect ratio/i }], ["9:16"]);
    expect(clicked).toEqual(["open-ratio", "pick-9:16"]);

    await uploadFilesToInput(page, ["/tmp/ingredient-1.png"]);
    expect(nodes[2]?.files).toEqual(["/tmp/ingredient-1.png"]);

    await clickByRoleOrLabel(page, [{ role: "button", name: /^generate$/i }]);
    expect(clicked).toContain("generate");

    let polls = 0;
    const ready = await waitForGenerationComplete(page, {
      surfaceUrl: "https://flow.google.com",
      timeoutMs: 2_000,
      pollIntervalMs: 5,
      isReady: async () => {
        polls += 1;
        return polls >= 2 ? "done" : false;
      },
    });
    expect(ready).toBe("done");
    expect(polls).toBe(2);
  });
});
