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
import { runGeminiNotebook } from "./gemini-notebook";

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

function createNotebookPage(
  options: {
    redirectUrl?: string;
    probeOverride?: Record<string, unknown>;
  } = {},
) {
  let currentUrl = "about:blank";
  let pendingDownload: ((dl: StudioDownload) => void) | undefined;
  const actions: string[] = [];
  const filled: { target: string; value: string }[] = [];
  const uploads: string[][] = [];

  const downloadAudioButton: MockNode = {
    role: "button",
    name: "Download audio",
    visible: false,
    onClick: () => {
      actions.push("download-audio");
      pendingDownload?.({
        suggestedFilename: () => "notebook-overview.wav",
        path: async () => null,
        saveAs: async (dest: string) => {
          await writeFileAtomic(dest, new Uint8Array([82, 73, 70, 70, 64, 0, 0, 0]));
        },
        failure: async () => null,
      });
    },
  };
  const briefingRegion: MockNode = {
    role: "region",
    name: "Briefing Doc",
    text: "# Executive Briefing\n\nKey synthesis from all attached sources.",
    visible: false,
  };

  const nodes: MockNode[] = [
    {
      role: "button",
      name: "New notebook",
      visible: true,
      onClick: () => actions.push("new-notebook"),
    },
    { role: "textbox", name: "Notebook title", visible: true },
    {
      role: "button",
      name: "Add source",
      visible: true,
      onClick: () => actions.push("add-source"),
    },
    { role: "button", name: "Website", visible: true, onClick: () => actions.push("source-url") },
    { role: "textbox", name: "Paste URL", visible: true },
    {
      role: "button",
      name: "Copied text",
      visible: true,
      onClick: () => actions.push("source-text"),
    },
    { role: "textbox", name: "Paste text", visible: true },
    { role: "button", name: "Insert", visible: true, onClick: () => actions.push("insert-source") },
    { selector: 'input[type="file"]', visible: false },
    { role: "button", name: "Customize", visible: true, onClick: () => actions.push("customize") },
    { role: "button", name: "Debate", visible: true, onClick: () => actions.push("format-debate") },
    {
      role: "switch",
      name: "Immersive",
      visible: true,
      onClick: () => actions.push("toggle-immersive"),
    },
    { role: "button", name: "Turkish", visible: true, onClick: () => actions.push("lang-tr") },
    { role: "textbox", name: "Custom instructions", visible: true },
    {
      role: "button",
      name: "Generate Audio Overview",
      visible: true,
      onClick: () => {
        actions.push("generate-audio");
        downloadAudioButton.visible = true;
      },
    },
    {
      role: "button",
      name: "Briefing doc",
      visible: true,
      onClick: () => {
        actions.push("generate-brief");
        briefingRegion.visible = true;
      },
    },
    downloadAudioButton,
    briefingRegion,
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
            uploads.push(Array.isArray(files) ? files : [files]);
          },
        }),
      };
    },
    getByRole: (role, opts) => {
      const matched = () =>
        nodes.filter(
          (node) => node.role === role && matchesName(node.name, opts?.name, opts?.exact),
        );
      const base = createLocator(matched);
      if (role === "textbox") {
        return {
          ...base,
          first: () => ({
            ...base,
            fill: async (value: string) => {
              const firstNode = matched()[0];
              filled.push({ target: firstNode?.name ?? "textbox", value });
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

  return { page, actions, filled, uploads };
}

const tempDirs: string[] = [];
async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "bycoda-notebook-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe("gemini-notebook", () => {
  it("attaches url, text, and file sources and downloads an Immersive Debate Audio Overview", async () => {
    const dir = await makeTempDir();
    const outputPath = join(dir, "podcast.wav");
    const mock = createNotebookPage();

    const result = await runGeminiNotebook(
      mock.page,
      {
        notebookTitle: "Q4 Product Launch",
        mode: "audio_overview",
        sources: [
          { type: "url", value: "https://example.com/launch-blog" },
          { type: "text", value: "Internal customer feedback highlights." },
          { type: "file", value: "/tmp/deck.pdf" },
        ],
        audioFormat: "debate",
        immersive: true,
        language: "Turkish",
        customInstructions: "Focus on practical developer impact.",
        outputPath,
      },
      { pollIntervalMs: 5, actionTimeoutMs: 500 },
    );

    expect(result.outputPath).toBe(outputPath);
    expect(result.sourcesAttached).toBe(3);
    expect(result.immersive).toBe(true);
    expect(result.audioFormat).toBe("debate");
    expect(result.sizeBytes).toBe(8);
    expect(mock.uploads).toEqual([["/tmp/deck.pdf"]]);
    expect(mock.filled).toEqual(
      expect.arrayContaining([
        { target: "Notebook title", value: "Q4 Product Launch" },
        { target: "Paste URL", value: "https://example.com/launch-blog" },
        { target: "Paste text", value: "Internal customer feedback highlights." },
        { target: "Custom instructions", value: "Focus on practical developer impact." },
      ]),
    );
    expect(mock.actions).toEqual(
      expect.arrayContaining([
        "new-notebook",
        "format-debate",
        "toggle-immersive",
        "lang-tr",
        "generate-audio",
        "download-audio",
      ]),
    );
    expect((await readFile(outputPath)).length).toBe(8);
  });

  it("extracts and saves study_brief even when browser downloads are disabled", async () => {
    const dir = await makeTempDir();
    const outputPath = join(dir, "brief.md");
    const mock = createNotebookPage();

    const result = await runGeminiNotebook(
      mock.page,
      {
        mode: "study_brief",
        sources: [{ type: "text", value: "Research notes" }],
        outputPath,
      },
      { browserDownloadsEnabled: false, pollIntervalMs: 5, actionTimeoutMs: 500 },
    );

    expect(result.briefingText).toContain("Executive Briefing");
    expect(await readFile(outputPath, "utf8")).toContain("Key synthesis");
  });

  it("rejects non-Notebook URLs, disabled downloads for audio, and escalates auth/CAPTCHA gates", async () => {
    const dir = await makeTempDir();
    const mock = createNotebookPage();

    await expect(
      runGeminiNotebook(
        mock.page,
        {
          sources: [{ type: "text", value: "Notes" }],
          outputPath: join(dir, "a.wav"),
        },
        { browserDownloadsEnabled: false },
      ),
    ).rejects.toThrow("STUDIO_DOWNLOADS_DISABLED");

    await expect(
      runGeminiNotebook(mock.page, {
        notebookUrl: "https://evil.example.com/notebook/1",
        sources: [],
        outputPath: join(dir, "b.wav"),
      }),
    ).rejects.toThrow("notebook.google.com");

    const loginMock = createNotebookPage({ redirectUrl: "https://accounts.google.com/signin" });
    let err: unknown;
    try {
      await runGeminiNotebook(
        loginMock.page,
        { sources: [{ type: "text", value: "Notes" }], outputPath: join(dir, "c.wav") },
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

    const captchaMock = createNotebookPage({ probeOverride: { captchaFrame: true } });
    await expect(
      runGeminiNotebook(captchaMock.page, {
        sources: [{ type: "text", value: "Notes" }],
        outputPath: join(dir, "d.wav"),
      }),
    ).rejects.toMatchObject({ code: "STUDIO_NEEDS_HUMAN", kind: "challenge" });
  });
});
