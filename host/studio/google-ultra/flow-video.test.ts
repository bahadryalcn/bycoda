import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { writeFileAtomic } from "../../storage/atomic-write";
import {
  isStudioNeedsHumanError,
  type StudioDownload,
  type StudioLocator,
  type StudioPage,
} from "../browser/studio-browser";
import { buildFlowVideoPrompt, runFlowVideo } from "./flow-video";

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

function createLocator(getMatches: () => MockNode[]): StudioLocator {
  const make = (pick: (nodes: MockNode[]) => MockNode | undefined): StudioLocator => ({
    first: () => make((nodes) => nodes[0]),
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
      if (!target) throw new Error("Mock file input not found");
      target.files = Array.isArray(files) ? files : [files];
    },
    textContent: async () => pick(getMatches())?.text ?? null,
  });
  return make((nodes) => nodes[0]);
}

function createFlowVideoPage(
  options: {
    redirectUrl?: string;
    probeOverride?: Record<string, unknown>;
    captchaOnPoll?: number;
  } = {},
) {
  let currentUrl = "about:blank";
  let probeCalls = 0;
  let pendingDownload: ((dl: StudioDownload) => void) | undefined;
  const actions: string[] = [];
  const uploadedFiles: string[][] = [];
  let promptValue = "";

  const progressNode: MockNode = { role: "progressbar", name: "Generating", visible: false };
  const downloadNode: MockNode = {
    role: "button",
    name: "Download MP4",
    visible: false,
    onClick: () => {
      actions.push("download");
      pendingDownload?.({
        suggestedFilename: () => "flow-clip-4k.mp4",
        path: async () => null,
        saveAs: async (dest: string) => {
          await writeFileAtomic(dest, new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]));
        },
        failure: async () => null,
      });
    },
  };
  const upscaleNode: MockNode = {
    role: "button",
    name: "Upscale to 4K",
    visible: false,
    onClick: () => {
      actions.push("upscale-4k");
      upscaleNode.visible = false;
      downloadNode.visible = true;
    },
  };

  const nodes: MockNode[] = [
    { role: "tab", name: "Video", visible: true, onClick: () => actions.push("tab-video") },
    {
      role: "button",
      name: "Ingredients to Video",
      visible: true,
      onClick: () => actions.push("mode-ingredients"),
    },
    {
      role: "button",
      name: "Frames to Video",
      visible: true,
      onClick: () => actions.push("mode-frames"),
    },
    {
      role: "button",
      name: "Settings",
      visible: true,
      onClick: () => actions.push("open-settings"),
    },
    {
      role: "button",
      name: "Omni Flash 1.2",
      visible: true,
      onClick: () => actions.push("engine-omni"),
    },
    {
      role: "button",
      name: "Veo 3.1 Lite",
      visible: true,
      onClick: () => actions.push("engine-veo-lite"),
    },
    { role: "button", name: "9:16", visible: true, onClick: () => actions.push("ratio-9:16") },
    { role: "button", name: "8s", visible: true, onClick: () => actions.push("duration-8s") },
    { role: "button", name: "720p", visible: true, onClick: () => actions.push("res-720p") },
    {
      selector: 'input[type="file"]',
      visible: false,
    },
    {
      role: "textbox",
      name: "Describe your video",
      visible: true,
    },
    {
      role: "button",
      name: "Generate",
      visible: true,
      onClick: () => {
        actions.push("generate");
        progressNode.visible = true;
        // Finish generation on next poll check.
        setTimeout(() => {
          progressNode.visible = false;
          downloadNode.visible = true;
          upscaleNode.visible = true;
        }, 5);
      },
    },
    progressNode,
    upscaleNode,
    downloadNode,
  ];

  // Track prompt fills & file uploads cleanly.
  const page: StudioPage = {
    url: () => currentUrl,
    goto: async (url: string) => {
      currentUrl = options.redirectUrl ?? url;
      actions.push(`goto:${url}`);
    },
    evaluate: async <T>(expression: string) => {
      if (expression.includes("captchaFrame")) {
        probeCalls += 1;
        const captchaFrame =
          options.captchaOnPoll !== undefined && probeCalls >= options.captchaOnPoll;
        return {
          href: currentUrl,
          origin: new URL(currentUrl).origin,
          hostname: new URL(currentUrl).hostname,
          path: new URL(currentUrl).pathname,
          captchaFrame,
          challengeText: false,
          verificationField: false,
          loginGate: false,
          quotaWall: false,
          accessWall: false,
          ...options.probeOverride,
        } as T;
      }
      return "" as T;
    },
    locator: (selector: string) => {
      const base = createLocator(() =>
        nodes.filter(
          (node) =>
            node.selector === selector ||
            (selector.includes('input[type="file"]') && node.selector === 'input[type="file"]'),
        ),
      );
      return {
        ...base,
        first: () => ({
          ...base,
          setInputFiles: async (files: string | string[]) => {
            const list = Array.isArray(files) ? files : [files];
            uploadedFiles.push(list);
          },
        }),
      };
    },
    getByRole: (role, opts) => {
      const loc = createLocator(() =>
        nodes.filter(
          (node) => node.role === role && matchesName(node.name, opts?.name, opts?.exact),
        ),
      );
      if (role === "textbox") {
        return {
          ...loc,
          first: () => ({
            ...loc,
            fill: async (value: string) => {
              promptValue = value;
            },
          }),
        };
      }
      return loc;
    },
    getByLabel: (text, opts) =>
      createLocator(() =>
        nodes.filter((node) => matchesName(node.label ?? node.name, text, opts?.exact)),
      ),
    getByPlaceholder: (text, opts) =>
      createLocator(() => nodes.filter((node) => matchesName(node.placeholder, text, opts?.exact))),
    getByText: (text, opts) =>
      createLocator(() =>
        nodes.filter((node) => matchesName(node.text ?? node.name, text, opts?.exact)),
      ),
    waitForEvent: async () =>
      new Promise<StudioDownload>((resolve) => {
        pendingDownload = resolve;
      }),
    screenshot: async () => new Uint8Array([137, 80, 78, 71]),
  };

  return { page, actions, uploadedFiles, getPrompt: () => promptValue };
}

const tempDirs: string[] = [];
async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "bycoda-flow-video-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe("flow-video", () => {
  it("composes deterministic Flow video prompts with @ingredients, camera motion, and quoted dialogue", () => {
    const prompt = buildFlowVideoPrompt({
      prompt: "Tracking shot of @hero walking into a sunlit workshop",
      ingredients: [
        { label: "hero", path: "/tmp/hero.png" },
        { label: "coffee mug", path: "/tmp/mug.png" },
      ],
      cameraMotion: "push_in",
      dialogue: [
        { speaker: "Hero", line: "Welcome to the studio." },
        "Let's build something remarkable.",
      ],
      nativeAudio: true,
    });

    expect(prompt).toContain("Tracking shot of @hero walking into a sunlit workshop");
    expect(prompt).toContain("Ingredients: @coffee_mug");
    expect(prompt).not.toContain("Ingredients: @hero");
    expect(prompt).toContain("Camera motion: push_in.");
    expect(prompt).toContain(
      'Dialogue: Hero says: "Welcome to the studio." "Let\'s build something remarkable."',
    );

    const silent = buildFlowVideoPrompt({
      prompt: "Abstract product turntable",
      nativeAudio: false,
      dialogue: ["Should be omitted"],
    });
    expect(silent).toContain("Audio: silent");
    expect(silent).not.toContain("Should be omitted");
  });

  it("runs ingredients_to_video end-to-end with 4K upscale and MP4 download", async () => {
    const dir = await makeTempDir();
    const outputPath = join(dir, "launch-reel.mp4");
    const mock = createFlowVideoPage();

    const result = await runFlowVideo(
      mock.page,
      {
        prompt: "Editorial reveal of @bottle on warm travertine stone",
        mode: "ingredients_to_video",
        engine: "omni_flash_1_2",
        aspectRatio: "9:16",
        durationSec: 8,
        resolution: "4k",
        ingredients: [{ label: "bottle", path: "/tmp/bottle.png" }],
        cameraMotion: "push_in",
        dialogue: [{ speaker: "Host", line: "Crafted for daily rituals." }],
        outputPath,
      },
      { pollIntervalMs: 5, actionTimeoutMs: 500 },
    );

    expect(result.outputPath).toBe(outputPath);
    expect(result.sizeBytes).toBe(8);
    expect(result.upscaled).toBe(true);
    expect(mock.uploadedFiles).toEqual([["/tmp/bottle.png"]]);
    expect(mock.getPrompt()).toContain("Camera motion: push_in.");
    expect(mock.getPrompt()).toContain('Host says: "Crafted for daily rituals."');
    expect(mock.actions).toEqual(
      expect.arrayContaining([
        "mode-ingredients",
        "engine-omni",
        "ratio-9:16",
        "duration-8s",
        "res-720p",
        "generate",
        "upscale-4k",
        "download",
      ]),
    );
    expect((await readFile(outputPath)).length).toBe(8);
  });

  it("throws StudioNeedsHumanError with screenshot on login redirect and mid-run CAPTCHA", async () => {
    const dir = await makeTempDir();
    const loginMock = createFlowVideoPage({
      redirectUrl: "https://accounts.google.com/v3/signin",
    });

    let loginErr: unknown;
    try {
      await runFlowVideo(
        loginMock.page,
        { prompt: "Ocean wave", outputPath: join(dir, "out.mp4") },
        { needsHumanDir: dir, pollIntervalMs: 5 },
      );
    } catch (error) {
      loginErr = error;
    }
    expect(isStudioNeedsHumanError(loginErr)).toBe(true);
    expect((loginErr as { kind: string }).kind).toBe("login");
    expect(
      (await stat((loginErr as { screenshotPath: string }).screenshotPath)).size,
    ).toBeGreaterThan(0);

    const captchaMock = createFlowVideoPage({ captchaOnPoll: 2 });
    await expect(
      runFlowVideo(
        captchaMock.page,
        { prompt: "Ocean wave", outputPath: join(dir, "out2.mp4") },
        { needsHumanDir: dir, pollIntervalMs: 5, actionTimeoutMs: 500 },
      ),
    ).rejects.toMatchObject({ code: "STUDIO_NEEDS_HUMAN", kind: "challenge" });
  });

  it("refuses immediately when browserDownloadsEnabled is false and validates Veo Lite durations", async () => {
    const dir = await makeTempDir();
    const mock = createFlowVideoPage();
    await expect(
      runFlowVideo(
        mock.page,
        { prompt: "Test clip", outputPath: join(dir, "out.mp4") },
        { browserDownloadsEnabled: false },
      ),
    ).rejects.toThrow("STUDIO_DOWNLOADS_DISABLED");
    expect(mock.actions).toHaveLength(0);

    await expect(
      runFlowVideo(mock.page, {
        prompt: "Test clip",
        engine: "veo_3_1_lite",
        durationSec: 5,
        outputPath: join(dir, "out.mp4"),
      }),
    ).rejects.toThrow("4, 6, or 8");
  });
});
