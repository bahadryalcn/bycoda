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
import { buildFlowMusicPrompt, runFlowMusic } from "./flow-music";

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

function createFlowMusicPage(
  options: {
    redirectUrl?: string;
    probeOverride?: Record<string, unknown>;
    twoStepPlan?: boolean;
    downloadName?: string;
  } = {},
) {
  let currentUrl = "about:blank";
  let pendingDownload: ((dl: StudioDownload) => void) | undefined;
  const actions: string[] = [];
  const uploads: string[][] = [];
  let promptFilled = "";

  const planRegion: MockNode = {
    role: "region",
    name: "Song Plan",
    text: "0:00 Intro (warm Rhodes)\n0:20 Verse (crisp percussion)\n0:50 Chorus (uplifting brass)",
    visible: false,
  };
  const approvePlanButton: MockNode = {
    role: "button",
    name: "Generate track",
    visible: false,
    onClick: () => {
      actions.push("approve-plan");
      approvePlanButton.visible = false;
      downloadButton.visible = true;
    },
  };
  const downloadButton: MockNode = {
    role: "button",
    name: "Download WAV",
    visible: false,
    onClick: () => {
      actions.push("download-audio");
      pendingDownload?.({
        suggestedFilename: () => options.downloadName ?? "lyria4-48khz.wav",
        path: async () => null,
        saveAs: async (dest: string) => {
          await writeFileAtomic(dest, new Uint8Array([82, 73, 70, 70, 36, 0, 0, 0]));
        },
        failure: async () => null,
      });
    },
  };

  const nodes: MockNode[] = [
    { role: "tab", name: "Music", visible: true, onClick: () => actions.push("tab-music") },
    {
      role: "button",
      name: "Lyria 4",
      visible: true,
      onClick: () => actions.push("engine-lyria-4"),
    },
    {
      role: "button",
      name: "Instrumental",
      visible: true,
      onClick: () => actions.push("vocal-instrumental"),
    },
    { selector: 'input[type="file"][accept*="audio"]', visible: false },
    { role: "textbox", name: "Describe your song", visible: true },
    {
      role: "button",
      name: "Create Plan",
      visible: true,
      onClick: () => {
        actions.push("create-plan");
        planRegion.visible = true;
      },
    },
    {
      role: "button",
      name: "Plan & Generate",
      visible: true,
      onClick: () => {
        actions.push("plan-and-generate");
        planRegion.visible = true;
        if (options.twoStepPlan) {
          approvePlanButton.visible = true;
        } else {
          downloadButton.visible = true;
        }
      },
    },
    planRegion,
    approvePlanButton,
    downloadButton,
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
            node.selector && selector.split(",").some((part) => part.trim() === node.selector),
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
  const dir = await mkdtemp(join(tmpdir(), "bycoda-flow-music-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe("flow-music", () => {
  it("builds structured Lyria 4 prompts for plan, stem swap, section inpaint, and translation modes", () => {
    const prompt = buildFlowMusicPrompt({
      prompt: "Warm Anatolian psych-funk groove",
      mode: "swap_stem",
      targetStem: "bass",
      genre: "psych-funk",
      mood: "energetic",
      bpm: 112,
      key: "D minor",
      vocalMode: "instrumental",
      durationSec: 90,
      seed: 42,
      negativePrompt: "harsh distortion, autotune",
    });

    expect(prompt).toContain("Mode: Swap stem (bass).");
    expect(prompt).toContain(
      "Genre: psych-funk | Mood: energetic | BPM: 112 | Key: D minor | Vocals: instrumental | Duration: 90s | Seed: 42",
    );
    expect(prompt).toContain("Exclude: harsh distortion, autotune");

    const translated = buildFlowMusicPrompt({
      prompt: "Keep chorus melody identical",
      mode: "translate_lyrics",
      targetLanguage: "Turkish",
      lyrics: "[Chorus]\nShine into the night",
    });
    expect(translated).toContain("Mode: Translate vocals and lyrics into Turkish.");
    expect(translated).toContain("Lyrics:\n[Chorus]");
  });

  it("extracts songPlan cleanly in plan_only mode even when browser downloads are disabled", async () => {
    const mock = createFlowMusicPage();
    const result = await runFlowMusic(
      mock.page,
      {
        prompt: "Uplifting sunrise indie pop",
        mode: "plan_only",
        bpm: 120,
      },
      { browserDownloadsEnabled: false, pollIntervalMs: 5, actionTimeoutMs: 500 },
    );

    expect(result.mode).toBe("plan_only");
    expect(result.songPlan).toContain("0:00 Intro");
    expect(result.outputPath).toBeUndefined();
    expect(mock.actions).toContain("create-plan");
  });

  it("handles two-step Plan-First approval and captures 48 kHz WAV alongside songPlan", async () => {
    const dir = await makeTempDir();
    const outputPath = join(dir, "theme.wav");
    const mock = createFlowMusicPage({ twoStepPlan: true });

    const result = await runFlowMusic(
      mock.page,
      {
        prompt: "Cinematic synthwave pulse",
        engine: "lyria_4",
        mode: "plan_and_generate",
        vocalMode: "instrumental",
        durationSec: 60,
        format: "wav",
        outputPath,
      },
      { pollIntervalMs: 5, actionTimeoutMs: 500 },
    );

    expect(result.outputPath).toBe(outputPath);
    expect(result.sizeBytes).toBe(8);
    expect(result.songPlan).toContain("0:50 Chorus");
    expect(mock.actions).toEqual(
      expect.arrayContaining([
        "tab-music",
        "engine-lyria-4",
        "vocal-instrumental",
        "plan-and-generate",
        "approve-plan",
        "download-audio",
      ]),
    );
    expect((await readFile(outputPath)).length).toBe(8);
  });

  it("uploads reference audio, escalates auth/CAPTCHA gates, and blocks audio generation when downloads are disabled", async () => {
    const dir = await makeTempDir();
    const refMock = createFlowMusicPage({ downloadName: "lyria-ref.mp3" });
    const refResult = await runFlowMusic(
      refMock.page,
      {
        prompt: "Expand hummed melody into full acoustic folk track",
        mode: "audio_reference",
        referenceAudioPath: "/tmp/hum.wav",
        format: "mp3",
        outputPath: join(dir, "folk.mp3"),
      },
      { pollIntervalMs: 5, actionTimeoutMs: 500 },
    );
    expect(refResult.suggestedFilename).toBe("lyria-ref.mp3");
    expect(refMock.uploads).toEqual([["/tmp/hum.wav"]]);

    const loginMock = createFlowMusicPage({ redirectUrl: "https://accounts.google.com/v3/signin" });
    let err: unknown;
    try {
      await runFlowMusic(
        loginMock.page,
        { prompt: "Lo-fi beat", outputPath: join(dir, "lofi.wav") },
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

    const disabledMock = createFlowMusicPage();
    await expect(
      runFlowMusic(
        disabledMock.page,
        { prompt: "Lo-fi beat", outputPath: join(dir, "lofi2.wav") },
        { browserDownloadsEnabled: false },
      ),
    ).rejects.toThrow("STUDIO_DOWNLOADS_DISABLED");
    expect(disabledMock.actions).toHaveLength(0);
  });
});
