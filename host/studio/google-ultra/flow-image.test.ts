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
import { buildFlowImagePrompt, runFlowImage } from "./flow-image";

type MockNode = {
  role?: string;
  name?: string;
  label?: string;
  placeholder?: string;
  text?: string;
  selector?: string;
  visible?: boolean;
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
    fill: async () => undefined,
    setInputFiles: async () => undefined,
    textContent: async () => pick(getMatches())?.text ?? null,
  });
  return make((nodes) => nodes[0]);
}

function createFlowImagePage(
  options: {
    redirectUrl?: string;
    probeOverride?: Record<string, unknown>;
  } = {},
) {
  let currentUrl = "about:blank";
  let pendingDownload: ((dl: StudioDownload) => void) | undefined;
  const actions: string[] = [];
  const uploads: { selector: string; files: string[] }[] = [];
  let promptFilled = "";

  const progressNode: MockNode = { role: "progressbar", name: "Generating", visible: false };
  const upscale8kNode: MockNode = {
    role: "button",
    name: "Upscale to 8K",
    visible: false,
    onClick: () => {
      actions.push("upscale-8k");
      upscale8kNode.visible = false;
      downloadNode.visible = true;
    },
  };
  const downloadNode: MockNode = {
    role: "button",
    name: "Download PNG",
    visible: false,
    onClick: () => {
      actions.push("download-png");
      pendingDownload?.({
        suggestedFilename: () => "nano-banana-8k.png",
        path: async () => null,
        saveAs: async (dest: string) => {
          await writeFileAtomic(dest, new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]));
        },
        failure: async () => null,
      });
    },
  };

  const nodes: MockNode[] = [
    { role: "tab", name: "Images", visible: true, onClick: () => actions.push("tab-images") },
    {
      role: "button",
      name: "Text to Image",
      visible: true,
      onClick: () => actions.push("mode-text"),
    },
    {
      role: "button",
      name: "Whisk Remix",
      visible: true,
      onClick: () => actions.push("mode-whisk"),
    },
    { role: "button", name: "1:1", visible: true, onClick: () => actions.push("ratio-1:1") },
    { role: "button", name: "4:5", visible: true, onClick: () => actions.push("ratio-4:5") },
    { role: "button", name: "2K", visible: true, onClick: () => actions.push("res-2k") },
    { role: "button", name: "PNG", visible: true, onClick: () => actions.push("fmt-png") },
    {
      role: "switch",
      name: "Transparent background",
      visible: true,
      onClick: () => actions.push("toggle-transparent"),
    },
    { selector: 'input[type="file"][data-slot="subject"]', visible: false },
    { selector: 'input[type="file"][data-slot="scene"]', visible: false },
    { selector: 'input[type="file"][data-slot="style"]', visible: false },
    { role: "textbox", name: "Describe your image", visible: true },
    {
      role: "button",
      name: "Generate",
      visible: true,
      onClick: () => {
        actions.push("generate");
        progressNode.visible = true;
        setTimeout(() => {
          progressNode.visible = false;
          downloadNode.visible = true;
          upscale8kNode.visible = true;
        }, 5);
      },
    },
    progressNode,
    upscale8kNode,
    downloadNode,
  ];

  const page: StudioPage = {
    url: () => currentUrl,
    goto: async (url: string) => {
      currentUrl = options.redirectUrl ?? url;
      actions.push(`goto:${url}`);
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
          ...options.probeOverride,
        } as T;
      }
      return "" as T;
    },
    locator: (selector: string) => {
      const matched = () =>
        nodes.filter(
          (node) =>
            node.selector && selector.split(",").some((part) => part.trim() === node.selector),
        );
      const base = createLocator(matched);
      return {
        ...base,
        first: () => ({
          ...base,
          setInputFiles: async (files: string | string[]) => {
            uploads.push({ selector, files: Array.isArray(files) ? files : [files] });
          },
        }),
      };
    },
    getByRole: (role, opts) => {
      const base = createLocator(() =>
        nodes.filter(
          (node) => node.role === role && matchesName(node.name, opts?.name, opts?.exact),
        ),
      );
      if (role === "textbox") {
        return {
          ...base,
          first: () => ({
            ...base,
            fill: async (value: string) => {
              promptFilled = value;
            },
          }),
        };
      }
      return base;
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

  return { page, actions, uploads, getPrompt: () => promptFilled };
}

const tempDirs: string[] = [];
async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "bycoda-flow-image-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe("flow-image", () => {
  it("builds transparent and ingredient-ready image prompts", () => {
    const prompt = buildFlowImagePrompt({
      prompt: "Ceramic espresso cup in matte charcoal",
      mode: "ingredient_create",
      transparent: true,
    });
    expect(prompt).toContain("Ceramic espresso cup");
    expect(prompt).toContain("Flow Ingredient");
    expect(prompt).toContain("Transparent background");
  });

  it("generates transparent PNG with 8K upscale and saves cleanly to outputPath", async () => {
    const dir = await makeTempDir();
    const outputPath = join(dir, "product-packshot.png");
    const mock = createFlowImagePage();

    const result = await runFlowImage(
      mock.page,
      {
        prompt: "Minimalist glass perfume bottle",
        mode: "text_to_image",
        aspectRatio: "4:5",
        resolution: "8k_upscale",
        format: "jpg", // forced to png when transparent is true
        transparent: true,
        outputPath,
      },
      { pollIntervalMs: 5, actionTimeoutMs: 500 },
    );

    expect(result.outputPath).toBe(outputPath);
    expect(result.format).toBe("png");
    expect(result.transparent).toBe(true);
    expect(result.upscaled).toBe(true);
    expect(mock.actions).toEqual(
      expect.arrayContaining([
        "tab-images",
        "mode-text",
        "ratio-4:5",
        "toggle-transparent",
        "generate",
        "upscale-8k",
        "download-png",
      ]),
    );
    expect(mock.getPrompt()).toContain("Transparent background");
    expect((await readFile(outputPath)).length).toBe(8);
  });

  it("uploads subject, scene, and style images in whisk_remix mode", async () => {
    const dir = await makeTempDir();
    const outputPath = join(dir, "whisk.png");
    const mock = createFlowImagePage();

    const result = await runFlowImage(
      mock.page,
      {
        prompt: "Blend smoothly with editorial lighting",
        mode: "whisk_remix",
        subjectPath: "/tmp/subject.png",
        scenePath: "/tmp/scene.png",
        stylePath: "/tmp/style.png",
        outputPath,
      },
      { pollIntervalMs: 5, actionTimeoutMs: 500 },
    );

    expect(result.mode).toBe("whisk_remix");
    expect(mock.uploads.map((item) => item.files)).toEqual([
      ["/tmp/subject.png"],
      ["/tmp/scene.png"],
      ["/tmp/style.png"],
    ]);
  });

  it("escalates login/CAPTCHA to StudioNeedsHumanError and refuses when downloads are disabled", async () => {
    const dir = await makeTempDir();
    const loginMock = createFlowImagePage({ redirectUrl: "https://accounts.google.com/signin" });
    let err: unknown;
    try {
      await runFlowImage(
        loginMock.page,
        { prompt: "Poster", outputPath: join(dir, "a.png") },
        { needsHumanDir: dir },
      );
    } catch (caught) {
      err = caught;
    }
    expect(isStudioNeedsHumanError(err)).toBe(true);
    expect((err as { kind: string }).kind).toBe("login");
    expect((await stat((err as { screenshotPath: string }).screenshotPath)).size).toBeGreaterThan(
      0,
    );

    const captchaMock = createFlowImagePage({ probeOverride: { challengeText: true } });
    await expect(
      runFlowImage(captchaMock.page, { prompt: "Poster", outputPath: join(dir, "b.png") }),
    ).rejects.toMatchObject({ code: "STUDIO_NEEDS_HUMAN", kind: "challenge" });

    const disabledMock = createFlowImagePage();
    await expect(
      runFlowImage(
        disabledMock.page,
        { prompt: "Poster", outputPath: join(dir, "c.png") },
        { browserDownloadsEnabled: false },
      ),
    ).rejects.toThrow("STUDIO_DOWNLOADS_DISABLED");
    expect(disabledMock.actions).toHaveLength(0);
  });
});
