// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { it, expect, vi } from "vitest";
import { BykitUsage } from "./BykitUsage";
const { read } = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock("../data/usageSources", () => ({ checkBykitUsage: read }));

it("checks sessions only on request and clears old measurements after a failed retry", async () => {
  const node = document.createElement("div");
  const root = createRoot(node);
  try {
    await act(async () => root.render(createElement(BykitUsage)));
    expect(read).not.toHaveBeenCalled();
    await act(async () => node.querySelector("summary")!.click());
    read.mockResolvedValueOnce({
      version: "0.4.23",
      sampledAt: Date.now(),
      partial: true,
      matched: 2,
      transcriptFull: 1,
      transcriptPartial: 1,
      batches: 7,
      turns: 1,
      measured: 3,
      raw: 800,
      printed: 100,
    });
    await act(async () => node.querySelector("button")!.click());
    expect(node.textContent).toContain("bykit_batch · Codex Verified / Total");
    expect(node.textContent).toContain("2 / 7");
    expect(node.textContent).toContain("Codex bykit_batch: Transcript");
    expect(node.textContent).toContain("1 / 1 / 0");
    expect(node.textContent).toContain("700");
    read.mockRejectedValueOnce(new Error("offline"));
    await act(async () => node.querySelector("button")!.click());
    expect(node.querySelector('[role="alert"]')).toBeTruthy();
    expect(node.textContent).not.toContain("700");
  } finally {
    await act(async () => root.unmount());
  }
});

it("prefers the all-MCP aggregate for verified fraction and transcript coverage and supports direct-only or legacy reports", async () => {
  const node = document.createElement("div");
  const root = createRoot(node);
  try {
    await act(async () => root.render(createElement(BykitUsage)));
    await act(async () => node.querySelector("summary")!.click());

    // New report with both batch and direct MCP calls: uses mcp without double counting.
    read.mockResolvedValueOnce({
      version: "0.4.24",
      sampledAt: Date.now(),
      partial: false,
      batches: 2,
      matched: 1,
      transcriptFull: 1,
      transcriptPartial: 0,
      mcp: {
        calls: 9,
        matched: 6,
        transcriptFull: 4,
        transcriptPartial: 1,
      },
      turns: 4,
      measured: 2,
      raw: 500,
      printed: 100,
    });
    await act(async () => node.querySelector("button")!.click());
    expect(node.textContent).toContain("MCP · Codex Verified / Total");
    expect(node.textContent).toContain("6 / 9");
    expect(node.textContent).not.toContain("1 / 2");
    expect(node.textContent).not.toContain("7 / 11");
    expect(node.textContent).toContain("Codex MCP: Transcript");
    expect(node.textContent).toContain("4 / 1 / 1");

    // Direct-only MCP report (zero batches): still shows MCP fraction and coverage.
    read.mockResolvedValueOnce({
      version: "0.4.24",
      sampledAt: Date.now(),
      partial: false,
      batches: 0,
      matched: 0,
      transcriptFull: 0,
      transcriptPartial: 0,
      mcp: {
        calls: 3,
        matched: 2,
        transcriptFull: 2,
        transcriptPartial: 0,
      },
      turns: 1,
      measured: 0,
      raw: 0,
      printed: 0,
    });
    await act(async () => node.querySelector("button")!.click());
    expect(node.textContent).toContain("MCP · Codex Verified / Total");
    expect(node.textContent).toContain("2 / 3");
    expect(node.textContent).toContain("2 / 0 / 0");

    // Legacy report without mcp or transcript coverage: batch-only fallback without transcript text.
    read.mockResolvedValueOnce({
      version: "0.4.22",
      sampledAt: Date.now(),
      partial: false,
      batches: 5,
      matched: 3,
      turns: 2,
      measured: 0,
      raw: 0,
      printed: 0,
    });
    await act(async () => node.querySelector("button")!.click());
    expect(node.textContent).toContain("bykit_batch · Codex Verified / Total");
    expect(node.textContent).toContain("3 / 5");
    expect(node.textContent).not.toContain("Transcript");
  } finally {
    await act(async () => root.unmount());
  }
});

it("labels whole-turn totals and same-command repeats per session without treating missing usage as zero", async () => {
  const node = document.createElement("div");
  const root = createRoot(node);
  try {
    await act(async () => root.render(createElement(BykitUsage)));
    const row = {
      sessionId: "d4aef9f4-9d5f-435a-a55a-a9b5a022b907",
      provider: "codex",
      model: "codex:terra",
      calls: { "bykit find": 3 },
      failed: 1,
      repeated: 2,
      repeatedAfterFailure: 1,
      turns: 1,
      tokens: 42,
    };
    read.mockResolvedValueOnce({
      version: "0.4.30-preview.46",
      sampledAt: Date.now(),
      partial: false,
      matched: 0,
      batches: 0,
      turns: 0,
      measured: 0,
      raw: 0,
      printed: 0,
      activity: { partial: true, rows: [row, { ...row, sessionId: "a55aabcd", tokens: null }] },
    });
    await act(async () => node.querySelector("button")!.click());
    expect(node.textContent).toContain("entire recorded turns");
    expect(node.textContent).toContain("Partial");
    expect(node.textContent).toContain("After failure");
    expect(node.textContent).toContain("codex:terra");
    expect(node.textContent).toContain("d4aef9f4");
    expect(node.textContent).toContain("bykit find × 3");
    expect(node.textContent).toContain("42");
    expect(node.textContent).toContain("—");
  } finally {
    await act(async () => root.unmount());
  }
});
