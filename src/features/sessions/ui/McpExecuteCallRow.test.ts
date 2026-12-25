// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { extractToolPreview, titleFromToolInput } from "../../../integrations/harness/core/preview";
import { BYWIRE_LABEL } from "../../../shared/model/bycoda-tool-guidance";
import type { Block } from "../model/session";
import { ActivityDock } from "./ActivityDock";
import { AgentTranscript } from "./AgentTranscript";

vi.mock("../../connections/public/delegatedRuns", () => ({
  useDelegatedRunDiscovery: () => ({ error: undefined, retry: () => {} }),
}));

let container: HTMLDivElement;
let root: Root;

function executeBlock(
  input: Record<string, unknown>,
  result?: unknown,
  status = "completed",
  extraTool?: Partial<NonNullable<Block["tool"]>>,
): Block {
  const name = "mcp__bycoda-conversation__conversation_tools_call";
  const rawInput = { id: "conversation:mcp.execute", input };
  const preview = extractToolPreview(
    { title: name, name, kind: "other", rawInput },
    { title: name, name, kind: "other", rawInput },
  );
  if (!preview) throw new Error("Expected a tool preview");
  return {
    id: "mcp-exec-1",
    role: "tool",
    text: titleFromToolInput(name, "other", rawInput),
    tool: {
      kind: "other",
      status,
      preview: {
        ...preview,
        inspection: { kind: "command", text: `${name}: ${JSON.stringify(rawInput)}` },
      },
      ...(result === undefined
        ? {}
        : { detail: typeof result === "string" ? result : JSON.stringify(result) }),
      ...extraTool,
    },
  };
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("McpExecuteCallRow and stats inspection", () => {
  it("shows live running state without inventing progress or stats, then renders actual live progress when supplied", () => {
    const bareRunning = executeBlock(
      { sources: [{ server: "github", tool: "list_issues", arguments: {}, requestId: "r1" }] },
      undefined,
      "running",
    );
    act(() =>
      root.render(
        createElement(AgentTranscript, {
          blocks: [{ id: "u1", role: "user", text: "Check open issues" }, bareRunning],
          busy: true,
        }),
      ),
    );
    const row = container.querySelector<HTMLElement>('[data-mcp-execute-call="running"]');
    expect(row).not.toBeNull();
    expect(row?.textContent).toContain(`${BYWIRE_LABEL} · github/list_issues`);
    expect(row?.querySelector('[role="progressbar"]')).toBeNull();
    expect(row?.querySelector("[data-mcp-execute-stats]")).toBeNull();

    const withProgress = executeBlock(
      { sources: [{ server: "github", tool: "list_issues", arguments: {}, requestId: "r1" }] },
      {
        progress: {
          stage: "Streaming pages",
          completed: 2,
          total: 5,
          stats: { processedRows: 120, sourcePages: 2 },
        },
      },
      "running",
    );
    act(() =>
      root.render(
        createElement(AgentTranscript, {
          blocks: [{ id: "u1", role: "user", text: "Check open issues" }, withProgress],
          busy: true,
        }),
      ),
    );
    const liveRow = container.querySelector<HTMLElement>('[data-mcp-execute-call="running"]');
    expect(liveRow?.textContent).toContain("Streaming pages");
    expect(liveRow?.textContent).toContain("2 of 5");
    expect(liveRow?.textContent).toContain("Rows: 120");
    expect(liveRow?.textContent).toContain("Page: 2");
    expect(liveRow?.querySelector('[role="progressbar"]')).not.toBeNull();
  });

  it("updates page counters without a guessed percentage and clears progress on completion", () => {
    const input = {
      sources: [
        {
          server: "jira",
          tool: "search",
          stream: true,
          countBy: "id",
          requestId: "p",
          arguments: {},
        },
      ],
    };
    const render = (result: unknown, running = true) => {
      const block = executeBlock(input, result, running ? "running" : "completed");
      act(() =>
        root.render(
          createElement(AgentTranscript, {
            blocks: [{ id: "u1", role: "user", text: "Read issues" }, block],
            busy: running,
          }),
        ),
      );
      return container.querySelector<HTMLElement>("[data-mcp-execute-call]");
    };
    for (const n of [1, 2]) {
      const row = render({
        progress: {
          stage: "reading",
          completed: n,
          stats: {
            processedRows: 50 * n,
            sourcePages: n,
            cacheHits: 0,
            inputBytes: 1024 * n,
            elapsedMs: 100 * n,
          },
        },
      });
      expect(row?.textContent).toContain("Reading…");
      expect(row?.textContent).toContain("Rows: " + 50 * n);
      expect(row?.textContent).toContain("Page: " + n);
      expect(row?.querySelector('[role="progressbar"]')).toBeNull();
    }
    const final = render({ untrusted: true, data: { total: 1, rows: [{ count: 100 }] } }, false);
    expect(final?.dataset.mcpExecuteCall).toBe("completed");
    expect(final?.textContent).not.toContain("Reading…");
    expect(final?.textContent).not.toContain("Page: 2");
  });

  it("renders all actual stats in the expanded inspector and omits absent stats when includeStats was not returned", () => {
    const withStats = executeBlock(
      {
        includeStats: true,
        sources: [{ server: "github", tool: "list_issues", arguments: {}, requestId: "r1" }],
      },
      {
        untrusted: true,
        source: "mcp-server",
        data: {
          stats: {
            processedRows: 350,
            sourcePages: 4,
            cacheHits: 2,
            elapsedMs: 650,
            inputBytes: 12288,
            outputBytes: 2048,
          },
          matched: 10,
          total: 10,
          rows: [{ id: 1 }],
          hasMore: true,
        },
      },
    );

    act(() =>
      root.render(
        createElement(AgentTranscript, {
          blocks: [{ id: "u1", role: "user", text: "Run plan" }, withStats],
          busy: true,
        }),
      ),
    );

    const row = container.querySelector<HTMLElement>('[data-mcp-execute-call="completed"]')!;
    expect(row.textContent).toContain("Rows: 350");
    expect(row.textContent).toContain("Page: 4");

    const trigger = row.querySelector<HTMLElement>('summary[aria-label^="Show output for"]')!;
    act(() => trigger.click());

    const statsStrip = container.querySelector<HTMLElement>("[data-mcp-execute-stats]")!;
    expect(statsStrip).not.toBeNull();
    const statKeys = [...statsStrip.querySelectorAll<HTMLElement>("[data-mcp-stat]")].map((node) =>
      node.getAttribute("data-mcp-stat"),
    );
    expect(statKeys).toEqual([
      "processedRows",
      "total",
      "sourcePages",
      "cacheHits",
      "elapsedMs",
      "inputBytes",
      "outputBytes",
      "hasMore",
    ]);
    expect(statsStrip.textContent).toContain("Cache: 2");
    expect(statsStrip.textContent).toContain("Input: 12 KB");
    expect(statsStrip.textContent).toContain("Output: 2 KB");

    const withoutStats = executeBlock(
      { sources: [{ server: "github", tool: "list_issues", arguments: {}, requestId: "r2" }] },
      {
        untrusted: true,
        source: "mcp-server",
        data: { matched: 1, total: 1, rows: [{ id: 1 }], hasMore: false },
      },
    );
    act(() =>
      root.render(
        createElement(AgentTranscript, {
          blocks: [{ id: "u1", role: "user", text: "Run plan" }, withoutStats],
          busy: true,
        }),
      ),
    );
    const minimalStats = container.querySelector<HTMLElement>("[data-mcp-execute-stats]")!;
    const minimalKeys = [...minimalStats.querySelectorAll<HTMLElement>("[data-mcp-stat]")].map(
      (node) => node.getAttribute("data-mcp-stat"),
    );
    expect(minimalKeys).toEqual(["rows"]);
    expect(minimalStats.textContent).not.toContain("Cache:");
    expect(minimalStats.textContent).not.toContain("Duration:");
    expect(minimalStats.textContent).not.toContain("Input:");
    expect(minimalStats.textContent).not.toContain("Output:");
  });

  it("shows collapsed error summary and full error details on expand, and distinguishes stopped/cancelled states", () => {
    const failed = executeBlock(
      { sources: [{ server: "github", tool: "list_issues", arguments: {}, requestId: "r1" }] },
      "MCP plan deadline exceeded.\ndetailed-trace-line",
      "failed",
    );
    act(() =>
      root.render(
        createElement(AgentTranscript, {
          blocks: [{ id: "u1", role: "user", text: "Run plan" }, failed],
          busy: true,
        }),
      ),
    );
    const failedRow = container.querySelector<HTMLElement>('[data-mcp-execute-call="failed"]')!;
    expect(failedRow.textContent).toContain("MCP plan deadline exceeded.");
    expect(failedRow.textContent).not.toContain("detailed-trace-line");
    const trigger = failedRow.querySelector<HTMLElement>(
      'summary[aria-label^="Show error details for"]',
    )!;
    act(() => trigger.click());
    expect(container.textContent).toContain("detailed-trace-line");

    for (const [status, expectedLabel] of [
      ["stopped", "Stopped"],
      ["cancelled", "Cancelled"],
      ["interrupted", "Interrupted"],
    ] as const) {
      const block = executeBlock({}, undefined, status);
      act(() =>
        root.render(
          createElement(AgentTranscript, {
            blocks: [{ id: "u1", role: "user", text: "Run plan" }, block],
            busy: false,
          }),
        ),
      );
      const settled = container.querySelector<HTMLElement>(`[data-mcp-execute-call="${status}"]`)!;
      expect(settled.textContent).toContain(expectedLabel);
    }
  });

  it("routes background mcp.execute cancellation through the existing ActivityDock stop control", () => {
    const onStopAgent = vi.fn(async () => {});
    const backgroundPlan = executeBlock(
      { sources: [{ server: "jira", tool: "search", arguments: {}, requestId: "r1" }] },
      { progress: { stage: "Page 2", completed: 2, total: 6 } },
      "running",
      { background: true, callId: "mcp-plan-call-1" },
    );
    act(() =>
      root.render(
        createElement(ActivityDock, {
          sessionId: "s-mcp-stop",
          blocks: [{ id: "u1", role: "user", text: "Run query" }, backgroundPlan],
          busy: true,
          pendingQuestion: false,
          atEnd: true,
          onOpenAgent: () => {},
          perItemStop: true,
          onStopAgent,
          onStopAll: async () => {},
        }),
      ),
    );
    // Open the ActivityDock drawer so its row and Stop control are visible.
    const toggle = container.querySelector<HTMLButtonElement>("button[aria-expanded]");
    if (toggle && toggle.getAttribute("aria-expanded") === "false") {
      act(() => toggle.click());
    }
    expect(container.textContent).toContain(`${BYWIRE_LABEL} · jira/search`);
    expect(container.textContent).toContain("Page 2 · 2 of 6");

    const stopButton = container.querySelector<HTMLButtonElement>(
      `button[aria-label="Stop ${BYWIRE_LABEL} · jira/search"]`,
    );
    expect(stopButton).not.toBeNull();
    act(() => stopButton!.click());
    expect(onStopAgent).toHaveBeenCalledWith(
      expect.objectContaining({ callId: "mcp-plan-call-1", name: `${BYWIRE_LABEL} · jira/search` }),
    );
  });
});
