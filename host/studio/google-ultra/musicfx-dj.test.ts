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
import { runMusicFxDj } from "./musicfx-dj";

type MockNode = {
  role?: string;
  name?: string;
  label?: string;
  placeholder?: string;
  text?: string;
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

function createMusicFxDjPage(
  options: {
    redirectUrl?: string;
    probeOverride?: Record<string, unknown>;
  } = {},
) {
  let currentUrl = "about:blank";
  let pendingDownload: ((dl: StudioDownload) => void) | undefined;
  const actions: string[] = [];
  const filled: { role: string; name: string; value: string }[] = [];

  const stopButton: MockNode = {
    role: "button",
    name: "Stop recording",
    visible: false,
    onClick: () => {
      actions.push("stop-recording");
      stopButton.visible = false;
      downloadButton.visible = true;
    },
  };
  const downloadButton: MockNode = {
    role: "button",
    name: "Download WAV",
    visible: false,
    onClick: () => {
      actions.push("download-wav");
      pendingDownload?.({
        suggestedFilename: () => "musicfx-dj-loop.wav",
        path: async () => null,
        saveAs: async (dest: string) => {
          await writeFileAtomic(dest, new Uint8Array([82, 73, 70, 70, 96, 0, 0, 0]));
        },
        failure: async () => null,
      });
    },
  };

  const nodes: MockNode[] = [
    { role: "textbox", name: "Add prompt", visible: true },
    { role: "button", name: "Add", visible: true, onClick: () => actions.push("add-prompt") },
    { role: "slider", name: "Weight", visible: true },
    { role: "spinbutton", name: "BPM", visible: true },
    { role: "button", name: "A minor", visible: true, onClick: () => actions.push("key-a-minor") },
    { role: "slider", name: "Density", visible: true },
    { role: "slider", name: "Brightness", visible: true },
    { role: "button", name: "Play", visible: true, onClick: () => actions.push("play") },
    {
      role: "button",
      name: "Record",
      visible: true,
      onClick: () => {
        actions.push("record");
        stopButton.visible = true;
      },
    },
    stopButton,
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
    locator: () => createLocator(() => []),
    getByRole: (role, opts) => {
      const matched = () =>
        nodes.filter(
          (node) => node.role === role && matchesName(node.name, opts?.name, opts?.exact),
        );
      const base = createLocator(matched);
      if (role === "textbox" || role === "slider" || role === "spinbutton") {
        return {
          ...base,
          first: () => ({
            ...base,
            fill: async (value: string) => {
              const first = matched()[0];
              filled.push({ role, name: first?.name ?? role, value });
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

  return { page, actions, filled };
}

const tempDirs: string[] = [];
async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "bycoda-musicfx-dj-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe("musicfx-dj", () => {
  it("applies weighted prompts, BPM/key/density/brightness controls, records, and captures WAV download", async () => {
    const dir = await makeTempDir();
    const outputPath = join(dir, "ambient-bed.wav");
    const mock = createMusicFxDjPage();

    const result = await runMusicFxDj(
      mock.page,
      {
        prompts: [
          { text: "Warm analog synth pad", weight: 1.5 },
          { text: "Soft brushed drums", weight: 0.7 },
        ],
        bpm: 96,
        key: "A minor",
        density: 0.45,
        brightness: 0.65,
        recordDurationSec: 20,
        outputPath,
      },
      { recordWaitMs: 5, pollIntervalMs: 5, actionTimeoutMs: 500 },
    );

    expect(result.outputPath).toBe(outputPath);
    expect(result.sizeBytes).toBe(8);
    expect(result.recordDurationSec).toBe(20);
    expect(result.promptsApplied).toEqual([
      { text: "Warm analog synth pad", weight: 1.5 },
      { text: "Soft brushed drums", weight: 0.7 },
    ]);
    expect(mock.filled).toEqual(
      expect.arrayContaining([
        { role: "textbox", name: "Add prompt", value: "Warm analog synth pad" },
        { role: "slider", name: "Weight", value: "1.5" },
        { role: "textbox", name: "Add prompt", value: "Soft brushed drums" },
        { role: "slider", name: "Weight", value: "0.7" },
        { role: "spinbutton", name: "BPM", value: "96" },
        { role: "slider", name: "Density", value: "0.45" },
        { role: "slider", name: "Brightness", value: "0.65" },
      ]),
    );
    expect(mock.actions).toEqual(
      expect.arrayContaining([
        "goto:https://labs.google/fx/tools/music-fx-dj",
        "key-a-minor",
        "play",
        "record",
        "stop-recording",
        "download-wav",
      ]),
    );
    expect((await readFile(outputPath)).length).toBe(8);
  });

  it("validates parameter bounds, blocks disabled downloads, and escalates login/CAPTCHA gates", async () => {
    const dir = await makeTempDir();
    const mock = createMusicFxDjPage();

    await expect(
      runMusicFxDj(
        mock.page,
        { prompts: [{ text: "Lo-fi" }], outputPath: join(dir, "a.wav") },
        { browserDownloadsEnabled: false },
      ),
    ).rejects.toThrow("STUDIO_DOWNLOADS_DISABLED");

    await expect(
      runMusicFxDj(mock.page, {
        prompts: [{ text: "Lo-fi", weight: 3.0 }],
        outputPath: join(dir, "b.wav"),
      }),
    ).rejects.toThrow("weight must be between 0.1 and 2.0");

    await expect(
      runMusicFxDj(mock.page, {
        prompts: [{ text: "Lo-fi" }],
        bpm: 40,
        outputPath: join(dir, "c.wav"),
      }),
    ).rejects.toThrow("bpm must be between 60 and 200");

    const loginMock = createMusicFxDjPage({ redirectUrl: "https://accounts.google.com/v3/signin" });
    let err: unknown;
    try {
      await runMusicFxDj(
        loginMock.page,
        { prompts: [{ text: "Lo-fi" }], outputPath: join(dir, "d.wav") },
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

    const captchaMock = createMusicFxDjPage({ probeOverride: { challengeText: true } });
    await expect(
      runMusicFxDj(captchaMock.page, {
        prompts: [{ text: "Lo-fi" }],
        outputPath: join(dir, "e.wav"),
      }),
    ).rejects.toMatchObject({ code: "STUDIO_NEEDS_HUMAN", kind: "challenge" });
  });
});
