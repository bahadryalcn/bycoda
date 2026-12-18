import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  isStudioNeedsHumanError,
  type StudioLocator,
  type StudioPage,
} from "../browser/studio-browser";
import {
  formatGeminiMarkdown,
  readGeminiUsageStatus,
  resolveGeminiFreshChat,
  runGeminiWeb,
} from "./gemini-web";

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

function createGeminiWebPage(
  options: {
    initialUrl?: string;
    redirectUrl?: string;
    probeOverride?: Record<string, unknown>;
    requireStartResearch?: boolean;
    responseText?: string;
    citations?: { title: string; url: string }[];
    usageText?: string;
  } = {},
) {
  let currentUrl = options.initialUrl ?? "https://gemini.google.com/app/existing-chat";
  const actions: string[] = [];
  const uploads: string[][] = [];
  let promptFilled = "";
  let responseReady = false;

  const stopNode: MockNode = { role: "button", name: "Stop generating", visible: false };
  const copyNode: MockNode = { role: "button", name: "Copy response", visible: false };
  const startResearchNode: MockNode = {
    role: "button",
    name: "Start research",
    visible: false,
    onClick: () => {
      actions.push("start-research");
      startResearchNode.visible = false;
      stopNode.visible = true;
      setTimeout(() => {
        stopNode.visible = false;
        responseReady = true;
        copyNode.visible = true;
      }, 5);
    },
  };

  const nodes: MockNode[] = [
    { role: "button", name: "New chat", visible: true, onClick: () => actions.push("new-chat") },
    {
      role: "button",
      name: "Gemini 4 Carbon",
      visible: true,
      onClick: () => actions.push("model-carbon"),
    },
    {
      role: "button",
      name: "Deep Research",
      visible: true,
      onClick: () => actions.push("mode-deep-research"),
    },
    {
      role: "button",
      name: "Deep Think",
      visible: true,
      onClick: () => actions.push("mode-deep-think"),
    },
    {
      role: "switch",
      name: "Google Workspace",
      visible: true,
      onClick: () => actions.push("toggle-workspace"),
    },
    { selector: 'input[type="file"]', visible: false },
    { role: "textbox", name: "Ask Gemini", visible: true },
    {
      role: "button",
      name: "Send",
      visible: true,
      onClick: () => {
        actions.push("send");
        if (options.requireStartResearch) {
          startResearchNode.visible = true;
        } else {
          stopNode.visible = true;
          setTimeout(() => {
            stopNode.visible = false;
            responseReady = true;
            copyNode.visible = true;
          }, 5);
        }
      },
    },
    startResearchNode,
    stopNode,
    copyNode,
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
      if (expression.includes("model-response")) {
        return (
          responseReady
            ? {
                text: options.responseText ?? "Final synthesized report.",
                citations: options.citations ?? [],
              }
            : { text: "", citations: [] }
        ) as T;
      }
      if (expression.includes("document.querySelector('main')")) {
        return (options.usageText ??
          "Google AI Ultra active. 5-hour rolling compute quota refreshes in 2 hours 15 minutes.") as T;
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
    waitForEvent: async () => {
      throw new Error("Downloads not expected on Gemini Web");
    },
    screenshot: async () => new Uint8Array([137, 80, 78, 71]),
  };

  return { page, actions, uploads, getPrompt: () => promptFilled };
}

const tempDirs: string[] = [];
async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "bycoda-gemini-web-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe("gemini-web", () => {
  it("defaults freshChat to true for deep_think and deep_research to protect 5-hour quota", () => {
    expect(resolveGeminiFreshChat({ mode: "deep_think" })).toBe(true);
    expect(resolveGeminiFreshChat({ mode: "deep_research" })).toBe(true);
    expect(resolveGeminiFreshChat({ mode: "chat" })).toBe(false);
    expect(resolveGeminiFreshChat({ mode: "canvas" })).toBe(false);
    expect(resolveGeminiFreshChat({ mode: "deep_think", freshChat: false })).toBe(false);
    expect(resolveGeminiFreshChat({ mode: "chat", freshChat: true })).toBe(true);
  });

  it("formats Markdown responses with numbered citations", () => {
    const md = formatGeminiMarkdown("Executive summary", [
      { title: "Primary Report", url: "https://example.com/report" },
    ]);
    expect(md).toContain("Executive summary");
    expect(md).toContain("## Sources");
    expect(md).toContain("1. [Primary Report](https://example.com/report)");
  });

  it("runs Deep Research end-to-end with Start research confirmation, citations, and atomic Markdown save", async () => {
    const dir = await makeTempDir();
    const outputPath = join(dir, "research.md");
    const mock = createGeminiWebPage({
      requireStartResearch: true,
      responseText: "# Market Overview\n\nKey findings from primary sources.",
      citations: [
        { title: "Official Spec", url: "https://docs.example.com/spec" },
        { title: "Benchmark Study", url: "https://research.example.com/bench" },
      ],
    });

    const result = await runGeminiWeb(
      mock.page,
      {
        prompt: "Compare video diffusion codecs in 2026",
        mode: "deep_research",
        model: "carbon",
        includeWorkspace: true,
        attachments: ["/tmp/brief.pdf"],
        outputPath,
      },
      { pollIntervalMs: 5, actionTimeoutMs: 500 },
    );

    expect(result.freshChat).toBe(true);
    expect(result.responseText).toContain("Key findings from primary sources.");
    expect(result.citations).toHaveLength(2);
    expect(result.outputPath).toBe(outputPath);
    expect(mock.uploads).toEqual([["/tmp/brief.pdf"]]);
    expect(mock.actions).toEqual(
      expect.arrayContaining([
        "goto:https://gemini.google.com/app",
        "new-chat",
        "model-carbon",
        "mode-deep-research",
        "toggle-workspace",
        "send",
        "start-research",
      ]),
    );
    const saved = await readFile(outputPath, "utf8");
    expect(saved).toContain("## Sources");
    expect(saved).toContain("https://docs.example.com/spec");
  });

  it("reads Gemini usage status cleanly and escalates auth/CAPTCHA to StudioNeedsHumanError", async () => {
    const dir = await makeTempDir();
    const usageMock = createGeminiWebPage({
      usageText:
        "Deep Think usage limit reached. Resets in 1 hour 40 minutes. Flash-Lite fallback active.",
    });
    const status = await readGeminiUsageStatus(usageMock.page);
    expect(status.url).toBe("https://gemini.google.com/usage");
    expect(status.throttled).toBe(true);
    expect(status.refreshWindow).toContain("Resets in 1 hour 40 minutes");

    const loginMock = createGeminiWebPage({
      redirectUrl: "https://accounts.google.com/v3/signin",
    });
    let err: unknown;
    try {
      await runGeminiWeb(
        loginMock.page,
        { prompt: "Analyze architecture", mode: "deep_think" },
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

    const captchaMock = createGeminiWebPage({ probeOverride: { captchaFrame: true } });
    await expect(readGeminiUsageStatus(captchaMock.page)).rejects.toMatchObject({
      code: "STUDIO_NEEDS_HUMAN",
      kind: "challenge",
    });
  });
});
