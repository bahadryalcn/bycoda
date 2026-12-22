// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetRetainedState } from "../../../shared/hooks/useRetainedState";
import { createAppQueryClient } from "../../../shared/lib/queryClient";
import type {
  ReviewGuide,
  ReviewGuideResult,
  ReviewGuideSettings,
} from "../../../shared/model/host-contracts/pull-requests";
import { OPEN_SETTINGS_EVENT } from "../../settings/public/settingsLink";

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  hostSupports: vi.fn(async () => true),
}));
vi.mock("../model/pullRequestClient", async (original) => ({
  ...(await original<object>()),
  pullRequestRequest: mocks.request,
}));
vi.mock("../../connections/public/hostFeatureClient", () => ({
  featureHost: vi.fn(async () => ({})),
  hostSupports: mocks.hostSupports,
  hostFeatureRequest: vi.fn(),
}));
vi.mock("../hooks/usePullRequestInterest", () => ({ usePullRequestInterest: () => {} }));
vi.mock("../model/guideRuns", () => ({ watchGuideRun: vi.fn() }));
// The diff reader is the source-control feature's; here it only shows the lines it was given.
vi.mock("../../source-control/public/UnifiedDiffView", () => ({
  UnifiedDiffView: ({
    files,
  }: {
    files: { label: string; blocks: { lines: { text: string }[] }[] }[];
  }) =>
    createElement(
      "pre",
      { "data-excerpt-diff": files[0]!.label },
      files[0]!.blocks.flatMap((block) => block.lines.map((line) => line.text)).join("\n"),
    ),
}));

import { PrGuideTab } from "./PrGuideTab";

const REF = { host: "github.com", repo: "acme/web", number: 42 } as const;
const HEAD = "a".repeat(40);
const OLD = "b".repeat(40);
const PATCH = [
  "diff --git a/src/a.ts b/src/a.ts",
  "--- a/src/a.ts",
  "+++ b/src/a.ts",
  "@@ -1,2 +1,3 @@",
  " one",
  "+two",
  " three",
].join("\n");

const GUIDE: ReviewGuide = {
  headSha: HEAD,
  generatedAt: 1_700_000_000_000,
  model: { harness: "claude", model: "sonnet" },
  stops: [
    {
      title: "Where the request starts",
      summary: "The handler now validates first.",
      attention: { kind: "contract", note: "Callers must send a token." },
      excerpts: [{ path: "src/a.ts", side: "new", start: 2, end: 2, caption: "The new check" }],
      files: [{ path: "src/b.ts", note: "Same rename" }],
      notes: [{ path: "src/a.ts", line: 2, title: "Validation", body: "Runs before parsing." }],
      questions: ["Should an expired token retry?"],
    },
    {
      title: "Tests",
      summary: "",
      attention: null,
      excerpts: [],
      files: [],
      notes: [],
      questions: [],
    },
  ],
};

function guideResult(partial: Partial<ReviewGuideResult>): ReviewGuideResult {
  return { guide: null, currentHeadSha: HEAD, stale: false, run: null, ...partial };
}

function host(input: {
  guide: ReviewGuideResult;
  write?: ReviewGuideResult;
  settings?: ReviewGuideSettings;
}) {
  return async (_cwd: string, method: string) => {
    switch (method) {
      case "pullRequests.guide.get":
        return input.guide;
      case "pullRequests.guide.write":
        return input.write ?? input.guide;
      case "pullRequests.guide.settings.get":
        return { global: input.settings ?? { enabled: true }, project: null };
      case "pullRequests.diff":
        return { headSha: HEAD, baseSha: OLD, patch: PATCH, files: [], truncated: false };
    }
    throw new Error(`Unexpected ${method}`);
  };
}

describe("PrGuideTab", () => {
  let container: HTMLDivElement;
  let root: Root;
  const client = createAppQueryClient();
  const render = () =>
    act(async () =>
      root.render(
        createElement(
          QueryClientProvider,
          { client },
          createElement(PrGuideTab, { cwd: "/repo", pullRequest: REF, headSha: HEAD }),
        ),
      ),
    );
  const text = () => container.textContent ?? "";
  const button = (label: string) =>
    [...container.querySelectorAll("button")].find((node) => node.textContent?.trim() === label);
  const click = (node: Element | undefined) =>
    act(async () => {
      node!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    client.clear();
    resetRetainedState();
    mocks.request.mockReset();
    mocks.hostSupports.mockReset();
    mocks.hostSupports.mockResolvedValue(true);
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  it("offers to write a guide and shows the run it starts", async () => {
    mocks.request.mockImplementation(
      host({
        guide: guideResult({}),
        write: guideResult({ run: { state: "running", headSha: HEAD, startedAt: 1 } }),
      }),
    );
    await render();
    await vi.waitFor(() => expect(text()).toContain("No review guide yet"));
    await click(button("Write guide"));
    await vi.waitFor(() => expect(text()).toContain("Writing the review guide"));
    expect(text()).toContain("Reading the changes…");
    expect(mocks.request).toHaveBeenCalledWith("/repo", "pullRequests.guide.write", {
      ref: REF,
      expectedHeadSha: HEAD,
    });
  });

  it("shows why a run failed and tries again", async () => {
    mocks.request.mockImplementation(
      host({
        guide: guideResult({
          run: { state: "failed", headSha: HEAD, failedAt: 2, detail: "agent exited with 1" },
        }),
      }),
    );
    await render();
    await vi.waitFor(() => expect(text()).toContain("Could not write the review guide"));
    await click(button("Try again"));
    await vi.waitFor(() =>
      expect(mocks.request).toHaveBeenCalledWith(
        "/repo",
        "pullRequests.guide.write",
        expect.anything(),
      ),
    );
  });

  it("points to Settings when review guides are off", async () => {
    mocks.request.mockImplementation(
      host({ guide: guideResult({}), settings: { enabled: false } }),
    );
    const opened = vi.fn();
    window.addEventListener(OPEN_SETTINGS_EVENT, opened);
    await render();
    await vi.waitFor(() => expect(text()).toContain("Review guides are off"));
    expect(button("Write guide")).toBeUndefined();
    await click(button("Open settings"));
    window.removeEventListener(OPEN_SETTINGS_EVENT, opened);
    expect((opened.mock.calls[0]![0] as CustomEvent).detail).toBe("integrations");
  });

  it("tours the stops: rail progress, excerpts, notes, Previous and Next", async () => {
    mocks.request.mockImplementation(host({ guide: guideResult({ guide: GUIDE }) }));
    await render();
    await vi.waitFor(() =>
      expect(container.querySelector("[data-pr-guide-progress]")?.textContent).toBe("1 of 2 seen"),
    );
    const stop = () => container.querySelector("[data-pr-guide-stop]")!;
    expect(stop().textContent).toContain("Stop 1 of 2");
    expect(stop().textContent).toContain("Where the request starts");
    expect(stop().textContent).toContain("Contract");
    expect(stop().textContent).toContain("Callers must send a token.");
    await vi.waitFor(() =>
      expect(container.querySelector("[data-excerpt-diff]")?.textContent).toBe("two"),
    );
    expect(container.querySelector("[data-pr-guide-excerpt]")?.textContent).toContain(
      "The new check",
    );
    expect(container.querySelector("[data-pr-guide-notes]")?.textContent).toContain("AValidation");
    expect(container.querySelector("[data-pr-guide-files]")?.textContent).toContain("src/b.ts");
    // A disabled button with a reason stays focusable for its tooltip.
    expect(button("Previous")?.getAttribute("aria-disabled")).toBe("true");
    expect(container.querySelector('[aria-current="step"]')?.textContent).toContain(
      "Where the request starts",
    );

    await click(button("Next"));
    expect(stop().textContent).toContain("Stop 2 of 2");
    expect(container.querySelector("[data-pr-guide-progress]")?.textContent).toBe("2 of 2 seen");
    expect(button("Next")?.getAttribute("aria-disabled")).toBe("true");
    expect(container.querySelectorAll("[data-pr-guide-rail] .sr-only")).toHaveLength(2);

    await click(container.querySelector('[data-pr-guide-rail-stop="0"]')!);
    expect(stop().textContent).toContain("Stop 1 of 2");
  });

  it("asks a stop's question in the chat", async () => {
    mocks.request.mockImplementation(host({ guide: guideResult({ guide: GUIDE }) }));
    const asked = vi.fn();
    window.addEventListener("bycoda:add-to-chat", asked);
    await render();
    await vi.waitFor(() => expect(button("Ask")).toBeDefined());
    await click(button("Ask"));
    window.removeEventListener("bycoda:add-to-chat", asked);
    const detail = (asked.mock.calls[0]![0] as CustomEvent<{ text: string; mode: string }>).detail;
    expect(detail.mode).toBe("plain");
    expect(detail.text).toContain("acme/web#42");
    expect(detail.text).toContain("Should an expired token retry?");
  });

  it("marks a guide of an older push and rewrites it", async () => {
    mocks.request.mockImplementation(
      host({
        guide: guideResult({ guide: { ...GUIDE, headSha: OLD }, stale: true }),
        write: guideResult({
          guide: { ...GUIDE, headSha: OLD },
          stale: true,
          run: { state: "running", headSha: HEAD, startedAt: 3 },
        }),
      }),
    );
    await render();
    await vi.waitFor(() => expect(text()).toContain("Written before the latest push"));
    await click(button("Rewrite"));
    await vi.waitFor(() => expect(text()).toContain("Rewriting the guide for the latest push…"));
    expect(container.querySelector("[data-pr-guide-stop]")).not.toBeNull();
  });
});
