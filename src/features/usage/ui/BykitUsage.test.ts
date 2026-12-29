// @vitest-environment happy-dom
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { it, expect, vi } from "vitest";
import { BykitUsage } from "./BykitUsage";
const { read } = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock("../data/usageSources", () => ({ checkBykitUsage: read }));

it("checks sessions only on request, distinguishes rejected and missing reports, and recovers on retry", async () => {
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
    expect(node.textContent).toContain("bykit_batch, Codex Verified / Total");
    expect(node.textContent).toContain("2 / 7");
    expect(node.textContent).toContain("Codex bykit_batch transcript coverage");
    expect(node.textContent).toContain("1 full, 1 partial, 0 unverified");
    expect(node.textContent).toContain("Bytes saved (input − output)");
    expect(node.textContent).toContain("700 bytes");
    expect(node.textContent).toContain("Input 800 bytes, output 100 bytes");

    // Rejected check clears old measurements, names the failure, and points to Verify.
    read.mockRejectedValueOnce(new Error("offline"));
    await act(async () => node.querySelector("button")!.click());
    expect(node.querySelector('[role="alert"]')?.textContent).toContain(
      "Could not run the Bykit usage check. Choose Verify to try again.",
    );
    expect(node.textContent).not.toContain("700 bytes");

    // Missing/unavailable report gets its own message without collapsing to the thrown error wording.
    read.mockResolvedValueOnce(undefined);
    await act(async () => node.querySelector("button")!.click());
    expect(node.querySelector('[role="alert"]')?.textContent).toContain(
      "Bykit usage report is unavailable right now. Choose Verify to try again.",
    );

    // Retry with Verify recovers cleanly and preserves negative byte differences.
    read.mockResolvedValueOnce({
      version: "0.4.24",
      sampledAt: Date.now(),
      partial: false,
      matched: 1,
      batches: 1,
      turns: 1,
      measured: 2,
      raw: 100,
      printed: 250,
    });
    await act(async () => node.querySelector("button")!.click());
    expect(node.querySelector('[role="alert"]')).toBeNull();
    expect(node.textContent).toContain("-150 bytes");
    expect(node.textContent).toContain("Input 100 bytes, output 250 bytes (-150.0%)");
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
    expect(node.textContent).toContain("MCP, Codex Verified / Total");
    expect(node.textContent).toContain("6 / 9");
    expect(node.textContent).not.toContain("1 / 2");
    expect(node.textContent).not.toContain("7 / 11");
    expect(node.textContent).toContain("Codex MCP transcript coverage");
    expect(node.textContent).toContain("4 full, 1 partial, 1 unverified");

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
    expect(node.textContent).toContain("MCP, Codex Verified / Total");
    expect(node.textContent).toContain("2 / 3");
    expect(node.textContent).toContain("2 full, 0 partial, 0 unverified");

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
    expect(node.textContent).toContain("bykit_batch, Codex Verified / Total");
    expect(node.textContent).toContain("3 / 5");
    expect(node.textContent).not.toContain("transcript coverage");
  } finally {
    await act(async () => root.unmount());
  }
});

it("labels whole-turn totals, preserves unknown tokens, and distinguishes sessions sharing a prefix", async () => {
  const node = document.createElement("div");
  const root = createRoot(node);
  try {
    await act(async () => root.render(createElement(BykitUsage)));
    const firstId = "d4aef9f4-9d5f-435a-a55a-a9b5a022b907";
    const secondId = "d4aef9f4-0000-435a-a55a-111111111111";
    const row = {
      sessionId: firstId,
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
      activity: { partial: true, rows: [row, { ...row, sessionId: secondId, tokens: null }] },
    });
    await act(async () => node.querySelector("button")!.click());
    expect(node.textContent).toContain("entire recorded turns");
    expect(node.textContent).toContain("Partial");
    expect(node.textContent).toContain("After failure");
    expect(node.textContent).toContain("codex:terra");
    expect(node.textContent).toContain(firstId);
    expect(node.textContent).toContain(secondId);
    expect(node.textContent).toContain("bykit find × 3");
    expect(node.textContent).toContain("42");
    expect(node.textContent).toContain("—");
  } finally {
    await act(async () => root.unmount());
  }
});

it("names the actual localized Verify button label in both Bykit error messages across all full locale catalogs", () => {
  const localesDir = resolve(process.cwd(), "src/shared/i18n/locales");
  const fullCatalogs = readdirSync(localesDir)
    .filter((file) => file.endsWith(".json") && file !== "es-419.json" && file !== "pt-BR.json")
    .sort();
  expect(fullCatalogs).toHaveLength(19);
  for (const file of fullCatalogs) {
    const catalog = JSON.parse(readFileSync(resolve(localesDir, file), "utf8")) as Record<
      string,
      string
    >;
    const verifyLabel = catalog.Verify;
    expect(verifyLabel, `${file} Verify`).toBeTruthy();
    expect(
      catalog["Could not run the Bykit usage check. Choose Verify to try again."],
      `${file} check error`,
    ).toContain(verifyLabel);
    expect(
      catalog["Bykit usage report is unavailable right now. Choose Verify to try again."],
      `${file} unavailable error`,
    ).toContain(verifyLabel);
  }
});
